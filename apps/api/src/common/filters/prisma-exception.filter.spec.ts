import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaExceptionFilter } from './prisma-exception.filter';

describe('PrismaExceptionFilter logging of server errors', () => {
  const run = (exception: unknown) => {
    const json = jest.fn();
    const response = { setHeader: jest.fn(), status: jest.fn(() => ({ json })) };
    const request = { headers: {}, method: 'POST', url: '/api/v1/x' };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
    } as any;
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    new PrismaExceptionFilter().catch(exception, host);
    const logged = error.mock.calls.map((c) => String(c[0]));
    error.mockRestore();
    return { logged, status: response.status.mock.calls[0][0], body: json.mock.calls[0][0] };
  };

  it('logs a 5xx HttpException (previously only sent to Sentry)', () => {
    const { logged, status, body } = run(new ServiceUnavailableException('gateway down'));
    expect(status).toBe(503);
    expect(body.message).toBe('An unexpected error occurred');
    expect(logged.some((l) => l.includes('gateway down'))).toBe(true);
  });

  it.each(['P2024', 'P2028'])('answers 503 SERVER_BUSY with Retry-After for overload (%s), not 400', (code) => {
    const json = jest.fn();
    const response = { setHeader: jest.fn(), status: jest.fn(() => ({ json })) };
    const request = { headers: {}, method: 'POST', url: '/api/v1/quotations/q1/accept' };
    const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) } as any;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    new PrismaExceptionFilter().catch(new Prisma.PrismaClientKnownRequestError('timeout', { code, clientVersion: '6' }), host);
    warn.mockRestore();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '2');
    expect(json.mock.calls[0][0]).toMatchObject({ statusCode: 503, code: 'SERVER_BUSY' });
  });

  it('logs a non-Error throwable instead of a silent 500', () => {
    const { logged, status } = run({ statusCode: 400, error: { description: 'The id provided does not exist' } });
    expect(status).toBe(500);
    expect(logged.some((l) => l.includes('The id provided does not exist'))).toBe(true);
  });

  it('never puts query strings (signed links) in logs or replies, nor column names in replies', () => {
    const filter = new PrismaExceptionFilter();
    const logs: string[] = [];
    const logger = (filter as unknown as { logger: Record<string, (m: string) => void> }).logger;
    logger.warn = (m: string) => void logs.push(m);
    logger.error = (m: string) => void logs.push(m);
    const json = jest.fn();
    const response = { setHeader: jest.fn(), status: jest.fn().mockReturnValue({ json }) };
    const request = { headers: {}, method: 'GET', url: '/api/v1/checkout?t=SECRET-TOKEN', originalUrl: '/api/v1/checkout?t=SECRET-TOKEN' };
    const host = { switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }) } as never;

    const unique = new Prisma.PrismaClientKnownRequestError('x', { code: 'P2002', clientVersion: '6', meta: { target: ['email'] } });
    filter.catch(unique, host);
    filter.catch(new Error('boom'), host);

    const bodies = JSON.stringify(json.mock.calls);
    expect(bodies).not.toContain('SECRET-TOKEN');
    expect(bodies).not.toContain('email');
    expect(json.mock.calls[0][0].message).toBe('This already exists.');
    expect(logs.join('\n')).not.toContain('SECRET-TOKEN');
    expect(logs.join('\n')).toContain('/api/v1/checkout'); // the path is still logged
    expect(logs.join('\n')).toContain('email'); // details stay in the server log
  });
});
