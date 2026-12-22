// Two real app instances (auth + core) on the host, behind a real nginx running
// in a Docker container. No mocks. Needs Docker with a running daemon; if it is
// not available, every test below is skipped with a clear reason instead of
// failing the run. A skipped run proves nothing: do not use it as evidence.
//
// This does NOT reproduce the 1.5 vCPU limit that `auth-api` gets in
// docker-compose.yml (that is a container setting, verified with
// `docker inspect ... NanoCpus`, see ADR 0002). What this test does
// verify, with real processes: Nginx routes /auth/login to one instance and
// everything else to the other, the two instances accept each other's JWT
// (shared secret), the login rate limit returns 429 with Retry-After,
// and other routes are untouched by that limiter.
//
// The nginx container reaches the host apps through host.docker.internal.
// If the apps listen only on 127.0.0.1 they are not reachable from the
// container; the default Nest listen() binds all interfaces, so this works
// unless main.js binds a specific host.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomUUID } = require('node:crypto');
const { resolve, join } = require('node:path');
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { Client } = require('pg');
require('dotenv').config({ quiet: true });

const root = resolve(__dirname, '../..');
const runId = `login-iso-e2e-${randomUUID()}`;
const sharedSecret = `e2e-shared-${randomUUID()}`;
const password = 'E2ePassword123!';
const NGINX_IMAGE = 'nginx:1.27-alpine'; // same image as docker-compose.yml
const containerName = `login-iso-e2e-nginx-${randomUUID().slice(0, 8)}`;

let hasDocker = true;
try {
  execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 20000 });
} catch {
  hasDocker = false;
}
const skip = !hasDocker && 'docker not available (daemon not running or not on PATH)';

let db, dbConnected = false;
let authProc, coreProc;
let containerCreated = false;
let nginxBase;
let confDir;

async function getFreePort() {
  const socket = createServer();
  await new Promise((ok, fail) => { socket.once('error', fail); socket.listen(0, '127.0.0.1', ok); });
  const port = socket.address().port;
  await new Promise(ok => socket.close(ok));
  return port;
}

let lastProbe = '';
async function waitReady(base, { timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  lastProbe = 'no attempt made';
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/accounts`, { signal: AbortSignal.timeout(1000) });
      lastProbe = `GET ${base}/accounts -> HTTP ${r.status}`;
      if (r.status === 401) return true;
    } catch (error) {
      lastProbe = `GET ${base}/accounts -> ${error.name}: ${error.cause?.code || error.message}`;
    }
    await new Promise(ok => setTimeout(ok, 150));
  }
  return false;
}

function spawnApp(port, connectionString, extraEnv = {}) {
  return spawn(process.execPath, ['dist/main.js'], {
    cwd: root,
    env: {
      ...process.env, DATABASE_URL: connectionString, NODE_ENV: 'test', PORT: String(port),
      JWT_ACCESS_SECRET: sharedSecret, JWT_ACCESS_TTL: '15m', BCRYPT_ROUNDS: '4', ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stop(proc) {
  if (!proc || proc.exitCode !== null) return;
  const exited = once(proc, 'exit');
  proc.kill('SIGTERM');
  const timer = setTimeout(() => proc.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timer); }
}

before(async () => {
  if (!hasDocker) return; // nothing to set up; every test below is skipped

  const connectionString = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString || !decodeURIComponent(new URL(connectionString).pathname.slice(1)).endsWith('_test')) {
    throw new Error('Set E2E_DATABASE_URL to a dedicated PostgreSQL database ending in _test');
  }
  db = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await db.connect();
  dbConnected = true;
  try {
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      cwd: root, env: { ...process.env, DATABASE_URL: connectionString }, timeout: 60000, stdio: 'pipe',
    });
  } catch (error) {
    throw new Error(`E2E migration failed: ${error.stderr?.toString() || error.message}`);
  }

  const authPort = await getFreePort();
  const corePort = await getFreePort();
  const nginxPort = await getFreePort();
  nginxBase = `http://127.0.0.1:${nginxPort}/api/v1`;

  authProc = spawnApp(authPort, connectionString, { UV_THREADPOOL_SIZE: '2' });
  coreProc = spawnApp(corePort, connectionString);
  let authLogs = '', coreLogs = '';
  authProc.stdout.on('data', c => { authLogs = (authLogs + c).slice(-8000); });
  authProc.stderr.on('data', c => { authLogs = (authLogs + c).slice(-8000); });
  coreProc.stdout.on('data', c => { coreLogs = (coreLogs + c).slice(-8000); });
  coreProc.stderr.on('data', c => { coreLogs = (coreLogs + c).slice(-8000); });

  const authReady = await waitReady(`http://127.0.0.1:${authPort}/api/v1`);
  const coreReady = await waitReady(`http://127.0.0.1:${corePort}/api/v1`);
  assert.ok(authReady, `auth-api did not become ready (port ${authPort}, exitCode ${authProc.exitCode}). Last probe: ${lastProbe}\n${authLogs}`);
  assert.ok(coreReady, `core-api did not become ready (port ${corePort}, exitCode ${coreProc.exitCode}). Last probe: ${lastProbe}\n${coreLogs}`);

  // The real nginx/nginx.conf; only the two upstream addresses differ (the
  // container reaches the host apps via host.docker.internal).
  confDir = mkdtempSync(join(tmpdir(), 'login-iso-nginx-'));
  const confPath = join(confDir, 'nginx.conf');
  let conf = readFileSync(join(root, 'nginx/nginx.conf'), 'utf8');
  for (const [name, port] of [['auth-api', authPort], ['core-api', corePort]]) {
    assert.equal(conf.split(`${name}:3000`).length, 2, `nginx.conf must name ${name}:3000 exactly once`);
    conf = conf.replace(`${name}:3000`, `host.docker.internal:${port}`);
  }
  writeFileSync(confPath, conf);

  // create + cp + start (instead of a bind mount) so it works regardless of
  // which drives Docker Desktop shares with the VM. `create` pulls the image
  // if it is not present yet.
  const docker = (args, timeout = 120000) => execFileSync('docker', args, { stdio: 'pipe', timeout });
  try {
    docker([
      'create', '--name', containerName,
      '--add-host=host.docker.internal:host-gateway',
      '-p', `127.0.0.1:${nginxPort}:80`,
      NGINX_IMAGE,
    ]);
    containerCreated = true;
    docker(['cp', confPath, `${containerName}:/etc/nginx/nginx.conf`]);
    docker(['start', containerName]);
  } catch (error) {
    throw new Error(`Could not start the nginx container: ${error.stderr?.toString() || error.message}`);
  }
  const nginxReady = await waitReady(nginxBase);
  let nginxLogs = '';
  if (!nginxReady) {
    try { nginxLogs = execFileSync('docker', ['logs', containerName], { stdio: 'pipe' }).toString(); } catch { /* ignore */ }
  }
  assert.ok(nginxReady, `nginx container did not become ready:\n${nginxLogs}`);
}, { timeout: 240000 });

after(async () => {
  if (containerCreated) {
    try { execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore', timeout: 30000 }); } catch { /* best effort */ }
  }
  await stop(authProc);
  await stop(coreProc);
  if (confDir) rmSync(confDir, { recursive: true, force: true });
  if (dbConnected) {
    try {
      await db.query('BEGIN');
      const ids = (await db.query('SELECT user_id FROM users WHERE email LIKE $1', [`${runId}-%`])).rows.map(r => r.user_id);
      const accounts = (await db.query('SELECT id FROM bank_accounts WHERE user_id = ANY($1::text[])', [ids])).rows.map(r => r.id);
      await db.query('DELETE FROM financial_transactions WHERE account_id = ANY($1::text[])', [accounts]);
      await db.query('DELETE FROM transfers WHERE initiated_by_user_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM bank_accounts WHERE user_id = ANY($1::text[])', [ids]);
      await db.query('DELETE FROM users WHERE user_id = ANY($1::text[])', [ids]);
      await db.query('COMMIT');
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { await db.end(); }
  } else if (db) await db.end();
});

test(
  'login via nginx reaches the auth instance, and its token works on the core instance',
  { skip },
  async () => {
    const email = `${runId}-alice@example.test`;
    const regBody = { email, fullName: 'E2E Alice', password, confirmPassword: password };
    const register = await fetch(`${nginxBase}/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(regBody),
    });
    assert.equal(register.status, 201);

    const login = await fetch(`${nginxBase}/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const { data } = await login.json();
    assert.ok(data.accessToken);

    // Any path other than /auth/login must be served by the core instance:
    // a token minted by the auth instance has to work there too (ADR 0002).
    const accounts = await fetch(`${nginxBase}/accounts`, {
      headers: { Authorization: `Bearer ${data.accessToken}` },
    });
    assert.equal(accounts.status, 200);
  },
);

// Nest also serves the last two spellings, so nginx must limit them as well.
for (const path of ['/auth/login', '/auth/login/', '/auth/LOGIN']) {
  test(
    `requests beyond the login rate limit get 429 on ${path}; other routes are unaffected`,
    { skip },
    async () => {
      const attempts = Array.from({ length: 20 }, () => fetch(`${nginxBase}${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong' }),
      }));
      const responses = await Promise.all(attempts);
      const statuses = responses.map(r => r.status);
      const throttled = responses.find(r => r.status === 429);
      assert.ok(throttled, `expected at least one 429, got: ${statuses.join(',')}`);
      assert.equal(throttled.headers.get('retry-after'), '1');
      const body = await throttled.json();
      assert.equal(body.success, false);
      assert.equal(body.error.code, 'TOO_MANY_REQUESTS');
      assert.ok(body.meta?.requestId);
      assert.equal(body.meta.requestId, throttled.headers.get('x-request-id'));

      // A route served by core-api must not be throttled by the login limiter.
      const health = await fetch(`${nginxBase}/health/live`);
      assert.equal(health.status, 200);
    },
  );
}
