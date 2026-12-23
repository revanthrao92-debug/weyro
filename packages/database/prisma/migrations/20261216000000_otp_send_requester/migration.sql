-- Security audit #27 (2026-12-16): the 5-a-day OTP cap was per number only, so anyone could use up
-- the owner's codes. It is now per number AND requester (sha256 of the client IP, 16 hex), with a
-- higher per-number ceiling (in code) that still limits SMS floods. Older rows have no requester.
ALTER TABLE "otp_sends" ADD COLUMN "requester" TEXT;

CREATE INDEX "otp_sends_phone_requester_createdAt_idx" ON "otp_sends"("phone", "requester", "createdAt");
