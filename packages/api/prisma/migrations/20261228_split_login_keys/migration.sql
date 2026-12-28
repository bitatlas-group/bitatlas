-- Sign in without sending the password. See docs/account-keys.md.
-- Only adds columns and loosens two, so the previous release still runs on this schema.
ALTER TABLE "users"
  ADD COLUMN "auth_version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "login_salt" VARCHAR(64),
  ADD COLUMN "kdf_iterations" INTEGER,
  ADD COLUMN "login_key_hash" VARCHAR(255),
  ADD COLUMN "wrapped_master_key" VARCHAR(64),
  ADD COLUMN "wrapped_master_key_iv" VARCHAR(16),
  ALTER COLUMN "password_hash" DROP NOT NULL,
  ALTER COLUMN "encryption_salt" DROP NOT NULL;

-- Every account must hold everything its version needs to sign in and decrypt.
ALTER TABLE "users" ADD CONSTRAINT "users_auth_version_check" CHECK (
  ("auth_version" = 1 AND "password_hash" IS NOT NULL AND "encryption_salt" IS NOT NULL)
  OR
  ("auth_version" = 2 AND "login_salt" IS NOT NULL AND "kdf_iterations" IS NOT NULL
    AND "login_key_hash" IS NOT NULL AND "wrapped_master_key" IS NOT NULL
    AND "wrapped_master_key_iv" IS NOT NULL)
);
