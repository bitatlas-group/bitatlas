# Account keys: how login works without your password

## Goal

The server can check who you are without receiving your password, your master key, or anything that reveals them directly.

Until December 2026 the browser sent the password to `/auth/login`. The server also held the salt, so a compromised server could have derived the master key.

## Keys

| Key | Made from | Where it goes |
|---|---|---|
| Stretched key | PBKDF2-SHA256(password, login salt, 600,000 rounds) | Stays in the browser |
| Login key | HKDF-SHA256(stretched key, `bitatlas/login-key/v2`) | Sent at login. The server stores its bcrypt hash |
| Wrapping key | HKDF-SHA256(stretched key, `bitatlas/wrapping-key/v2`) | Stays in the browser |
| Master key | Random 256 bits. Older accounts keep the one they had | Stored on the server, encrypted with the wrapping key |
| File keys | Random 256 bits per file | Stored on the server, encrypted with the master key |

HKDF is one-way, so the login key does not reveal the stretched key or the wrapping key.

The password is normalised with Unicode NFKC first, so the same password works from any keyboard. Agents use the master key as `BITATLAS_MASTER_KEY`.

## Login

1. `POST /auth/prelogin` with the email returns the login salt and round count. Unknown emails get a stable made-up salt, so they look like version 2 accounts. A version 1 answer does show that the account exists, which `/auth/register` shows too.
2. The browser derives the login key and the wrapping key.
3. `POST /auth/login` with the email and login key returns a session and the encrypted master key.
4. The browser decrypts the master key and keeps it in memory.

The browser refuses fewer than 600,000 rounds, so a server cannot ask for a login key that is easy to guess from.

## Migration

Accounts have an `auth_version`. Existing accounts are version 1 and new ones are version 2.

An account moves to version 2 at its next login. The browser already knows the master key at that point, because version 1 derives it from the password:

1. `prelogin` answers version 1 with the old salt.
2. The browser derives the existing master key the old way, encrypts it under a new wrapping key, and checks that it can decrypt the result.
3. It sends the password one last time, together with the new login key and the encrypted master key.
4. The server checks the password and saves the new values in one database update. If anything is wrong, nothing changes.

The master key stays the same, so files, share links and agents keep working and no file is re-encrypted.

bcrypt ignores everything after 72 bytes, so the server cannot tell whether the end of a longer password was typed correctly. Upgrading with a mistyped end would save the wrong master key. For those passwords the server signs the user in the old way, without upgrading, and sends the encrypted file keys. The browser upgrades the account only if it can open every one of them. One is not enough, because that file may have been uploaded after the same typo. If a file doesn't open or there are none, the account stays on version 1, keeps sending its password, and tries again at the next login.

The password has to be sent that one time because the server has nothing else to check it against. The server refuses a password for version 2 accounts, and refuses one from a version 1 account unless it comes with the upgrade.

## Rolling back

The migration only adds columns and loosens two. The previous release runs on the new schema.

Deploys migrate before the new version starts. If a migration fails, Postgres undoes it and the old version keeps running, but Prisma refuses later deploys until someone marks it as handled on the server:

```bash
docker compose -f docker-compose.prod.yml run --rm api npx prisma migrate resolve --rolled-back 20261228_split_login_keys
```

Upgraded accounts keep their old password hash and salt for now, so the previous release can still sign them in and decrypt their files. Accounts created after the change cannot sign in to the previous release.

## Cleanup

Once a rollback is no longer needed, delete the old values from upgraded accounts:

```sql
UPDATE users SET password_hash = NULL, encryption_salt = NULL WHERE auth_version = 2;
```

This matters for security. Until then, someone with a copy of the database can test password guesses for upgraded accounts at the old cost of 100,000 rounds. New accounts are not affected.

Later, remove the version 1 path. That also closes the downgrade described under Limits. Two groups need a decision first, because only their owner can upgrade them: accounts that have not signed in by then, and accounts with a password of 72 bytes or more whose files don't all open with it.

## Limits

- **Weak passwords.** Someone with the database can test guesses offline. 600,000 rounds makes each guess slower, but does not save a weak password. The 12-character minimum is checked in the browser only, because the server never sees the password.
- **The web app itself.** A compromised server could serve code that steals passwords. Any web app has this limit. The local MCP server does not.
- **Downgrade.** While version 1 exists, a compromised API could claim an account is still version 1 and be sent its password.
- **Metadata.** File names, folder names, types, sizes and times are not encrypted.
- **The hosted MCP server.** It receives the master key with each request. Run the MCP server locally to avoid that.
- **Lost passwords.** The master key cannot be recovered without the password. A master key saved from Settings only helps together with a working API key, because the web app has no way to enter it.
