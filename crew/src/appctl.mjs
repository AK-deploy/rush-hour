// Builds, starts and stops the copy of the app, and makes or drops its throwaway databases.
// Everything that reaches outside (programs, HTTP, Postgres, the clock) can be swapped through `deps`.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { cfg, pgUrl } from './config.mjs';

const execFileAsync = promisify(execFile);

const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;
const POLL_MS = 200;
const DB_NAME = /^[a-z_]+$/;
const STDERR_KEEP = 2000;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const realConnect = async (url) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
};

/** Opens a Postgres connection; `deps.connect(url)` replaces it in tests. */
export const connectPg = (url, deps = {}) => (deps.connect ?? realConnect)(url);

const portAnswers = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

// A failed program should surface what it said, not just "Command failed".
async function run(file, args, options, deps) {
  const exec = deps.exec ?? execFileAsync;
  try {
    return await exec(file, args, { maxBuffer: 16 * 1024 * 1024, ...options });
  } catch (err) {
    const said = [err.stderr, err.stdout].filter(Boolean).join('\n').trim();
    throw new Error(said || err.message, { cause: err });
  }
}

// Polls until `check` is true or the time is up. Returns whether it became true.
async function waitUntil(check, timeoutMs, deps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const deadline = now() + timeoutMs;
  while (!(await check())) {
    if (now() >= deadline) return false;
    await sleep(POLL_MS);
  }
  return true;
}

export async function buildApp(appDir, deps = {}) {
  const args = [
    'esbuild', 'src/main.ts', '--bundle', '--platform=node', '--target=node20',
    '--outfile=dist/main.js', '--external:@prisma/client', '--log-level=warning',
  ];
  await run('npx', args, { cwd: appDir }, deps);
}

const pidFile = (port, deps) => path.join(deps.stateDir ?? cfg.stateDir, `app-${port}.pid`);

const isAlive = (pid, kill) => {
  try {
    kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A pid can be reused by another program after a reboot, so only end a process that is our app.
async function looksLikeOurApp(pid, deps) {
  try {
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'command='], {}, deps);
    return stdout.includes('dist/main.js');
  } catch {
    return false;
  }
}

async function endStaleApp(port, deps) {
  const kill = deps.kill ?? process.kill;
  const text = await fs.readFile(pidFile(port, deps), 'utf8').catch(() => '');
  const pid = Number.parseInt(text, 10);
  if (!Number.isInteger(pid) || !isAlive(pid, kill)) return;
  if (!(await looksLikeOurApp(pid, deps))) return;
  kill(pid, 'SIGTERM');
  const gone = await waitUntil(() => !isAlive(pid, kill), STOP_TIMEOUT_MS, deps);
  if (!gone) kill(pid, 'SIGKILL');
}

// Keeps the tail of what the child printed, so a failed start can say why.
function watchChild(child) {
  const state = { exited: false, stderr: '' };
  child.once('exit', () => {
    state.exited = true;
  });
  const keep = (chunk) => {
    state.stderr = (state.stderr + chunk).slice(-STDERR_KEEP);
  };
  child.stderr?.on('data', keep);
  child.stdout?.on('data', keep);
  return state;
}

async function stopChild(child, state, port, deps) {
  if (!state.exited) {
    child.kill('SIGTERM');
    const ended = await waitUntil(() => state.exited, STOP_TIMEOUT_MS, deps);
    if (!ended) child.kill('SIGKILL');
    await waitUntil(() => state.exited, STOP_TIMEOUT_MS, deps);
  }
  const answers = deps.portAnswers ?? portAnswers;
  await waitUntil(async () => !(await answers(port)), STOP_TIMEOUT_MS, deps);
  await fs.rm(pidFile(port, deps), { force: true });
}

async function answers200(baseUrl, deps) {
  try {
    const res = await (deps.fetch ?? fetch)(`${baseUrl}/`);
    return res.status === 200;
  } catch {
    return false;
  }
}

// Another program on the port would answer for our child, and the replay would measure the wrong app.
async function refuseBusyPort(port, deps) {
  if (await (deps.portAnswers ?? portAnswers)(port)) {
    throw new Error(`port ${port} is in use by another program`);
  }
}

export async function startApp({ appDir, port, databaseUrl }, deps = {}) {
  await endStaleApp(port, deps);
  await refuseBusyPort(port, deps);
  const env = { ...process.env, PORT: String(port), DATABASE_URL: databaseUrl, JWT_SECRET: cfg.jwtSecret };
  const child = (deps.spawn ?? spawn)('node', ['dist/main.js'], {
    cwd: appDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = watchChild(child);
  const baseUrl = `http://127.0.0.1:${port}`;
  const stop = () => stopChild(child, state, port, deps);
  await fs.mkdir(path.dirname(pidFile(port, deps)), { recursive: true });
  await fs.writeFile(pidFile(port, deps), String(child.pid));
  // An exited child never counts as ready, even if something else answers on the port.
  const ready = await waitUntil(
    async () => state.exited || (await answers200(baseUrl, deps)),
    START_TIMEOUT_MS,
    deps,
  );
  if (!ready || state.exited) {
    const output = state.stderr.trim() || 'no output';
    const what = state.exited ? 'stopped before it answered' : 'did not answer';
    await stop();
    throw new Error(`the app ${what} on port ${port}: ${output}`);
  }
  return { pid: child.pid, port, baseUrl, stop };
}

function checkName(name) {
  if (!DB_NAME.test(name)) throw new Error(`bad database name: ${name}`);
  return name;
}

async function endSessions(client, name) {
  await client.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
    [name],
  );
}

// Runs `work(client)` on the maintenance database and always closes the connection.
async function withAdmin(deps, work) {
  const client = await connectPg(pgUrl('postgres'), deps);
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function cloneDatabase({ from, to }, deps = {}) {
  checkName(from);
  checkName(to);
  await withAdmin(deps, async (client) => {
    await endSessions(client, from);
    await endSessions(client, to);
    await client.query(`DROP DATABASE IF EXISTS "${to}"`);
    await client.query(`CREATE DATABASE "${to}" TEMPLATE "${from}"`);
  });
}

export async function dropDatabase(name, deps = {}) {
  checkName(name);
  await withAdmin(deps, async (client) => {
    await endSessions(client, name);
    await client.query(`DROP DATABASE IF EXISTS "${name}"`);
  });
}

const quoteIdent = (text) => `"${text.replaceAll('"', '""')}"`;

const INVALID_INDEXES = `
  SELECT n.nspname AS schema, c.relname AS name
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT i.indisvalid`;

// A killed CREATE INDEX CONCURRENTLY leaves an invalid index that blocks the next try.
async function dropInvalidIndexes(databaseUrl, deps) {
  const client = await connectPg(databaseUrl, deps);
  try {
    const { rows } = await client.query(INVALID_INDEXES);
    for (const row of rows) {
      await client.query(`DROP INDEX IF EXISTS ${quoteIdent(row.schema)}.${quoteIdent(row.name)}`);
    }
    return rows.map((row) => row.name);
  } finally {
    await client.end();
  }
}

export async function migrate({ appDir, databaseUrl }, deps = {}) {
  const droppedInvalid = await dropInvalidIndexes(databaseUrl, deps);
  const args = ['prisma', 'migrate', 'deploy', '--schema', 'src/prisma/schema.prisma'];
  await run('npx', args, { cwd: appDir, env: { ...process.env, DATABASE_URL: databaseUrl } }, deps);
  return { droppedInvalid };
}
