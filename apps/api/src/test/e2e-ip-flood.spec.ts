/**
 * H4: requests that fail authentication are still rate-limited per IP (the limit runs before
 * authentication). Uses its own client address (X-Forwarded-For, trusted as behind the load
 * balancer) so the counter shared with other suites in CI's Redis run can't affect it.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../app.module';
import { env } from '../config/env.config';

describe('IP flood limit before authentication (H4)', () => {
  const LIMIT = 50;
  const saved = env.IP_FLOOD_LIMIT_PER_MINUTE;
  let app: INestApplication;
  // TEST-NET-3 (documentation range): never a real client; random so reruns don't collide.
  const clientIp = `203.0.113.${1 + Math.floor(Math.random() * 250)}`;

  beforeAll(async () => {
    (env as { IP_FLOOD_LIMIT_PER_MINUTE: number }).IP_FLOOD_LIMIT_PER_MINUTE = LIMIT;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // As in main.ts: behind the load balancer the client address comes from X-Forwarded-For.
    app.getHttpAdapter().getInstance().set('trust proxy', 1);
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  afterAll(async () => {
    (env as { IP_FLOOD_LIMIT_PER_MINUTE: number }).IP_FLOOD_LIMIT_PER_MINUTE = saved;
    await app.close();
  });

  it('counts forged-token requests and refuses them with 429 past the limit', async () => {
    const forged = { Authorization: 'Bearer not-a-real-token', 'X-Forwarded-For': clientIp };
    const statuses: number[] = [];
    for (let i = 0; i < LIMIT + 3; i++) {
      statuses.push((await request(app.getHttpServer()).get('/api/v1/auth/me').set(forged)).status);
    }
    expect(statuses.slice(0, LIMIT).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(LIMIT)).toEqual([429, 429, 429]);
  });
});
