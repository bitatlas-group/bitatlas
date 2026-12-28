import { ApiError, authApi, type AuthResponse } from './api';
import { derivePasswordKeys, unwrapMasterKey, upgradeAccountKeys } from './crypto/accountKeys';
import { unwrapRawFileKey } from './crypto/fileEncryption';

export interface SignIn {
  session: AuthResponse;
  masterKey: CryptoKey;
}

/**
 * Sign in without sending the password. Version 1 accounts send it one more time
 * and are upgraded on the way. See docs/account-keys.md.
 */
export async function signIn(email: string, password: string): Promise<SignIn> {
  try {
    return await attempt(email, password);
  } catch (err) {
    // Another tab or device upgraded the account while we were doing the same: use its keys.
    if (err instanceof ApiError && err.status === 409) return attempt(email, password);
    throw err;
  }
}

async function attempt(email: string, password: string): Promise<SignIn> {
  const prelogin = await authApi.prelogin(email);

  if (prelogin.authVersion === 2) {
    const { loginKey, wrappingKey } = await derivePasswordKeys(password, prelogin.loginSalt, prelogin.kdfIterations);
    const session = await authApi.login(email, loginKey);
    return { session, masterKey: await unwrapMasterKey(session, wrappingKey) };
  }

  const { keys, masterKey } = await upgradeAccountKeys(password, prelogin.encryptionSalt);
  const session = await authApi.loginAndUpgrade(email, password, keys);
  if (!session.confirmWith) return { session, masterKey };

  // The server can't check the end of a very long password, so it signed us in
  // without upgrading. Upgrade only if our key opens every file. One is not enough:
  // it may have been uploaded after the same typo.
  const opened = await Promise.allSettled(
    session.confirmWith.map((file) => unwrapRawFileKey(file.ownerEncryptedKey, file.ownerIv, masterKey))
  );
  const confirmed = opened.length > 0 && opened.every((result) => result.status === 'fulfilled');
  return {
    session: confirmed ? await authApi.loginAndUpgrade(email, password, keys, true) : session,
    masterKey,
  };
}
