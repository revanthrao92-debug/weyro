// Must stay first: Sentry has to instrument modules loaded after it (M9).
import './instrument';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import express from 'express';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

import pinoHttp from 'pino-http';
import { AppModule } from './app.module';
import { env } from './config/env.config';
import { PinoLogger } from './common/logger/pino.logger';
import { httpSerializers } from './common/logger/http-serializers';
import { RedisIoAdapter } from './common/redis/redis-io.adapter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bufferLogs: true,
  });

  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  // Chat and live tracking broadcast across replicas through Redis. Without
  // REDIS_URL (single instance, dev) the default in-memory adapter is used.
  if (env.REDIS_URL) {
    app.useWebSocketAdapter(new RedisIoAdapter(app, env.REDIS_URL));
  }

  // Behind a load balancer Express only sees the proxy socket. Without this,
  // the per-IP throttler would bucket every user under one address.
  //
  // M1 fix: `TRUST_PROXY=true` (trust every hop) lets clients spoof
  // X-Forwarded-For and defeat per-IP throttling. Only numeric hop counts and
  // explicit CIDR/IP entries are accepted; in production the value must not
  // be the blanket `true`.
  if (env.TRUST_PROXY) {
    const trustProxy = env.TRUST_PROXY.trim();
    const isBlanketTrue = /^true$/i.test(trustProxy);
    const isHopCount = /^\d+$/.test(trustProxy);
    const looksLikeIpOrCidr = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(trustProxy);

    if (isBlanketTrue && env.NODE_ENV === 'production') {
      throw new Error(
        'TRUST_PROXY=true is unsafe in production — set it to the number of trusted proxy hops (e.g. "1") or a specific proxy IP/CIDR list',
      );
    }
    if (!isHopCount && !looksLikeIpOrCidr && !isBlanketTrue) {
      throw new Error(
        `TRUST_PROXY must be a hop count (integer) or IP/CIDR list; got "${trustProxy}"`,
      );
    }
    app.set(
      'trust proxy',
      isBlanketTrue ? true : isHopCount ? Number(trustProxy) : trustProxy,
    );
  }

  // Security headers with helmet. The hosted checkout page is opened in a
  // popup and must be able to talk back to the opener (payment-result.tsx);
  // the default `same-origin` severs window.opener and hangs the pay flow.
  app.use(
    helmet({
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    }),
  );

  // Structured HTTP request logging with pino (includes request ID correlation)
  app.use(
    pinoHttp({
      logger: new PinoLogger('http').logger,
      level: process.env.LOG_LEVEL || 'info',
      transport:
        process.env.NODE_ENV !== 'production'
          ? {
              target: 'pino-pretty',
              options: {
                colorize: true,
                translateTime: 'SYS:standard',
                ignore: 'pid,hostname',
              },
            }
          : undefined,
      base: {
        service: 'weyro-api',
        env: process.env.NODE_ENV || 'development',
      },
      // H1: never log credentials. The custom serializers drop headers
      // entirely; redact is a second line of defence.
      serializers: httpSerializers,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
        ],
        censor: '[REDACTED]',
      },
      // Custom request ID header — MCP5: client-supplied IDs are validated
      // (alphanumeric + _/- only, max 64 chars); anything else is regenerated
      // so attacker-controlled bytes never enter structured logs.
      genReqId: (req: any) => {
        const supplied = req.headers['x-request-id'];
        if (
          typeof supplied === 'string' &&
          supplied.length <= 64 &&
          /^[A-Za-z0-9_-]+$/.test(supplied)
        ) {
          return supplied;
        }
        return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      },
      // pino-http calls this as (req, res, err). Naming the first argument
      // `res` made `res.statusCode` undefined and `err` the always-truthy
      // response object, so every 200 was logged at level "error".
      customLogLevel: (_req: any, res: any, err: any) => {
        if (res.statusCode >= 500 || err) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      customSuccessMessage: (req: any, res: any) =>
        `${req.method} ${String(req.url ?? '').split('?')[0]} ${res.statusCode}`,
      customErrorMessage: (req: any, res: any, err: any) =>
        `${req.method} ${String(req.url ?? '').split('?')[0]} ${res.statusCode} - ${err?.message}`,
    }),
  );

  // Use PinoLogger as the application logger
  app.useLogger(app.get(PinoLogger));

  // Strict CORS allowlist from env
  const allowedOrigins = env.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  // Razorpay's checkout posts the payment result to this route as a plain form submission, from its
  // own site (or with Origin "null" under our no-referrer policy). CORS only guards cross-site
  // *reads*; this route is protected by its signed link and Razorpay's signature, and returns a
  // redirect. So it skips the origin allowlist; every other route keeps it.
  const CHECKOUT_CALLBACK = '/api/v1/payments/checkout-callback';
  app.enableCors((req: express.Request, done: (err: Error | null, options: CorsOptions) => void) => {
    // No cookies anywhere (Bearer tokens), so browsers never need to send credentials cross-site.
    const base: CorsOptions = { methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS', credentials: false };
    if (req.path === CHECKOUT_CALLBACK) return done(null, { ...base, origin: false });
    const origin = req.header('Origin');
    if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      return done(null, { ...base, origin: true });
    }
    return done(new Error(`Origin ${origin} is not allowed by CORS policy`), { origin: false });
  });

  // Development-only local storage driver: accept raw image bytes before the
  // JSON parser so the dev upload URL works without S3. Mounted only when the
  // local driver is actually active (same test as uploads.module.ts) — production
  // is forced to s3 (env.config), so the 10 MB budget never exists there (audit #22).
  if (!(env.STORAGE_DRIVER === 's3' && env.STORAGE_BUCKET)) {
    app.use(
      '/api/v1/uploads/local-upload',
      express.raw({ type: '*/*', limit: '10mb' }),
    );
  }

  // Request body limits (rawBody is captured by Nest for webhook signatures)
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: true });

  // Swagger / OpenAPI documentation (disabled in production)
  if (env.NODE_ENV !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Weyro Marketplace API')
      .setDescription(
        'Automotive repair marketplace connecting vehicle owners with workshops and spare parts dealers across India.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = env.PORT;
  await app.listen(port);
  app.get(PinoLogger).log(`Weyro API server running on port ${port}`);
  if (env.NODE_ENV !== 'production') {
    app.get(PinoLogger).log(
      `OpenAPI Documentation available at: http://localhost:${port}/api/docs`,
    );
  }
}

bootstrap();
