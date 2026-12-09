-- H8: separate hourly OTP caps for registered and new numbers.
ALTER TABLE "otp_sends" ADD COLUMN     "knownUser" BOOLEAN NOT NULL DEFAULT false;
