import { SOCKET_REVOCATION_CHECK_MS, startSocketSession, stopSocketSession } from './socket-session';

/** BUG-18: live sockets must not outlive a revoked (suspended) session. */
describe('socket session revocation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const socket = () => ({ data: {} as any, disconnect: jest.fn() }) as any;

  it('refuses a token that is already revoked', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(true) } as any;
    await expect(startSocketSession(socket(), revocation, 'u1', 100)).rejects.toThrow('revoked');
  });

  it('disconnects a live socket once the session is revoked', async () => {
    const revocation = { isRevoked: jest.fn().mockResolvedValue(false) } as any;
    const client = socket();
    await startSocketSession(client, revocation, 'u1', 100);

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
    await startSocketSession(client, revocation, 'u1', 100);
    stopSocketSession(client);
    revocation.isRevoked.mockClear();
    jest.advanceTimersByTime(SOCKET_REVOCATION_CHECK_MS * 3);
    expect(revocation.isRevoked).not.toHaveBeenCalled();
  });
});
