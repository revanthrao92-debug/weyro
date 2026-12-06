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
