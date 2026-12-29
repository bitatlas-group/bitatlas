-- Deleted accounts whose encrypted files may still be in storage.
-- See docs/account-deletion.md.
CREATE TABLE "deleted_accounts" (
    "user_id" UUID NOT NULL,
    "deleted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "deleted_accounts_pkey" PRIMARY KEY ("user_id")
);
