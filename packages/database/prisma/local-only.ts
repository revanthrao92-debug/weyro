/**
 * Demo data and resets must only ever touch a database on this machine. The env flags alone were
 * not enough: the working .env sets NODE_ENV=development and ALLOW_DEMO_SEED=true while pointing
 * DATABASE_URL at production, so a seed would have reset the production admin password.
 */
export function isLocalDatabaseUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  try {
    const host = new URL(raw).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function assertLocalDatabase(): void {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Refusing to seed demo accounts. Set NODE_ENV to a non-production value and ALLOW_DEMO_SEED=true explicitly.');
  }
  if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
    throw new Error('Refusing to seed: DATABASE_URL is not a database on this machine (localhost). Demo data never goes to a shared database.');
  }
}
