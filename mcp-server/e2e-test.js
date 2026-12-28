// Registers a throwaway account on the live API, uploads an encrypted file the
// way the web app does, reads it back and deletes it. The account itself stays.
//
// Run: node e2e-test.js   (API_URL=http://localhost:4001 for another server)

const assert = require('assert');
const axios = require('axios');
const crypto = require('crypto');

const API_URL = process.env.API_URL || 'https://api.bitatlas.com';

/** AES-256-GCM. Appends the tag, like the Web Crypto API. */
function encrypt(plaintext, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  return { iv, data: Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]) };
}

function decrypt(data, key, iv) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
}

/** Same steps as packages/web/src/lib/crypto/accountKeys.ts. See docs/account-keys.md. */
function passwordKeys(password, loginSalt, kdfIterations) {
  const stretched = crypto.pbkdf2Sync(password.normalize('NFKC'), Buffer.from(loginSalt, 'hex'), kdfIterations, 32, 'sha256');
  const derive = (info) => Buffer.from(crypto.hkdfSync('sha256', stretched, '', info, 32));
  return { loginKey: derive('bitatlas/login-key/v2').toString('hex'), wrappingKey: derive('bitatlas/wrapping-key/v2') };
}

async function run() {
  const email = `e2e-${Date.now()}@bitatlas.com`;
  const password = crypto.randomBytes(16).toString('hex');
  const masterKey = crypto.randomBytes(32);

  console.log('1. Registering a test user...');
  const loginSalt = crypto.randomBytes(32).toString('hex');
  const { loginKey, wrappingKey } = passwordKeys(password, loginSalt, 600000);
  const wrapped = encrypt(masterKey, wrappingKey);
  await axios.post(`${API_URL}/auth/register`, {
    email,
    loginSalt,
    kdfIterations: 600000,
    loginKey,
    wrappedMasterKey: wrapped.data.toString('base64'),
    wrappedMasterKeyIv: wrapped.iv.toString('base64'),
  });

  console.log('2. Signing in and recovering the master key...');
  const { data: prelogin } = await axios.post(`${API_URL}/auth/prelogin`, { email });
  const keys = passwordKeys(password, prelogin.loginSalt, prelogin.kdfIterations);
  const { data: login } = await axios.post(`${API_URL}/auth/login`, { email, loginKey: keys.loginKey });
  const recovered = decrypt(
    Buffer.from(login.wrappedMasterKey, 'base64'), keys.wrappingKey, Buffer.from(login.wrappedMasterKeyIv, 'base64')
  );
  assert.ok(recovered.equals(masterKey), 'master key changed');

  console.log('3. Creating an API key...');
  const session = { headers: { Authorization: `Bearer ${login.accessToken}` } };
  const { data: apiKey } = await axios.post(
    `${API_URL}/keys`, { name: 'e2e-test', permissions: ['read', 'write', 'delete'] }, session
  );
  const api = axios.create({ baseURL: API_URL, headers: { Authorization: `Bearer ${apiKey.key}` } });

  console.log('4. Encrypting and uploading a file...');
  const content = Buffer.from('BitAtlas E2E Test - The Lobster Lives! 🦞');
  const fileKey = crypto.randomBytes(32);
  const file = encrypt(content, fileKey);
  const owner = encrypt(fileKey, recovered);
  const { data: upload } = await api.post('/vault/files/upload-url', { fileName: 'e2e.txt' });
  await axios.put(upload.uploadUrl, file.data.subarray(0, -16), { headers: { 'Content-Type': 'application/octet-stream' } });
  const { data: created } = await api.post('/vault/files', {
    name: 'e2e.txt',
    mimeType: 'text/plain',
    sizeBytes: file.data.length - 16,
    originalSizeBytes: content.length,
    storageKey: upload.storageKey,
    ownerEncryptedKey: owner.data.toString('base64'),
    ownerIv: owner.iv.toString('base64'),
    fileIv: file.iv.toString('base64'),
    authTag: file.data.subarray(-16).toString('base64'),
  });

  console.log('5. Downloading and decrypting it...');
  const { data: download } = await api.get(`/vault/files/${created.id}/download-url`);
  const { data: blob } = await axios.get(download.downloadUrl, { responseType: 'arraybuffer' });
  const meta = download.encryptionMetadata;
  const downloadedKey = decrypt(Buffer.from(meta.ownerEncryptedKey, 'base64'), recovered, Buffer.from(meta.ownerIv, 'base64'));
  const decrypted = decrypt(
    Buffer.concat([Buffer.from(blob), Buffer.from(meta.authTag, 'base64')]), downloadedKey, Buffer.from(meta.fileIv, 'base64')
  );
  assert.ok(decrypted.equals(content), 'content changed');

  console.log('6. Cleaning up...');
  await api.delete(`/vault/files/${created.id}`);
  await axios.delete(`${API_URL}/keys/${apiKey.id}`, session);

  console.log('✅ E2E TEST PASSED');
}

run().catch((err) => {
  console.error('❌ E2E TEST FAILED:', err.response?.data || err.message);
  process.exit(1);
});
