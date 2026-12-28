import { describe, expect, it } from 'vitest';
import {
  createAccountKeys,
  derivePasswordKeys,
  unwrapMasterKey,
  unwrapMasterKeyHex,
  upgradeAccountKeys,
} from './accountKeys';
import { decryptFile, encryptFile } from './fileEncryption';

const PASSWORD = 'correct horse battery staple';
const SALT = '0f'.repeat(32);
const LEGACY_SALT = 'ab'.repeat(32);

// Computed separately with Python's hashlib and hmac. If one of these changes,
// people can no longer sign in or open their files.
const LOGIN_KEY = '5f4d2a1113a2cfb37e140232562983f44a3b64cd156b1dc38c98e6f56520d342';
const LEGACY_MASTER_KEY = '7b77476caee6a6ef96db0f4e9fb3b8595c21791ba6c3124e2dc9bae79adfa30f';

const unlock = async (password: string, keys: { loginSalt: string; kdfIterations: number }) =>
  (await derivePasswordKeys(password, keys.loginSalt, keys.kdfIterations)).wrappingKey;

describe('derivePasswordKeys', () => {
  it('derives the documented login key', async () => {
    expect((await derivePasswordKeys(PASSWORD, SALT, 600_000)).loginKey).toBe(LOGIN_KEY);
  });

  it('gives the same key for the same password typed as composed or combining characters', async () => {
    const composed = await derivePasswordKeys('pässwörd für alle', SALT, 600_000);
    const combining = await derivePasswordKeys('pässwörd für alle'.normalize('NFD'), SALT, 600_000);
    expect(combining.loginKey).toBe(composed.loginKey);
  });

  it.each([
    ['too few rounds', SALT, 599_999],
    ['too many rounds', SALT, 5_000_001],
    ['no rounds', SALT, undefined as unknown as number],
    ['a short salt', '0f', 600_000],
    ['an empty salt', '', 600_000],
  ])('refuses %s', async (_name, salt, iterations) => {
    await expect(derivePasswordKeys(PASSWORD, salt, iterations)).rejects.toThrow('unsafe login settings');
  });
});

describe('createAccountKeys', () => {
  it('protects a random master key that only the right password opens', async () => {
    const { keys } = await createAccountKeys(PASSWORD);

    expect(await unwrapMasterKeyHex(keys, await unlock(PASSWORD, keys))).toMatch(/^[0-9a-f]{64}$/);
    await expect(unwrapMasterKeyHex(keys, await unlock('wrong password', keys))).rejects.toThrow();
  });

  it('shares nothing between two accounts with the same password', async () => {
    const [a, b] = await Promise.all([createAccountKeys(PASSWORD), createAccountKeys(PASSWORD)]);

    expect(a.keys.loginSalt).not.toBe(b.keys.loginSalt);
    expect(a.keys.loginKey).not.toBe(b.keys.loginKey);
    expect(a.keys.wrappedMasterKey).not.toBe(b.keys.wrappedMasterKey);
  });

  it('gives the server exactly these values, in the format it accepts', async () => {
    const { keys } = await createAccountKeys(PASSWORD);

    expect(keys).toEqual({
      loginSalt: expect.stringMatching(/^[0-9a-f]{64}$/),
      kdfIterations: 600_000,
      loginKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      wrappedMasterKey: expect.stringMatching(/^[A-Za-z0-9+/]{64}$/),
      wrappedMasterKeyIv: expect.stringMatching(/^[A-Za-z0-9+/]{16}$/),
    });
  });
});

describe('upgradeAccountKeys', () => {
  it('keeps the master key of a version 1 account', async () => {
    const { keys } = await upgradeAccountKeys(PASSWORD, LEGACY_SALT);

    expect(await unwrapMasterKeyHex(keys, await unlock(PASSWORD, keys))).toBe(LEGACY_MASTER_KEY);
  });

  it('opens files from before the upgrade, right away and at the next login', async () => {
    const legacyKey = await crypto.subtle.importKey(
      'raw', Uint8Array.from(LEGACY_MASTER_KEY.match(/../g)!, (h) => parseInt(h, 16)), 'AES-GCM', false, ['encrypt']
    );
    const file = await encryptFile(new File(['from before'], 'old.txt'), legacyKey);

    const { keys, masterKey } = await upgradeAccountKeys(PASSWORD, LEGACY_SALT);
    const nextLogin = await unwrapMasterKey(keys, await unlock(PASSWORD, keys));

    for (const key of [masterKey, nextLogin]) {
      const content = await decryptFile(
        file.encryptedBlob, file.ownerEncryptedKey, file.ownerIv, file.fileIv, file.authTag, key
      );
      expect(new TextDecoder().decode(content)).toBe('from before');
    }
  });
});
