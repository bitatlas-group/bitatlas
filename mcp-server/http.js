#!/usr/bin/env node
'use strict';

// Remote Streamable-HTTP entry for the BitAtlas MCP server (Smithery "External
// URL" listing). Each request builds a fresh, stateless server from the agent's
// own credentials — passed as headers by the Smithery gateway — so one public
// endpoint safely serves many agents without sharing keys.
//
// ponytail: Node stdlib http, no Express. The MCP SDK transport already does
// the protocol work; we just route POST /mcp to it.
//
// SECURITY: in a multi-tenant deployment, do NOT set BITATLAS_API_KEY /
// BITATLAS_MASTER_KEY in the process env — buildServer falls back to env, so a
// host key would be handed to any agent that sends no header. Env fallback is
// for single-tenant self-hosting only.
//
// Uploads are off here: bitatlas_upload_file opens a path on this machine, which
// would let any caller read the server's files.

const http = require('http');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { buildServer } = require('./index.js');

const PORT = process.env.PORT || 8000;

// Tool calls are small, because uploads are off here.
const MAX_BODY_BYTES = 1024 * 1024;

/** Returns the request body, or null if it is over the limit. */
async function readBody(req) {
  const chunks = [];
  let size = 0;
  // Keep the connection open on an early return, so the 413 can still be sent.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Smithery's gateway passes per-connection config through transparently as
// BOTH query params and headers. Read each field from either location (header
// first) so the server works regardless of how the config schema is declared
// or whether a client strips custom headers.
//
// The API and web addresses are deliberately not read from the request: this
// server would then send requests to any address a caller names, including ones
// only reachable from inside our network. Self-hosters set BITATLAS_API_URL and
// BITATLAS_WEB_URL in the environment.
function credsFromRequest(req) {
  const q = new URL(req.url, 'http://localhost').searchParams;
  // A key in the URL can end up in web server logs. It still works, because we
  // don't know who relies on it. This shows us, without logging the key.
  for (const name of ['bitatlasMasterKey', 'bitatlasWalletKey']) {
    if (q.has(name)) console.error(`[http] ${name} was sent in the URL. Send it as a header instead.`);
  }
  const pick = (header, query) => req.headers[header] || q.get(query) || undefined;
  return {
    apiKey: pick('x-bitatlas-api-key', 'bitatlasApiKey'),
    masterKey: pick('x-bitatlas-master-key', 'bitatlasMasterKey'),
    walletKey: pick('x-bitatlas-wallet-key', 'bitatlasWalletKey'),
  };
}

const httpServer = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"status":"ok"}');
    return;
  }

  if (pathname !== '/mcp') {
    res.writeHead(404).end();
    return;
  }

  // Route every method on /mcp to the transport — POST (messages), GET (SSE
  // stream), DELETE (teardown). The transport returns spec-correct responses,
  // e.g. 405 for GET in stateless mode, rather than a bare 404 that stalls
  // gateways probing for a server->client stream (Smithery does this).
  // Log method + path only — never req.url, which carries creds in the query.
  console.error(`[http] ${req.method} ${pathname}`);

  // Stateless: a fresh server + transport per request, no session reuse.
  const server = buildServer(credsFromRequest(req), { localFiles: false });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });

  try {
    await server.connect(transport);
    const body = req.method === 'POST' ? await readBody(req) : '';
    if (body === null) {
      res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Request too large' }, id: null }));
      return;
    }
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  } catch (err) {
    console.error('[http] request error:', err.message);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }));
    }
  }
});

httpServer.listen(PORT, () => {
  console.error(`BitAtlas MCP Server (Streamable HTTP) listening on :${PORT}/mcp`);
});
