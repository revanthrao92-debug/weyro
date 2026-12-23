-- Security audit #21 (2026-12-16): store-review / test accounts are flagged so they never meet real
-- ones (feed, new-request alerts, quotes, parts catalogue, orders, chats, business directory).
-- Existing accounts are real (false); seed-review-demo sets it for the demo accounts.
ALTER TABLE "users" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;
