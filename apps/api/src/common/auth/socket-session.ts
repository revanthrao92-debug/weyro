import type { Socket } from 'socket.io';
import type { SessionRevocationService } from './session-revocation.service';

/** How often a live socket re-checks that its session was not revoked (suspension, logout-all). */
export const SOCKET_REVOCATION_CHECK_MS = 60_000;

/**
 * BUG-18: a socket authenticates once, so without this a suspended user keeps a live chat/tracking
 * connection until the access token expires. Refuses an already-revoked token, then re-checks on a
 * timer and disconnects as soon as the session is revoked. Call `stopSocketSession` on disconnect.
 */
export async function startSocketSession(
  client: Socket,
  revocation: SessionRevocationService | undefined,
  payload: { sub: string; role?: string; iat?: number; fid?: string },
): Promise<void> {
  if (!revocation) return;
  // Same checks as an HTTP request: revoked user or login, and (lifecycle #5) an ADMIN claim only
  // while the database agrees, so a demoted admin's open socket is closed within a minute (OWASP).
  const ended = async () =>
    (await revocation.isRevoked(payload.sub, payload.iat, payload.fid)) ||
    (payload.role === 'ADMIN' && !(await revocation.isStillAdmin(payload.sub)));
  if (await ended()) {
    throw new Error('Session has been revoked');
  }
  const watch = setInterval(() => {
    ended()
      .then((revoked) => revoked && client.disconnect(true))
      .catch(() => undefined); // a failed check is retried next tick, never crashes the process
  }, SOCKET_REVOCATION_CHECK_MS);
  watch.unref?.();
  client.data.revocationWatch = watch;
}

export function stopSocketSession(client: Socket): void {
  if (client.data?.revocationWatch) clearInterval(client.data.revocationWatch);
}
