import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { askTirion, execFileText, safeEnv, tirionArgs } from '../src/tirion.mjs';

const COMPLETED = {
  session_id: 'sess-1',
  outcome: { status: 'completed' },
  exit_code: 0,
  final_text: 'Added an index.',
  usage: { pricing_status: [{ model: 'claude-sonnet-5-5' }] },
};

async function setup(onExec) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crew-tirion-'));
  const cfg = { stateDir: dir, tirionBin: 'tirion', tirionProvider: 'claude_code', tirionTimeoutSec: 900 };
  const calls = [];
  const exec = async (file, args, options) => {
    calls.push({ file, args, options });
    return onExec({ file, args, options });
  };
  let tick = 0;
  const now = () => (tick += 2000);
  const env = { PATH: '/bin', HOME: '/home/x', GH_TOKEN: 'a', OPENAI_API_KEY: 'b', DB_PASSWORD: 'c', MY_SECRET: 'd' };
  return { dir, calls, deps: { cfg, exec, now, env } };
}

const writeResult = async (args, body) => {
  await fs.writeFile(args[args.indexOf('--result-file') + 1], JSON.stringify(body));
  return { stdout: '', stderr: '' };
};

test('askTirion runs tirion with the agreed flags and returns the result', async () => {
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  const out = await askTirion({ cwd: '/work/app', prompt: 'Fix it', name: 'h1-articles' }, deps);

  assert.deepEqual(out, {
    ok: true,
    sessionId: 'sess-1',
    finalText: 'Added an index.',
    exitCode: 0,
    seconds: 2,
    model: 'claude-sonnet-5-5',
  });
  const { file, args, options } = calls[0];
  assert.equal(file, 'tirion');
  const promptFile = path.join(dir, 'prompts', 'h1-articles.md');
  assert.equal(args[args.indexOf('--prompt') + 1], `@${promptFile}`);
  assert.equal(args[args.indexOf('--cd') + 1], '/work/app');
  assert.equal(args[args.indexOf('--timeout') + 1], '900');
  assert.equal(args[args.indexOf('--max-model-requests') + 1], '80');
  assert.ok(args.includes('--allow-network=127.0.0.1,localhost'));
  assert.ok(!args.includes('--resume'));
  assert.equal(options.timeout, 930_000);
  assert.equal(await fs.readFile(promptFile, 'utf8'), 'Fix it');
});

test('askTirion passes --resume and a custom timeout', async () => {
  const { calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  await askTirion({ cwd: '/w', prompt: 'p', resume: 'sess-0', timeoutSec: 60, name: 'try2' }, deps);
  const { args, options } = calls[0];
  assert.equal(args[args.indexOf('--resume') + 1], 'sess-0');
  assert.equal(args[args.indexOf('--timeout') + 1], '60');
  assert.equal(options.timeout, 90_000);
});

test('the child gets no secrets and the provider profile', async () => {
  const { calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.deepEqual(calls[0].options.env, { PATH: '/bin', HOME: '/home/x', TIRION_BUILD_PROVIDER_PROFILE: 'claude_code' });
});

test('a failed outcome gives ok false without throwing', async () => {
  const failed = { ...COMPLETED, outcome: { status: 'failed' }, exit_code: 1, final_text: 'gave up' };
  const { deps } = await setup(({ args }) => writeResult(args, failed));
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.exitCode, 1);
  assert.equal(out.finalText, 'gave up');
});

test('a crash that still wrote a result file is read', async () => {
  const { deps } = await setup(async ({ args }) => {
    await writeResult(args, { ...COMPLETED, outcome: { status: 'failed' } });
    throw new Error('exit 1');
  });
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.sessionId, 'sess-1');
});

test('a crash with no result file returns ok false and the reason', async () => {
  const { deps } = await setup(() => {
    throw new Error('tirion not found', { cause: { code: 127 } });
  });
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.sessionId, null);
  assert.equal(out.exitCode, 127);
  assert.match(out.finalText, /tirion not found/);
});

test('a clean exit with no result file is ok false', async () => {
  const { deps } = await setup(() => ({ stdout: '', stderr: '' }));
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(out.ok, false);
  assert.equal(out.model, null);
  assert.match(out.finalText, /ENOENT/);
});

test('an old result file is not mistaken for a new answer', async () => {
  const { dir, deps } = await setup(() => ({ stdout: '', stderr: '' }));
  await fs.mkdir(path.join(dir, 'prompts'), { recursive: true });
  await fs.writeFile(path.join(dir, 'prompts', 'x.result.json'), JSON.stringify(COMPLETED));
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(out.ok, false);
});

test('an unnamed ask and an odd name still get a safe file name', async () => {
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  await askTirion({ cwd: '/w', prompt: 'p', name: 'rush/h1 page' }, deps);
  await askTirion({ cwd: '/w', prompt: 'p' }, deps);
  assert.equal(calls[0].args[1], `@${path.join(dir, 'prompts', 'rush-h1-page.md')}`);
  assert.match(calls[1].args[1], /ask-\d+\.md$/);
});

test('safeEnv drops names with TOKEN, KEY, SECRET or PASSWORD', () => {
  assert.deepEqual(safeEnv({ A: '1', github_token: 'x', API_KEY: 'y', SECRET_SAUCE: 'z', DB_PASSWORD: 'w' }), { A: '1' });
});

test('tirionArgs builds the argument list', () => {
  const args = tirionArgs({ cwd: '/c', promptFile: '/p.md', resultFile: '/r.json', timeoutSec: 5, resume: 's' });
  assert.deepEqual(args.slice(0, 2), ['--prompt', '@/p.md']);
  assert.deepEqual(args.slice(-2), ['--resume', 's']);
});

test('execFileText returns output and wraps failures with the error text', async () => {
  const ok = await execFileText(process.execPath, ['-e', 'process.stdout.write("hi")']);
  assert.equal(ok.stdout, 'hi');
  await assert.rejects(
    execFileText(process.execPath, ['-e', 'console.error("nope"); process.exit(3)']),
    (err) => /nope/.test(err.message) && err.cause.code === 3,
  );
});

// ---- orphans -------------------------------------------------------------------------------

const promptPath = (dir, file) => path.join(dir, 'prompts', file);

// A fake process table: `survives` lists the signals a pid ignores.
function fakeProcesses(table) {
  let time = 0;
  const signals = [];
  const alive = new Set(Object.keys(table).map(Number));
  return {
    signals,
    alive,
    procs: {
      isAlive: (pid) => alive.has(pid),
      commandOf: async (pid) => table[pid].command,
      kill: (pid, signal) => {
        signals.push(`${signal} ${pid}`);
        if (!table[pid].ignores?.includes(signal)) alive.delete(pid);
      },
      now: () => time,
      sleep: async (ms) => {
        time += ms;
      },
    },
  };
}

async function writePid(dir, pid) {
  await fs.mkdir(path.join(dir, 'prompts'), { recursive: true });
  await fs.writeFile(promptPath(dir, 'x.pid'), String(pid));
}

test('the child pid is on disk while tirion runs and gone afterwards', async () => {
  let seen = null;
  const { dir, deps } = await setup(async ({ args, options }) => {
    options.onSpawn(4321);
    seen = await fs.readFile(promptPath(dir, 'x.pid'), 'utf8');
    return writeResult(args, COMPLETED);
  });
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(seen, '4321');
  await assert.rejects(fs.stat(promptPath(dir, 'x.pid')));
});

test('the pid file is removed when the run fails', async () => {
  const { dir, deps } = await setup(({ options }) => {
    options.onSpawn(4321);
    throw new Error('boom');
  });
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  await assert.rejects(fs.stat(promptPath(dir, 'x.pid')));
});

test('an orphaned tirion is ended with SIGTERM before a new run starts', async () => {
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  const { signals, alive, procs } = fakeProcesses({ 555: { command: 'node /usr/bin/tirion --prompt @x' } });
  await writePid(dir, 555);
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.deepEqual(signals, ['SIGTERM 555']);
  assert.equal(alive.size, 0);
  assert.equal(calls.length, 1);
});

test('an orphan that ignores SIGTERM is killed after five seconds', async () => {
  const { dir, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  const { signals, procs } = fakeProcesses({ 555: { command: 'tirion', ignores: ['SIGTERM'] } });
  await writePid(dir, 555);
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.deepEqual(signals, ['SIGTERM 555', 'SIGKILL 555']);
});

test('a pid that belongs to another program is left alone', async () => {
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  const { signals, procs } = fakeProcesses({ 555: { command: '/usr/bin/vim notes.md' } });
  await writePid(dir, 555);
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.deepEqual(signals, []);
  assert.equal(calls.length, 1);
});

test('a dead pid or a junk pid file is ignored', async () => {
  const { dir, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  const { signals, procs } = fakeProcesses({});
  await writePid(dir, 555);
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  await fs.writeFile(promptPath(dir, 'x.pid'), 'not a number');
  await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.deepEqual(signals, []);
});

test('a completed result from an orphaned run is returned without starting tirion', async () => {
  const { dir, calls, deps } = await setup(() => {
    throw new Error('must not run');
  });
  await writePid(dir, 555);
  await fs.writeFile(promptPath(dir, 'x.result.json'), JSON.stringify(COMPLETED));
  const { procs } = fakeProcesses({});
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.equal(out.ok, true);
  assert.equal(out.sessionId, 'sess-1');
  assert.equal(calls.length, 0);
  assert.ok(await fs.stat(promptPath(dir, 'x.result.json')));
  await assert.rejects(fs.stat(promptPath(dir, 'x.pid')));
});

test('an unfinished result from an orphaned run is deleted and tirion starts again', async () => {
  const failed = { ...COMPLETED, outcome: { status: 'failed' }, session_id: 'old' };
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, COMPLETED));
  await writePid(dir, 555);
  await fs.writeFile(promptPath(dir, 'x.result.json'), JSON.stringify(failed));
  const { procs } = fakeProcesses({});
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, { ...deps, ...procs });
  assert.equal(calls.length, 1);
  assert.equal(out.sessionId, 'sess-1');
});

test('a completed result with no pid file is old news and is replaced', async () => {
  const { dir, calls, deps } = await setup(({ args }) => writeResult(args, { ...COMPLETED, session_id: 'new' }));
  await fs.mkdir(path.join(dir, 'prompts'), { recursive: true });
  await fs.writeFile(promptPath(dir, 'x.result.json'), JSON.stringify(COMPLETED));
  const out = await askTirion({ cwd: '/w', prompt: 'p', name: 'x' }, deps);
  assert.equal(calls.length, 1);
  assert.equal(out.sessionId, 'new');
});

test('execFileText reports the child pid to onSpawn', async () => {
  const pids = [];
  await execFileText(process.execPath, ['-e', ''], { onSpawn: (pid) => pids.push(pid) });
  assert.equal(pids.length, 1);
  assert.ok(Number.isInteger(pids[0]));
});
