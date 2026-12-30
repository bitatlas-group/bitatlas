// Does the live site use post-quantum key exchange?
// Offers only X25519MLKEM768, so the handshake fails if the server can't do it.
// Needs Node 24. Fails the deploy only when REQUIRE_PQ_TLS is "true".
import tls from 'node:tls';

const GROUP = 'X25519MLKEM768';
const HOSTS = ['bitatlas.com', 'api.bitatlas.com', 's3.bitatlas.com', 'mcp.bitatlas.com'];
const required = process.env.REQUIRE_PQ_TLS === 'true';

const check = (host) =>
  new Promise((resolve) => {
    const socket = tls.connect(
      { host, port: 443, servername: host, ecdhCurve: GROUP, minVersion: 'TLSv1.3', timeout: 15_000 },
      () => { socket.destroy(); resolve(null); },
    );
    socket.on('timeout', () => { socket.destroy(); resolve('timed out'); });
    socket.on('error', (err) => resolve(err.code ?? err.message));
  });

let failed = false;
for (const host of HOSTS) {
  const error = await check(host);
  console.log(`${host}: ${error ? `no ${GROUP} (${error})` : GROUP}`);
  failed ||= Boolean(error);
}

if (failed) {
  console.log(`::${required ? 'error' : 'warning'}::Not every domain accepts ${GROUP}. See docs/post-quantum-tls.md.`);
  if (required) process.exitCode = 1;
}
