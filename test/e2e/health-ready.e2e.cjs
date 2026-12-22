// Real main.js and PostgreSQL. The app reaches the database through a local TCP
// proxy, so the test can cut the database off without stopping the shared server.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const net = require('node:net');
const { resolve } = require('node:path');
require('dotenv').config({ quiet: true });

const sockets = new Set();
let target, proxy, proxyPort, server, base;
let logs = '';

function openProxy(port) {
  proxy = net.createServer(client => {
    const upstream = net.connect(target);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => { sockets.delete(socket); client.destroy(); upstream.destroy(); });
    }
    client.pipe(upstream).pipe(client);
  });
  proxy.listen(port, '127.0.0.1');
  return once(proxy, 'listening');
}

async function closeProxy() {
  if (!proxy?.listening) return;
  const closed = once(proxy, 'close');
  proxy.close();
  for (const socket of sockets) socket.destroy();
  await closed;
}

const get = path => fetch(`${base}${path}`, { signal: AbortSignal.timeout(10000) });

async function waitReady() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    assert.equal(server.exitCode, null, `App exited:\n${logs}`);
    try { if ((await get('/health/ready')).status === 200) return; } catch { /* not listening yet */ }
    await new Promise(ok => setTimeout(ok, 150));
  }
  assert.fail(`/health/ready did not return 200:\n${logs}`);
}

before(async () => {
  const connectionString = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  assert.ok(connectionString, 'Set E2E_DATABASE_URL');
  const url = new URL(connectionString);
  target = { host: url.hostname, port: Number(url.port || 5432) };
  await openProxy(0);
  proxyPort = proxy.address().port;
  url.hostname = '127.0.0.1';
  url.port = String(proxyPort);

  const free = net.createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const port = free.address().port;
  free.close();
  await once(free, 'close');
  base = `http://127.0.0.1:${port}/api/v1`;
  server = spawn(process.execPath, ['dist/main.js'], {
    cwd: resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_URL: url.href, NODE_ENV: 'test', PORT: String(port),
      JWT_ACCESS_SECRET: 'e2e-only-health-ready-secret-000000', JWT_ACCESS_TTL: '15m', BCRYPT_ROUNDS: '4' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk).slice(-8000); });
  }
  await waitReady();
}, { timeout: 60000 });

after(async () => {
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit');
    server.kill('SIGKILL');
    await exited;
  }
  await closeProxy();
});

test('losing PostgreSQL turns ready into 503 while live stays 200, and ready recovers', { timeout: 60000 }, async () => {
  await closeProxy();
  const ready = await get('/health/ready');
  assert.equal(ready.status, 503);
  assert.equal((await ready.json()).success, false);
  assert.equal((await get('/health/live')).status, 200);

  await openProxy(proxyPort);
  await waitReady();
});
