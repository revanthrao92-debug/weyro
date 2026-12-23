import { tokenStorage } from './token-storage';

/**
 * Resolve the API base URL.
 *
 * H5 fix: there is no silent localhost fallback in release builds. In
 * production a missing env var is a hard startup error — the app cannot
 * function against localhost on a real device, and failing loudly (in
 * dev, via console) plus deterministically in release is safer than
 * requests that "mysteriously" hit 127.0.0.1 on the phone itself.
 */
function resolveApiUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) {
    return fromEnv.replace(/\/+$/, '');
  }
  if (__DEV__) {
    // Web/desktop Expo dev convenience only. On iOS devices localhost
    // refers to the device itself and cannot reach a backend on the Mac;
    // use the tunnel URL env var when testing on device.
    return 'http://localhost:4000/api/v1';
  }
  throw new Error(
    'EXPO_PUBLIC_API_URL is not configured. Set it in .env / EAS config before building for release.',
  );
}

export const API_URL = resolveApiUrl();

let accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

/**
 * Lifecycle audit #24: every sign-in, sign-out and app start begins a new session number. A request
 * whose 401 comes back after the session changed neither refreshes nor retries (it must not act on
 * the next account, or sign it out). A token refresh in the same session keeps the number.
 */
let sessionEpoch = 0;
export function startSession(token: string | null) {
  sessionEpoch += 1;
  refreshInFlight = null;
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

/**
 * H6: single-flight token refresh.
 *
 * The refresh session is a shared promise: multiple 401 responses
 * concurrently trigger exactly one `/auth/refresh` call. Everyone awaits
 * the same in-flight result (or the same failure).
 */
export type TokenRefresher = () => Promise<string | null>;
export type SessionExpiredHandler = () => Promise<void> | void;

let tokenRefresher: TokenRefresher | null = null;
let sessionExpiredHandler: SessionExpiredHandler | null = null;
let refreshInFlight: Promise<string | null> | null = null;

/** Registered by the AuthProvider (which owns the token refresh logic). */
export function setTokenRefresher(fn: TokenRefresher | null) {
  tokenRefresher = fn;
}

/** Registered by the AuthProvider to force a clean logout after failed refresh. */
export function setSessionExpiredHandler(fn: SessionExpiredHandler | null) {
  sessionExpiredHandler = fn;
}

/**
 * Kick off (or join) the single in-flight refresh. Resolves the NEW access
 * token, or null when refresh is not possible / fails.
 */
export async function refreshTokenSingleFlight(): Promise<string | null> {
  if (!accessToken && !(await tokenStorage.getAccessToken()) && !tokenStorage.getRefreshToken) {
    // Defensive: no tokens at all — refresh cannot help.
    return null;
  }
  if (!tokenRefresher) {
    return null;
  }
  if (!refreshInFlight) {
    const epoch = sessionEpoch;
    const flight: Promise<string | null> = tokenRefresher()
      .catch((error: unknown) => {
        // Only a server that REJECTS the session ends it (once), and only if it is still the session
        // this refresh was for. No network or a server error keeps the session: this request fails,
        // the next one tries the refresh again.
        if (isSessionRejected(error) && epoch === sessionEpoch) void sessionExpiredHandler?.();
        return null as string | null;
      })
      .finally(() => {
        // Only clear our own: a sign-in since then may have started the new session's refresh.
        if (refreshInFlight === flight) refreshInFlight = null;
      });
    refreshInFlight = flight;
  }
  return refreshInFlight;
}

/**
 * True only when the server says the session is no longer valid (401/403), or there is no saved
 * session at all. Network failures (status 0), timeouts and 5xx are NOT a rejection: logging
 * someone out because their signal dropped loses their session for nothing.
 */
export function isSessionRejected(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

/** Hard ceiling for any single API call. */
export const REQUEST_TIMEOUT_MS = 30_000;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body?: any
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * React Query retry policy: retry network and server failures up to 3 times,
 * but not client errors (404, 403, validation) — retrying can't fix them and
 * only keeps the screen on a skeleton for seconds. 408 and 429 are transient.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 3) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return error.status === 408 || error.status === 429;
  }
  return true;
}

/** True when a request failed because the resource doesn't exist (vs. a network or server failure). */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

const RETRY_EXEMPT_PATHS = ['/auth/refresh', '/auth/login', '/auth/register', '/auth/send-otp', '/auth/verify-otp'];

/** True when the path part has a `.` or `..` segment (also percent-encoded or with backslashes). */
export function hasDotSegment(path: string): boolean {
  const pathOnly = path.split(/[?#]/)[0];
  let decoded = pathOnly;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return true; // malformed escapes: never a path the app built itself
  }
  return decoded.split(/[\\/]/).some((segment) => segment === '.' || segment === '..');
}

export async function apiClient<T = any>(
  input: RequestInfo | URL,
  init?: RequestInit,
  isRetry = false
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };

  const epoch = sessionEpoch; // the session this request belongs to (audit #24)
  const currentToken = accessToken ?? (await tokenStorage.getAccessToken());
  if (currentToken) {
    headers['Authorization'] = `Bearer ${currentToken}`;
    setAccessToken(currentToken);
  }

  const rawPath = input.toString().startsWith('http')
    ? new URL(input.toString()).pathname + new URL(input.toString()).search
    : input.toString();
  // Ids from deep links and pushes are put into paths (`/bookings/${id}/status`): a crafted id with
  // `..` would steer this signed-in request to another endpoint. Refuse it here, once for every
  // caller (audit #43, review 2026-12-15).
  if (hasDotSegment(rawPath)) {
    throw new ApiError(400, 'Invalid link');
  }
  const url = input.toString().startsWith('http')
    ? input.toString()
    : `${API_URL}${input.toString()}`;

  // A request that never answers must not hang the UI (or a queued retry)
  // forever: give up after REQUEST_TIMEOUT_MS.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  // Respect a caller-supplied signal as well.
  const callerSignal = init?.signal;
  const abortFromCaller = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', abortFromCaller, { once: true });
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch {
    throw new ApiError(
      0,
      controller.signal.aborted && !callerSignal?.aborted
        ? 'The request timed out. Check your connection and try again.'
        : 'Cannot reach Weyro servers. Check your connection and try again.',
    );
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', abortFromCaller);
  }

  // H6: on 401 (except exempt auth endpoints), refresh once and retry once.
  if (
    response.status === 401 &&
    !isRetry &&
    epoch === sessionEpoch &&
    !RETRY_EXEMPT_PATHS.some((p) => rawPath.includes(p))
  ) {
    const refreshed = await refreshTokenSingleFlight();
    if (refreshed && epoch === sessionEpoch) {
      return apiClient<T>(input, init, true);
    }
    // fallthrough: the expired-session handler fired; surface 401 to the caller
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      errorBody.message || errorBody.error || `Request failed with status ${response.status}`,
      errorBody
    );
  }

  // Some endpoints return 204 No Content
  if (response.status === 204) {
    return null as unknown as T;
  }

  return response.json();
}
