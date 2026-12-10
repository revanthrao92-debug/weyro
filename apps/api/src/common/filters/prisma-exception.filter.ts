import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import * as crypto from 'crypto';
import { inspect } from 'util';
import { captureServerError } from '../observability/sentry';

@Catch()
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const requestId =
      (request.headers['x-request-id'] as string) || crypto.randomUUID();
    response.setHeader('x-request-id', requestId);
    // Path only: query strings can carry signed links (/checkout?t=…, /uploads/…?token=…).
    const path = String(request.originalUrl ?? request.url ?? '').split('?')[0];

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorName = 'Internal Server Error';
    let message: string | string[] | object = 'An unexpected error occurred';
    const extra: { code?: string; details?: object } = {};

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      switch (exception.code) {
        case 'P2002': {
          status = HttpStatus.CONFLICT;
          errorName = 'Conflict';
          // Clients get a plain message; the column names stay in the server log.
          message = 'This already exists.';
          break;
        }
        case 'P2025': {
          status = HttpStatus.NOT_FOUND;
          errorName = 'Not Found';
          message = 'The requested record was not found or has been modified';
          break;
        }
        case 'P2003': {
          status = HttpStatus.BAD_REQUEST;
          errorName = 'Bad Request';
          message = 'A linked record does not exist.';
          break;
        }
        case 'P2014': {
          status = HttpStatus.BAD_REQUEST;
          errorName = 'Bad Request';
          message = 'The change would violate the required relationship between models';
          break;
        }
        default: {
          status = HttpStatus.BAD_REQUEST;
          errorName = 'Database Error';
          message = 'The request could not be completed.';
          break;
        }
      }
      this.logger.warn(
        `[Request ${requestId}] Prisma Error ${exception.code} (${JSON.stringify(exception.meta ?? {})}) on ${request.method} ${path}`,
      );
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      if (status >= 500) {
        captureServerError(exception, { requestId, method: request.method, path });
        // Without this a 5xx HttpException left no trace when Sentry is off.
        this.logger.error(
          `[Request ${requestId}] ${exception.name} ${status}: ${exception.message} on ${request.method} ${path}`,
          exception.stack,
        );
        errorName = 'Internal Server Error';
        message = 'An unexpected error occurred';
      } else if (typeof res === 'object' && res !== null) {
        const resObj = res as any;
        errorName = resObj.error || exception.name;
        message = resObj.message || exception.message;
        // Machine-readable extras a client must act on (e.g. TOTP_SETUP_REQUIRED + its setup details).
        if (typeof resObj.code === 'string') extra.code = resObj.code;
        if (resObj.details && typeof resObj.details === 'object') extra.details = resObj.details;
      } else {
        errorName = exception.name;
        message = res;
      }
    } else if (exception instanceof Error) {
      captureServerError(exception, { requestId, method: request.method, path });
      this.logger.error(
        `[Request ${requestId}] Unhandled Exception: ${exception.message} on ${request.method} ${path}`,
        exception.stack,
      );
      message = 'An unexpected error occurred';
    } else {
      // Non-Error throwables (a library rejecting with a plain object) used to
      // become a silent 500: no log line and no Sentry event.
      captureServerError(exception, { requestId, method: request.method, path });
      this.logger.error(
        `[Request ${requestId}] Non-Error thrown on ${request.method} ${path}: ${inspect(exception, { depth: 4 })}`,
      );
    }

    response.status(status).json({
      statusCode: status,
      error: errorName,
      message,
      requestId,
      timestamp: new Date().toISOString(),
      path,
      ...extra,
    });
  }
}
