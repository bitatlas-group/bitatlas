/**
 * Account keys: turns the password into a login key (sent to the server) and a
 * wrapping key (never sent) that protects the master key.
 *
 * Design and migration: docs/account-keys.md
 */
import { arrayBufferToBase64, base64ToArrayBuffer } from './fileEncryption';

const KDF_ITERATIONS = 600_000;
/** Limits for what the server may ask for. Too few rounds would make the login key easy to guess from. */
const MAX_KDF_ITERATIONS = 5_000_000;
const LEGACY_KDF_ITERATIONS = 100_000;

/** Answer from POST /auth/prelogin */
export type Prelogin =
  | { authVersion: 1; encryptionSalt: string }
  | { authVersion: 2; loginSalt: string; kdfIterations: number };

export interface WrappedMasterKey {
  wrappedMasterKey: string; // Base64
  wrappedMasterKeyIv: string; // Base64
}

/** Everything the server stores for an account. It hashes the login key first. */
export interface AccountKeys extends WrappedMasterKey {
  loginSalt: string; // Hex
  kdfIterations: number;
  loginKey: string; // Hex
}

type Bytes = Uint8Array<ArrayBuffer>;

const encode = (text: string): Bytes => new TextEncoder().encode(text);
const toHex = (bytes: Bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string): Bytes => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

async function pbkdf2(password: string, salt: Bytes, iterations: number): Promise<Bytes> {
  const material = await crypto.subtle.importKey('raw', encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, 256)
  );
}

async function hkdf(secret: Bytes, info: string): Promise<Bytes> {
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encode(info) },
      material,
      256
    )
  );
}

const importAesKey = (raw: Bytes) =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Derive the login key and the wrapping key. The password itself goes no further than this. */
export async function derivePasswordKeys(
  password: string,
  loginSalt: string,
  kdfIterations: number
): Promise<{ loginKey: string; wrappingKey: CryptoKey }> {
  if (!(kdfIterations >= KDF_ITERATIONS && kdfIterations <= MAX_KDF_ITERATIONS) || !/^[0-9a-f]{64}$/.test(loginSalt)) {
    throw new Error('The server sent unsafe login settings, so your password was not used.');
  }
  // NFKC: the same password typed on another keyboard must give the same key.
  const stretched = await pbkdf2(password.normalize('NFKC'), fromHex(loginSalt), kdfIterations);
  return {
    loginKey: toHex(await hkdf(stretched, 'bitatlas/login-key/v2')),
    wrappingKey: await importAesKey(await hkdf(stretched, 'bitatlas/wrapping-key/v2')),
  };
}

/** Decrypt the master key. Throws if the password was wrong. */
async function unwrapRaw(wrapped: WrappedMasterKey, wrappingKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToArrayBuffer(wrapped.wrappedMasterKeyIv) },
      wrappingKey,
      base64ToArrayBuffer(wrapped.wrappedMasterKey)
    )
  );
}

/** The master key, ready to encrypt and decrypt file keys. It cannot be exported again. */
export const unwrapMasterKey = async (wrapped: WrappedMasterKey, wrappingKey: CryptoKey) =>
  importAesKey(await unwrapRaw(wrapped, wrappingKey));

/** The master key as hex, for BITATLAS_MASTER_KEY. */
export const unwrapMasterKeyHex = async (wrapped: WrappedMasterKey, wrappingKey: CryptoKey) =>
  toHex(await unwrapRaw(wrapped, wrappingKey));

/** Protect a master key with a password, using a fresh salt. */
async function protectMasterKey(
  password: string,
  masterKey: Bytes
): Promise<{ keys: AccountKeys; masterKey: CryptoKey }> {
  const loginSalt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const { loginKey, wrappingKey } = await derivePasswordKeys(password, loginSalt, KDF_ITERATIONS);

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped: WrappedMasterKey = {
    wrappedMasterKey: arrayBufferToBase64(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrappingKey, masterKey)
    ),
    wrappedMasterKeyIv: arrayBufferToBase64(iv),
  };

  // Losing this key would lose every file, so prove it can be recovered before anything is saved.
  if ((await unwrapMasterKeyHex(wrapped, wrappingKey)) !== toHex(masterKey)) {
    throw new Error('Could not protect your encryption key. Nothing was changed.');
  }

  return {
    keys: { loginSalt, kdfIterations: KDF_ITERATIONS, loginKey, ...wrapped },
    masterKey: await importAesKey(masterKey),
  };
}

/** Keys for a new account, with a random master key. */
export const createAccountKeys = (password: string) =>
  protectMasterKey(password, crypto.getRandomValues(new Uint8Array(32)));

/**
 * Keys for moving a version 1 account to version 2. Version 1 used
 * PBKDF2(password, salt) as the master key. It stays the same, so existing
 * files, share links and agents keep working.
 */
export const upgradeAccountKeys = async (password: string, encryptionSalt: string) =>
  protectMasterKey(password, await pbkdf2(password, encode(encryptionSalt), LEGACY_KDF_ITERATIONS));
