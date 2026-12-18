# Weyro Security & Compliance Specification

## 1. Authentication & Credentials Security

- **Password Storage**: User passwords are hashed with `bcrypt`, cost factor 10 (`BCRYPT_COST` in
  `auth.service.ts`; it was 12 until Dec 2026). Trade-off: login was bcrypt-bound (~200 ms of a core per
  hash at 12, ~50 ms at 10; see `docs/LOAD_TEST.md`); a stolen hash table is 4x cheaper to brute-force at
  10, which is still OWASP's minimum for bcrypt. Older cost-12 hashes are re-hashed at 10 on the user's
  next successful login. Until an account has logged in once, a wrong password for it takes ~150 ms
  longer than for an unknown account (a temporary timing difference; sign-up only reveals an existing
  account after phone verification).
- **Timing Attack Mitigation**: When login requests target an unverified or non-existent email/phone, the authentication service executes a constant-time dummy bcrypt comparison against a pre-computed hash. This ensures indistinguishable response latency and prevents account enumeration attacks.
- **Input Validation**: All incoming auth payloads are strictly validated using Zod schemas (`.strict()`) to prevent prototype pollution or parameter injection.

---

## 2. Token Lifecycle & Stateful Refresh Rotation

- **Dual-Token Architecture**:
  - `AccessToken`: Short-lived (15 minutes) cryptographically signed JWT containing minimal user claims (`sub`, `email`, `role`, profile IDs).
  - `RefreshToken`: Cryptographically random 64-character token stored exclusively as a SHA-256 hash in the `refresh_tokens` database table.
- **Rotation on Use**: Every refresh operation (`POST /api/v1/auth/refresh-token`) atomically revokes the presented refresh token and issues a brand-new token pair. If a revoked token is reused, all tokens belonging to the user are invalidated immediately as a breach countermeasure.
- **Client Storage**: Tokens are stored using hardware-backed keystores via `expo-secure-store` on iOS and Android. Unencrypted `AsyncStorage` is never used for authentication credentials.

---

## 3. Role-Based Access Control & PII Masking

- **Global Route Protection**: All endpoints require a valid JWT by default via global `JwtAuthGuard`, unless decorated with `@Public()`.
- **Role Enforcement**: `RolesGuard` strictly validates user privileges (`CUSTOMER`, `PROVIDER`, `ADMIN`).
- **Customer PII Protection**: Prior to quotation acceptance, customer addresses and contact numbers are masked (e.g. `Koramangala, Bengaluru...`). Only when a customer explicitly accepts a provider's bid are contact details unmasked for fitment and courier logistics.

---

## 4. Object Storage & Upload Security

- **No Server Disk Writes**: Local filesystem writes and static Express asset directories (`/uploads`) are eliminated.
- **Presigned PUT Authorization**: Mobile devices upload directly to S3-compatible object storage via short-lived (5-minute) presigned PUT URLs.
- **Strict Content-Type Validation**: Presigned URLs are only generated for validated image MIME types (`image/jpeg`, `image/png`, `image/webp`, `image/heic`).
- **Rate Limiting**: Presigned URL requests are throttled to a maximum of 20 requests per minute per IP.

---

## 5. Payment Security & Webhook Idempotency

- **Cryptographic Signature Verification**:
  - Razorpay payment signatures are validated using timing-safe HMAC SHA-256 comparison: `crypto.timingSafeEqual()`.
  - Razorpay webhook payloads are authenticated against `RAZORPAY_WEBHOOK_SECRET` before processing.
- **Webhook Idempotency**:
  - All verified webhooks are tracked in the `webhook_events` table using the unique `eventId`.
  - Duplicate webhook deliveries are detected instantly and ignored without duplicate processing.
- **Production Guardrails**:
  - The `MockPaymentGateway` is strictly forbidden from booting in `NODE_ENV === 'production'`.

---

## 6. Regulatory Compliance (RBI PA/PG Guidelines)

- **Application Escrow Semantics**: Weyro's internal payment statuses (`PENDING`, `AUTHORIZED`, `CAPTURED`) represent milestone authorizations within the application workflow.
- **Reserve Bank of India (RBI) Guidelines**: Under RBI Guidelines on Regulation of Payment Aggregators and Payment Gateways (RBI/DPSS/2019-20/174):
  - No marketplace platform can hold customer or merchant funds in general corporate accounts without a PA license or an approved Nodal/Escrow account arrangement with a scheduled commercial bank.
  - Automated marketplace split disbursements and vendor payouts must operate through an authorized Payment Aggregator's marketplace infrastructure (e.g., Razorpay Route) with KYC-verified partner accounts.

## Login protection and security alerts (Dec 2026)
- **Account lock:** 10 wrong passwords for one email/phone within 15 minutes → logins for it are refused
  (429) for 15 minutes; password reset still works. Counted per identifier whether or not an account
  exists, so the lock reveals nothing. Shared across servers in Redis (`weyro:login:fail:<sha256>`).
  Trade-off: someone who knows an email can lock that person out for 15 minutes.
- **Logs:** every failed login logs `LOGIN_FAILED` with a masked email/phone and the IP; every admin
  sign-in logs `ADMIN_LOGIN`. CloudWatch emails on 100+ failures in 5 minutes and on any admin sign-in.
- **Errors:** logs and Sentry get the request path only (query strings can hold signed links);
  database errors reach clients as plain messages without column names.
- **CORS:** `credentials: false` (no cookies are used).
- **GitHub:** secret scanning, push protection, Dependabot alerts and security updates are on.
- **Open (see audit, Dec 2026):** admin 2-step login, a limited database user instead of the RDS
  master user, a scoped CDK execution role, field encryption for licence numbers and documents, a
  tested restore, a ZAP scan / pentest, 9 High npm advisories (socket.io chain, Prisma 7 upgrade).

