'use strict';

// Wallet mode against a stand-in API: does an anonymous agent pay for an
// upload, get its access token, and use it to read and delete the file?
// No real network or money. The key below is a public test key.
//
// Run: node test-wallet-mode.js   (requires `npm install` in mcp-server/)

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { buildServer } = require('./index.js');

const WALLET_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const FILE_ID = '550e8400-e29b-41d4-a716-446655440000';
const PRICES = {
  'POST /vault/files/upload-url': '10000',
  'POST /vault/files': '10000',
  [`GET /vault/files/${FILE_ID}/download-url`]: '5000',
};

const paid = [];
let overcharge = false;
let blob;
let file;

const api = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const base = `http://127.0.0.1:${api.address().port}`;
  const route = `${req.method} ${req.url}`;
  const send = (status, data, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(data));
  };

  if (route === 'PUT /blob') { blob = body; return send(200, {}); }
  if (route === 'GET /blob') return res.end(blob);
  if (route === 'GET /status') return send(200, { status: 'ok', checks: {} });

  if (PRICES[route]) {
    const signature = req.headers['payment-signature'];
    if (!signature) {
      const quote = {
        x402Version: 2,
        resource: { url: base + req.url },
        accepts: [{
          scheme: 'exact',
          network: 'eip155:8453',
          amount: overcharge ? '50001' : PRICES[route],
          asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          payTo: '0x000000000000000000000000000000000000dEaD',
          maxTimeoutSeconds: 60,
          extra: { name: 'USD Coin', version: '2' },
        }],
      };
      return send(402, {}, { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(quote)).toString('base64') });
    }
    const { payload } = JSON.parse(Buffer.from(signature, 'base64').toString());
    paid.push(payload.authorization.value);
  }

  if (route === 'POST /vault/files/upload-url') return send(200, { uploadUrl: `${base}/blob`, storageKey: 'x402-anon/1' });
  if (route === 'POST /vault/files') {
    file = { ...JSON.parse(body), id: FILE_ID, accessToken: 'secret-token', expiresAt: '2030-01-01T00:00:00.000Z' };
    return send(201, file);
  }
  if (!file || req.headers['x-access-token'] !== file.accessToken) return send(403, { error: 'X-Access-Token header required' });
  if (req.url.endsWith('/download-url')) return send(200, { downloadUrl: `${base}/blob`, encryptionMetadata: file });
  if (req.method === 'DELETE') { file = undefined; return send(200, { ok: true }); }
  return send(200, file);
});

(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const server = buildServer({
    walletKey: WALLET_KEY,
    masterKey: '11'.repeat(32),
    apiUrl: `http://127.0.0.1:${api.address().port}`,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'wallet', version: '0' }, { capabilities: {} });
  await client.connect(clientTransport);
  const call = async (name, args = {}) => {
    const { isError, content } = await client.callTool({ name, arguments: args });
    return { isError: Boolean(isError), text: content[0].text };
  };

  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bitatlas-')), 'note.txt');
  fs.writeFileSync(filePath, 'hello from a wallet');

  // A price above the cap is never signed.
  overcharge = true;
  assert.ok((await call('bitatlas_upload_file', { file_path: filePath })).isError);
  assert.deepStrictEqual(paid, []);
  overcharge = false;

  const upload = await call('bitatlas_upload_file', { file_path: filePath });
  assert.ok(!upload.isError, upload.text);
  const { id, accessToken } = JSON.parse(upload.text);
  assert.strictEqual(accessToken, 'secret-token');
  assert.deepStrictEqual(paid, ['10000', '10000']);
  assert.ok(!blob.includes('hello'), 'file was uploaded unencrypted');

  // Without the token nothing is requested or paid.
  assert.match((await call('bitatlas_get_file', { file_id: id })).text, /access_token is required/);
  assert.strictEqual(paid.length, 2);

  const download = await call('bitatlas_get_file', { file_id: id, access_token: accessToken });
  assert.ok(!download.isError, download.text);
  assert.strictEqual(JSON.parse(download.text).content, 'hello from a wallet');
  assert.deepStrictEqual(paid, ['10000', '10000', '5000']);

  // Account-only tools and status explain themselves and cost nothing.
  assert.match((await call('bitatlas_list_files')).text, /needs a BitAtlas account/);
  assert.ok(!(await call('bitatlas_vault_status')).isError);
  assert.strictEqual(paid.length, 3);

  assert.ok(!(await call('bitatlas_delete_file', { file_id: id, access_token: accessToken })).isError);
  assert.strictEqual(file, undefined);

  console.log('OK — wallet mode paid, uploaded, downloaded and deleted a file');
  process.exit(0);
})().catch((err) => {
  console.error('WALLET MODE FAILED:', err.message);
  process.exit(1);
});
