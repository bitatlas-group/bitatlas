# Account deletion

People delete their own account under Settings. It is permanent, and there is no way to bring an account back.

## How it stays with the right account

`POST /auth/delete-account` takes an email address and a login key (see [account keys](account-keys.md)).

- **The account comes from the session.** Ids in the request are ignored.
- **It needs a signed-in user.** API keys are refused, whatever their permissions, so an agent can't delete an account.
- **The email and the password must both match that account.** Being signed in is not enough.
- **Nothing selects accounts by a rule.** There is no deletion by age, activity or email pattern.
- **It is all or nothing.** The rows are deleted in one transaction. If the account changed after the password check, or a table we forgot still refers to it, everything is rolled back.

Accounts that still sign in the old way (`auth_version` 1) get a message to sign out and in again, which upgrades them.

## What is deleted

| Data | When |
|---|---|
| Account, file records, folders, share links, API keys, agent sessions, emergency contacts | At once, in one transaction |
| Sessions on all devices | At once. A leftover refresh token stops working and expires within 7 days |
| Encrypted files in storage, including uploads that were never registered | Right after the transaction |

Storage can't be part of a database transaction, so the same transaction adds the user id to `deleted_accounts`. Erasing the files works from that list, right after the deletion and every 6 hours. If storage is down, it is tried again.

An upload link issued just before the deletion keeps working for up to an hour (`MINIO_PRESIGNED_URL_EXPIRY`). An id therefore stays on the list for that time plus a day, and leaves it once storage is found empty.

Files are only erased under `user/<full user id>/`, and never while an account with that id exists. That matters if a database backup is ever restored: accounts deleted since the backup come back and have to be deleted again.

Not deleted: server logs, which contain user ids and IP addresses, and files paid for with x402, which have no account.

## Requests by email

Ask the person to delete the account under Settings. A message is not proof of who owns an account.
