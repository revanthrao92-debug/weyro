/**
 * Regression: after renewing the login pass, the next request must carry the
 * NEW pass. The real refresh saved it to storage only, so the api-client kept
 * sending the expired one and the user was logged out.
 */
jest.mock('@/services/token-storage', () => ({
  tokenStorage: {
    getAccessToken: jest.fn().mockResolvedValue('expired_token'),
    getRefreshToken: jest.fn().mockResolvedValue('refresh_1'),
    setAccessToken: jest.fn().mockResolvedValue(undefined),
    setRefreshToken: jest.fn().mockResolvedValue(undefined),
    clearAll: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('@/services/background-location', () => ({ stopJobLocationUpdates: jest.fn() }));
jest.mock('@/services/offline-queue', () => ({ clearOfflineQueue: jest.fn(), flushOfflineQueue: jest.fn() }));

// eslint-disable-next-line import/first
import { performTokenRefresh } from '../src/hooks/useAuth';
// eslint-disable-next-line import/first
import { apiClient, setAccessToken, setTokenRefresher, startSession } from '../src/services/api-client';
// eslint-disable-next-line import/first
import { tokenStorage } from '@/services/token-storage';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('login pass renewal', () => {
  it('the request after a refresh uses the new pass', async () => {
    setAccessToken('expired_token');
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(json({ accessToken: 'new_token', refreshToken: 'refresh_2', user: { id: 'u1' } }, 201))
      .mockResolvedValueOnce(json({ ok: true }));
    // @ts-expect-error global fetch in jest-expo
    global.fetch = fetchMock;

    await performTokenRefresh();
    await apiClient('/auth/me');

    const headers = fetchMock.mock.calls[1][1].headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer new_token');
  });

  it('a refresh that finishes after sign-out never installs the old account tokens', async () => {
    const storage = tokenStorage as jest.Mocked<typeof tokenStorage>;
    storage.setAccessToken.mockClear();
    // Sent with refresh_1; by the time the answer arrives the phone holds another session.
    storage.getRefreshToken.mockResolvedValueOnce('refresh_1').mockResolvedValueOnce('other_account_refresh');
    // @ts-expect-error global fetch in jest-expo
    global.fetch = jest.fn().mockResolvedValueOnce(json({ accessToken: 'old_acct', refreshToken: 'old_r', user: { id: 'u1' } }, 201));

    await expect(performTokenRefresh()).rejects.toThrow('session changed');
    expect(storage.setAccessToken).not.toHaveBeenCalled();
  });

  it('audit #24: a 401 that arrives after the session changed neither refreshes nor retries', async () => {
    startSession('token_A');
    const refresher = jest.fn().mockResolvedValue('token_new');
    setTokenRefresher(refresher);
    let answer: (r: Response) => void = () => undefined;
    // @ts-expect-error global fetch in jest-expo
    global.fetch = jest.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));

    const pending = apiClient('/bookings');
    await Promise.resolve();
    startSession('token_B'); // signed out and someone else signed in meanwhile
    answer(json({ message: 'expired' }, 401));

    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(refresher).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    setTokenRefresher(null);
  });
});
