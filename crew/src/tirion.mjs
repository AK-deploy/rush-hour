// Asks Tirion to change code. Tirion runs as a child process and never sees a key.
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cfg as defaultCfg } from './config.mjs';

const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD/i;
const MAX_MODEL_REQUESTS = '80';
// Tirion stops itself at --timeout; the extra time lets it write its result file first.
const KILL_GRACE_MS = 30_000;
// An orphaned Tirion gets this long to stop on SIGTERM before it is killed outright.
const TERM_WAIT_MS = 5000;
const POLL_MS = 100;

function failedRun(file, args, err) {
  const detail = String(err.stderr ?? '').trim() || err.message;
  return new Error(`${file} ${args.slice(0, 2).join(' ')} failed: ${detail}`, { cause: err });
}

// The one place that runs a program: an argument list, never a shell string.
// `onSpawn(pid)` is called as soon as the child exists, so a caller can record it.
export function execFileText(file, args, { onSpawn, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { maxBuffer: 64 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      if (err) reject(failedRun(file, args, err));
      else resolve({ stdout, stderr });
    });
    if (child.pid !== undefined) onSpawn?.(child.pid);
  });
}

export function safeEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !SECRET_NAME.test(name)));
}

function fileStem(name) {
  return String(name).replaceAll(/[^\w.-]/g, '-');
}

export function tirionArgs({ cwd, promptFile, resultFile, timeoutSec, resume }) {
  const args = [
    '--prompt', `@${promptFile}`,
    '--cd', cwd,
    '--format', 'result-json',
    '--result-file', resultFile,
    '--access', 'auto',
    '--prompt-permission-mode', 'allow-and-record',
    '--allow-network=127.0.0.1,localhost',
    '--timeout', String(timeoutSec),
    '--max-model-requests', MAX_MODEL_REQUESTS,
  ];
  if (resume) args.push('--resume', resume);
  return args;
}

async function readResult(resultFile) {
  try {
    return { result: JSON.parse(await fs.readFile(resultFile, 'utf8')) };
  } catch (err) {
    return { readError: err.message };
  }
}

function summarise({ result, readError, failure, seconds }) {
  if (!result) {
    return {
      ok: false,
      sessionId: null,
      finalText: failure?.message ?? readError,
      exitCode: failure?.cause?.code ?? null,
      seconds,
      model: null,
    };
  }
  return {
    ok: result.outcome?.status === 'completed',
    sessionId: result.session_id ?? null,
    finalText: result.final_text ?? '',
    exitCode: result.exit_code ?? failure?.cause?.code ?? null,
    seconds,
    model: result.usage?.pricing_status?.[0]?.model ?? null,
  };
}

// ---- orphans: a Tirion left running by a crew that was killed ---------------------------------

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to someone else.
    return err.code === 'EPERM';
  }
}

async function commandOf(pid) {
  try {
    const { stdout } = await execFileText('ps', ['-p', String(pid), '-o', 'command=']);
    return stdout.trim();
  } catch {
    return '';
  }
}

function systemProcesses(deps) {
  return {
    isAlive: deps.isAlive ?? isAlive,
    kill: deps.kill ?? ((pid, signal) => process.kill(pid, signal)),
    commandOf: deps.commandOf ?? commandOf,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: deps.now ?? Date.now,
  };
}

async function waitUntilGone(pid, procs, waitMs) {
  const deadline = procs.now() + waitMs;
  while (procs.isAlive(pid)) {
    if (procs.now() >= deadline) return false;
    await procs.sleep(POLL_MS);
  }
  return true;
}

async function endProcess(pid, procs) {
  procs.kill(pid, 'SIGTERM');
  if (await waitUntilGone(pid, procs, TERM_WAIT_MS)) return;
  procs.kill(pid, 'SIGKILL');
  await waitUntilGone(pid, procs, TERM_WAIT_MS);
}

// A pid can be reused by an unrelated program after a reboot, so the command line must say tirion.
async function isOrphanTirion(pid, procs) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || !procs.isAlive(pid)) return false;
  return (await procs.commandOf(pid)).includes('tirion');
}

// Returns true when an earlier run left a pid file, whether or not its process was still there.
async function clearOrphan(pidFile, procs) {
  const text = await fs.readFile(pidFile, 'utf8').catch(() => null);
  if (text === null) return false;
  const pid = Number.parseInt(text, 10);
  if (await isOrphanTirion(pid, procs)) await endProcess(pid, procs);
  await fs.rm(pidFile, { force: true });
  return true;
}

async function completedResult(resultFile) {
  const earlier = await readResult(resultFile);
  return earlier.result?.outcome?.status === 'completed' ? earlier : null;
}

// ---- the run ----------------------------------------------------------------------------------

async function runTirion({ exec, config, args, timeoutSec, env, pidFile }) {
  try {
    await exec(config.tirionBin, args, {
      env: { ...safeEnv(env), TIRION_BUILD_PROVIDER_PROFILE: config.tirionProvider },
      timeout: timeoutSec * 1000 + KILL_GRACE_MS,
      onSpawn: (pid) => writeFileSync(pidFile, String(pid)),
    });
    return null;
  } catch (err) {
    return err;
  } finally {
    await fs.rm(pidFile, { force: true });
  }
}

export async function askTirion({ cwd, prompt, resume, timeoutSec, name }, deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const now = deps.now ?? Date.now;
  const seconds = timeoutSec ?? config.tirionTimeoutSec;
  const stem = fileStem(name ?? `ask-${now()}`);
  const promptDir = path.join(config.stateDir, 'prompts');
  const promptFile = path.join(promptDir, `${stem}.md`);
  const resultFile = path.join(promptDir, `${stem}.result.json`);
  const pidFile = path.join(promptDir, `${stem}.pid`);

  await fs.mkdir(promptDir, { recursive: true });
  await fs.writeFile(promptFile, prompt);

  // Only a run that was orphaned can have left a finished answer behind; the crew died, the work did not.
  if (await clearOrphan(pidFile, systemProcesses(deps))) {
    const finished = await completedResult(resultFile);
    if (finished) return summarise({ ...finished, seconds: 0 });
  }
  // An old result must never be mistaken for the answer to this run.
  await fs.rm(resultFile, { force: true });

  const started = now();
  const args = tirionArgs({ cwd, promptFile, resultFile, timeoutSec: seconds, resume });
  const failure = await runTirion({
    exec: deps.exec ?? execFileText,
    config,
    args,
    timeoutSec: seconds,
    env: deps.env ?? process.env,
    pidFile,
  });
  const elapsed = Math.round((now() - started) / 1000);
  return summarise({ ...(await readResult(resultFile)), failure, seconds: elapsed });
}
