import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, authApi } from './api';
import { upgradeAccountKeys } from './crypto/accountKeys';
import { encryptFile } from './crypto/fileEncryption';
import { signIn } from './signIn';

vi.mock('./api', async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import('./api')>()).ApiError,
  authApi: { prelogin: vi.fn(), login: vi.fn(), loginAndUpgrade: vi.fn() },
}));

const EMAIL = 'someone@example.com';
const SALT = 'ab'.repeat(32);
const LONG = 'a very long passphrase '.repeat(4); // over 72 bytes
const session = { user: { id: '1', email: EMAIL, createdAt: '' }, accessToken: 'a', refreshToken: 'r' };

/** A file key as the server stores it, for a file uploaded after typing this password. */
async function fileMadeWith(password: string) {
  const { masterKey } = await upgradeAccountKeys(password, SALT);
  const { ownerEncryptedKey, ownerIv } = await encryptFile(new File(['x'], 'x'), masterKey);
  return { ownerEncryptedKey, ownerIv };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authApi.prelogin).mockResolvedValue({ authVersion: 1, encryptionSalt: SALT });
  vi.mocked(authApi.loginAndUpgrade).mockResolvedValue(session);
});

describe('signIn', () => {
  it('never sends the password of a version 2 account', async () => {
    const { keys } = await upgradeAccountKeys('correct password', SALT);
    vi.mocked(authApi.prelogin).mockResolvedValue({ ...keys, authVersion: 2 });
    vi.mocked(authApi.login).mockResolvedValue({ ...session, ...keys });

    await signIn(EMAIL, 'correct password');

    expect(authApi.login).toHaveBeenCalledWith(EMAIL, keys.loginKey);
    expect(authApi.loginAndUpgrade).not.toHaveBeenCalled();
  });

  it('upgrades a version 1 account in one request', async () => {
    await signIn(EMAIL, 'correct password');

    expect(authApi.loginAndUpgrade).toHaveBeenCalledTimes(1);
    expect(authApi.login).not.toHaveBeenCalled();
  });

  it('starts over once when another device upgraded first', async () => {
    const { keys } = await upgradeAccountKeys('correct password', SALT);
    vi.mocked(authApi.loginAndUpgrade).mockRejectedValue(new ApiError('updated', 409));
    vi.mocked(authApi.prelogin)
      .mockResolvedValueOnce({ authVersion: 1, encryptionSalt: SALT })
      .mockResolvedValueOnce({ ...keys, authVersion: 2 });
    vi.mocked(authApi.login).mockResolvedValue({ ...session, ...keys });

    await expect(signIn(EMAIL, 'correct password')).resolves.toMatchObject({ session });
    expect(authApi.loginAndUpgrade).toHaveBeenCalledTimes(1);
  });

  it('does not retry a wrong password', async () => {
    vi.mocked(authApi.loginAndUpgrade).mockRejectedValue(new ApiError('Invalid email or password', 401));

    await expect(signIn(EMAIL, 'wrong password')).rejects.toThrow('Invalid email or password');
    expect(authApi.prelogin).toHaveBeenCalledTimes(1);
  });

  describe('with a password the server cannot fully check', () => {
    const typo = `${LONG}x`;
    const signInWith = async (password: string, files: Awaited<ReturnType<typeof fileMadeWith>>[]) => {
      vi.mocked(authApi.loginAndUpgrade).mockResolvedValueOnce({ ...session, confirmWith: files });
      await signIn(EMAIL, password);
      return vi.mocked(authApi.loginAndUpgrade).mock.calls.some(([, , , keyConfirmed]) => keyConfirmed);
    };

    it('upgrades when the key opens every file', async () => {
      expect(await signInWith(LONG, [await fileMadeWith(LONG), await fileMadeWith(LONG)])).toBe(true);
    });

    it('stays signed in without upgrading when the end was mistyped', async () => {
      expect(await signInWith(typo, [await fileMadeWith(LONG)])).toBe(false);
    });

    it('does not upgrade to a typo that was used to upload a file before', async () => {
      expect(await signInWith(typo, [await fileMadeWith(typo), await fileMadeWith(LONG)])).toBe(false);
    });

    it('does not upgrade without files to check', async () => {
      expect(await signInWith(LONG, [])).toBe(false);
    });
  });
});
