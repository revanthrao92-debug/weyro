import { SOCKET_REVOCATION_CHECK_MS, startSocketSession, stopSocketSession } from './socket-session';

/** BUG-18: live sockets must not outlive a revoked (suspended) session. */
describe('socket session revocation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const socket = () => ({ data: {} as any, disconnect: jest.fn() }) as any;

  it('refuses a token that is already revoked', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(true) } as any;
    await expect(startSocketSession(socket(), revocation, { sub: 'u1', iat: 100 })).rejects.toThrow('revoked');
  });

  it('disconnects a live socket once the session is revoked', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(false) } as any;
    const client = socket();
    await startSocketSession(client, revocation, { sub: 'u1', iat: 100 });

    jest.advanceTimersByTime(SOCKET_REVOCATION_CHECK_MS);
    await Promise.resolve();
    expect(client.disconnect).not.toHaveBeenCalled();

    revocation.isRevoked.mockResolvedValue(true);
    jest.advanceTimersByTime(SOCKET_REVOCATION_CHECK_MS);
    await Promise.resolve();
    await Promise.resolve();
    expect(client.disconnect).toHaveBeenCalledWith(true);
    stopSocketSession(client);
  });

  it('stops checking after disconnect', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(false) } as any;
    const client = socket();
    await startSocketSession(client, revocation, { sub: 'u1', iat: 100 });
    stopSocketSession(client);
    revocation.isRevoked.mockClear();
    jest.advanceTimersByTime(SOCKET_REVOCATION_CHECK_MS * 3);
    expect(revocation.isRevoked).not.toHaveBeenCalled();
  });

  it('lifecycle #5: refuses, and later closes, an ADMIN socket once the database no longer agrees', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(false), isStillAdmin: jest.fn().mockResolvedValue(false) } as any;
    await expect(startSocketSession(socket(), revocation, { sub: 'a1', role: 'ADMIN', iat: 100 })).rejects.toThrow('revoked');

    revocation.isStillAdmin.mockResolvedValue(true);
    const client = socket();
    await startSocketSession(client, revocation, { sub: 'a1', role: 'ADMIN', iat: 100 });
    revocation.isStillAdmin.mockResolvedValue(false); // demoted while connected
    jest.advanceTimersByTime(SOCKET_REVOCATION_CHECK_MS);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(client.disconnect).toHaveBeenCalledWith(true);
    stopSocketSession(client);
  });
});
