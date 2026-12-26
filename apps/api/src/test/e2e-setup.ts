/**
 * Runs before any module is imported by the e2e suite.
 *
 * The repo-root `.env` used for local development may contain real Razorpay
 * keys. Clearing them here (dotenv never overrides existing variables) keeps
 * e2e deterministic: the app selects MockPaymentGateway, and no test can
 * accidentally reach the live payment API.
 */
process.env.NODE_ENV = 'test';
process.env.PAYMENT_GATEWAY = 'mock';
process.env.RAZORPAY_KEY_ID = '';
process.env.RAZORPAY_KEY_SECRET = '';
process.env.RAZORPAY_WEBHOOK_SECRET = '';
// Every e2e request comes from one IP (127.0.0.1) and the per-IP send counter lives in Redis for
// an hour, so the real cap (5) would fail a second local run. e2e-security lowers it per test.
process.env.OTP_IP_HOURLY_CAP = '1000';
// Driver Go is off by default (launch); the e2e suite still tests it.
process.env.FEATURE_DRIVER_GO = 'true';
// Every e2e request comes from 127.0.0.1 and, with REDIS_URL, all suites share one Redis counter, so
// the real per-IP flood limit (600/min) would throttle the whole run. e2e-ip-flood tests it on its own.
process.env.IP_FLOOD_LIMIT_PER_MINUTE = '1000000';
// Refunds wait for an admin by default; most tests cover the automatic way. e2e-manual-refunds flips it.
process.env.REFUNDS_AUTOMATIC = 'true';
