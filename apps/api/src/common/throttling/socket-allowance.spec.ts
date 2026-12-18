import { ThrottlerStorageService } from '@nestjs/throttler';
import { socketAllowed } from './socket-allowance';

describe('socketAllowed (M11)', () => {
  it('counts per key across calls, so a new connection does not reset the budget', async () => {
    const storage = new ThrottlerStorageService();
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) results.push(await socketAllowed(storage, 'send:user-1', 3));
    expect(results).toEqual([true, true, true, false]);
    expect(await socketAllowed(storage, 'send:user-2', 3)).toBe(true); // other users unaffected
    storage.onApplicationShutdown();
  });

  it('allows everything when no storage is wired (hand-built gateway in unit tests)', async () => {
    expect(await socketAllowed(undefined, 'k', 1)).toBe(true);
  });
});
