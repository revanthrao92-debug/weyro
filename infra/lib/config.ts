/**
 * Everything that differs between staging and production lives here; the stacks read only this.
 * Region is fixed to Mumbai so the API sits next to its users and its database.
 */
export const REGION = 'ap-south-1';
/**
 * revanthrao92-debug/weyro as GitHub names it in OIDC tokens with immutable subjects (owner and repo
 * ids included, so a renamed or re-created repo can't take over the deploy role). The repo has
 * `use_immutable_subject: true` (GET /repos/.../actions/oidc/customization/sub), so it is the only
 * subject trusted.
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
  /**
   * Most API servers automatic scaling may run (CPU target 60%). Equal to `desiredCount` means no
   * scaling. Above 1 needs `redis`. Each extra 1 vCPU / 2 GB server costs about $0.05/hour, only
   * while it runs, so this is also the bill's ceiling for the API servers.
   */
  maxCount: number;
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
  /**
   * The API's public address (CNAME in Cloudflare → the CloudFront domain, "DNS only"). Needs
   * `certificateArn`: an ACM certificate in us-east-1 (CloudFront only takes those) covering it.
   */
  domainName?: string;
  certificateArn?: string;
}

/** One DNS-validated certificate for both API addresses (requested 2026-12-11, validated in Cloudflare). */
const API_CERTIFICATE_ARN = 'arn:aws:acm:us-east-1:334470936643:certificate/574a2254-f71e-47ed-8f6e-18e812448852';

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
    maxCount: 1, // no scaling: one server, no Redis
    redis: false,
    corsOrigins: [],
    logRetentionDays: 14,
    testMode: true,
    waf: false,
    domainName: 'api-staging.weyro.in',
    certificateArn: API_CERTIFICATE_ARN,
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
    // Load test (Dec 2026): one 1 vCPU server stays fast up to ~400 active users and tops out near
    // 200 requests/s. 2 → 4 covers ~1,000+ active users; raise it (and the database size) beyond that.
    maxCount: 4,
    redis: true, // required with desiredCount >= 2 (shared rate limits, OTP limits, sockets)
    corsOrigins: [],
    logRetentionDays: 30,
    testMode: false, // never: production always uses real SMS and Razorpay
    waf: true,
    domainName: 'api.weyro.in',
    certificateArn: API_CERTIFICATE_ARN,
  },
};
