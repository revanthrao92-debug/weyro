-- The person behind a business (user, 2026-12-24): the admin checks it against the owner's ID.
-- Optional: businesses that signed up before this have none.
ALTER TABLE "provider_profiles" ADD COLUMN     "ownerName" TEXT;
