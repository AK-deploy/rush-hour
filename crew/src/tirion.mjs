// Asks Tirion to change code. Tirion runs as a child process and never sees a key.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { cfg as defaultCfg } from './config.mjs';

const execFileAsync = promisify(execFile);
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD/i;
const MAX_MODEL_REQUESTS = '80';
// Tirion stops itself at --timeout; the extra time lets it write its result file first.
const KILL_GRACE_MS = 30_000;

// The one place that runs a program: an argument list, never a shell string.
export async function execFileText(file, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { maxBuffer: 64 * 1024 * 1024, ...options });
    return { stdout, stderr };
  } catch (err) {
    const detail = String(err.stderr ?? '').trim() || err.message;
    throw new Error(`${file} ${args.slice(0, 2).join(' ')} failed: ${detail}`, { cause: err });
  }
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

async function runTirion(exec, config, args, timeoutSec, env) {
  try {
    await exec(config.tirionBin, args, {
      env: { ...safeEnv(env), TIRION_BUILD_PROVIDER_PROFILE: config.tirionProvider },
      timeout: timeoutSec * 1000 + KILL_GRACE_MS,
    });
    return null;
  } catch (err) {
    return err;
  }
}

export async function askTirion({ cwd, prompt, resume, timeoutSec, name }, deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const exec = deps.exec ?? execFileText;
  const now = deps.now ?? Date.now;
  const seconds = timeoutSec ?? config.tirionTimeoutSec;
  const stem = fileStem(name ?? `ask-${now()}`);
  const promptDir = path.join(config.stateDir, 'prompts');
  const promptFile = path.join(promptDir, `${stem}.md`);
  const resultFile = path.join(promptDir, `${stem}.result.json`);

  await fs.mkdir(promptDir, { recursive: true });
  await fs.writeFile(promptFile, prompt);
  // An old result must never be mistaken for the answer to this run.
  await fs.rm(resultFile, { force: true });

  const started = now();
  const args = tirionArgs({ cwd, promptFile, resultFile, timeoutSec: seconds, resume });
  const failure = await runTirion(exec, config, args, seconds, deps.env ?? process.env);
  const elapsed = Math.round((now() - started) / 1000);
  return summarise({ ...(await readResult(resultFile)), failure, seconds: elapsed });
}
