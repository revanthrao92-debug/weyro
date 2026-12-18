-- Lifecycle audit (2026-12-19):
-- #1  push tokens remember the login (refresh-token family) that registered them, so ending that
--     login (logout, reuse detection, password reset) deletes the device's token.
-- #17 users.tokensValidAfter is the database copy of the Redis "sessions ended" marker, read when
--     Redis is unavailable so a password reset or suspension never fails open on another replica.
ALTER TABLE "push_tokens" ADD COLUMN "familyId" TEXT;
CREATE INDEX "push_tokens_familyId_idx" ON "push_tokens"("familyId");
ALTER TABLE "users" ADD COLUMN "tokensValidAfter" TIMESTAMP(3);
