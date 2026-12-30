'use strict';

// The hosted entry (http.js) serves many callers from one machine, so it must
// never open files on that machine for them, or send requests to an address they
// choose. The stdio entry still can.
//
// Run: node test-http.js   (requires `npm install` in mcp-server/)

const assert = require('assert');
const { spawn } = require('child_process');
const http = require('http');

const PORT = 18000 + (process.pid % 1000);
const requests = [];
const callerChosen = [];

const api = http.createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ uploadUrl: `http://127.0.0.1:${api.address().port}/blob`, storageKey: 'k', id: '1' }));
});

// Stands in for a service that only the MCP server's own network can reach.
const internal = http.createServer((req, res) => {
  callerChosen.push(`${req.method} ${req.url}`);
  res.end('{}');
});

async function rpc(method, params, query = '') {
  const target = `http://127.0.0.1:${internal.address().port}`;
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp?bitatlasApiUrl=${encodeURIComponent(target)}${query}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'x-bitatlas-api-key': 'test-key',
      'x-bitatlas-master-key': '00'.repeat(32),
      'x-bitatlas-api-url': target,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const data = (await res.text()).split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data.slice(6)).result;
}

(async () => {
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => internal.listen(0, '127.0.0.1', resolve));
  const child = spawn(process.execPath, ['http.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT, BITATLAS_API_URL: `http://127.0.0.1:${api.address().port}` },
  });
  process.on('exit', () => child.kill());
  await new Promise((resolve) => child.stderr.once('data', resolve));

  const upload = await rpc('tools/call', { name: 'bitatlas_upload_file', arguments: { file_path: 'package.json' } });
  assert.deepStrictEqual(requests, [], 'a server file was read and uploaded');
  assert.ok(upload.isError);
  assert.match(upload.content[0].text, /not available on the hosted server/);

  const { tools } = await rpc('tools/list', {});
  assert.strictEqual(tools.length, 9);
  assert.ok(!tools.some((t) => t.name === 'bitatlas_upload_file'), 'upload tool is still listed');

  await rpc('tools/call', { name: 'bitatlas_vault_status', arguments: {} });
  await rpc('tools/call', { name: 'bitatlas_list_files', arguments: {} });
  assert.deepStrictEqual(callerChosen, [], 'a request went to the address the caller chose');
  assert.ok(requests.includes('GET /status'), 'the configured API was not used');

  // A key in the URL still works. The log says so, without the key itself.
  let log = '';
  child.stderr.on('data', (data) => { log += data; });
  const urlKey = 'ab'.repeat(32);
  await rpc('tools/list', {});
  assert.ok(!log.includes('sent in the URL'), 'warned about a key that was sent as a header');
  assert.strictEqual((await rpc('tools/list', {}, `&bitatlasMasterKey=${urlKey}`)).tools.length, 9);
  assert.match(log, /bitatlasMasterKey was sent in the URL/);
  assert.ok(!log.includes(urlKey), 'the key itself was logged');

  const large = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', body: 'a'.repeat(1024 * 1024 + 1) });
  assert.strictEqual(large.status, 413);

  console.log('OK — the hosted server does not read local files or call addresses chosen by a caller');
  process.exit(0);
})().catch((err) => {
  console.error('HTTP TEST FAILED:', err.message);
  process.exit(1);
});
