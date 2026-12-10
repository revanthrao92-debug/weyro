/**
 * Everything that differs between staging and production lives here; the stacks read only this.
 * Region is fixed to Mumbai so the API sits next to its users and its database.
 */
export const REGION = 'ap-south-1';
export const GITHUB_REPO = 'revanthrao92-debug/weyro';
/**
 * The same repo as GitHub names it in OIDC tokens with immutable subjects (owner and repo ids
 * included, so a renamed or re-created repo can't take over the deploy role). This repo uses them.
 */
export const GITHUB_REPO_IMMUTABLE = 'revanthrao92-debug@261251511/weyro@1418567076';
export const ECR_REPOSITORY = 'weyro-api';

export type EnvName = 'staging' | 'production';

export interface EnvConfig {
  name: EnvName;
  /** RDS instance size (burstable Graviton). */
  dbInstance: 'micro' | 'small' | 'medium';
  dbMultiAz: boolean;
  dbBackupDays: number;
  /** Keep the database (and the files bucket) if the stack is deleted. */
  protectData: boolean;
  /** Fargate size: vCPU units (1024 = 1 vCPU) and memory in MB. */
  taskCpu: number;
  taskMemoryMb: number;
  desiredCount: number;
  /** Redis (Valkey). Needed once more than one API server runs. */
  redis: boolean;
  /**
   * Websites allowed to call the API from a browser (CORS). The phone apps don't need this; the
   * API refuses to start in production without an explicit list.
   */
  corsOrigins: string[];
  logRetentionDays: number;
  /**
   * Staging test mode: login codes go to the API logs instead of SMS and payments are simulated
   * (APP_ENV=staging). Lets staging run before MSG91/Razorpay are set up. Never on production.
   */
  testMode: boolean;
  /**
   * M18: AWS WAF on the CloudFront distribution (managed rules, per-IP and auth rate limits).
   * About $10/month, so production only.
   */
  waf: boolean;
}

/**
 * Both environments run in production mode with the real services (Razorpay, MSG91): the API
 * refuses mock payments and printed OTPs in production. Staging uses Razorpay TEST keys, so no
 * real money moves; MSG91 sends real codes to testers.
 */
export const ENVIRONMENTS: Record<EnvName, EnvConfig> = {
  staging: {
    name: 'staging',
    dbInstance: 'micro',
    dbMultiAz: false,
    dbBackupDays: 7,
    protectData: false,
    // Same task size as production, so a staging load test measures what one production task can do.
    // One task (no Redis) keeps staging cheap.
    taskCpu: 1024,
    taskMemoryMb: 2048,
    desiredCount: 1,
    redis: false,
    corsOrigins: [],
    logRetentionDays: 14,
    testMode: true,
    waf: false,
  },
  production: {
    name: 'production',
    dbInstance: 'small',
    dbMultiAz: false, // turn on before real traffic: doubles database cost, survives a zone outage
    dbBackupDays: 14,
    protectData: true,
    // Load test (docs/LOAD_TEST.md): 0.5 vCPU can't keep up with ~2 logins/s (bcrypt). Two tasks also
    // mean a deploy or a crashed task never takes the API down.
    taskCpu: 1024,
    taskMemoryMb: 2048,
    desiredCount: 2,
    redis: true, // required with desiredCount >= 2 (shared rate limits, OTP limits, sockets)
    corsOrigins: [],
    logRetentionDays: 30,
    testMode: false, // never: production always uses real SMS and Razorpay
    waf: true,
  },
};
