// The loop that runs all night: `node crew/src/night.mjs --hours 6`.
// It runs until the time is up or the file <stateDir>/STOP appears. Whatever must survive a kill
// (hour, seed, settled pages, pull requests still waiting, start time) lives in <stateDir>/night.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from './config.mjs';
import { writeJsonAtomic, writeReportData } from './report-data.mjs';
import {
  checkpointPath,
  decisionLine,
  firstLine,
  loadDeps,
  readCheckpoint,
  recheckPr,
  runPage,
  saveReport,
  settledData,
} from './workflow.mjs';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const NAP_MS = 30_000;
const RECHECK_MS = 2 * MINUTE_MS;
// When something breaks before a page is known, trying again at once would only break again.
const ERROR_PAUSE_MS = 5 * MINUTE_MS;
const DEFAULT_HOURS = 6;

const nightFile = () => path.join(cfg.stateDir, 'night.json');
const stopFile = () => path.join(cfg.stateDir, 'STOP');

export function parseArgs(argv) {
  const value = (flag, fallback) => {
    const at = argv.indexOf(flag);
    return at < 0 ? fallback : Number(argv[at + 1]);
  };
  const options = { hours: value('--hours', DEFAULT_HOURS), seed: value('--seed', 1) };
  if (!(options.hours > 0) || !Number.isInteger(options.seed)) {
    throw new Error('usage: node crew/src/night.mjs --hours <hours> [--seed <whole number>]');
  }
  return options;
}

const exists = async (file) => fs.access(file).then(() => true, () => false);

async function readState() {
  try {
    return JSON.parse(await fs.readFile(nightFile(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const saveState = (state) => writeJsonAtomic(nightFile(), state, 2);

async function makeEnv(deps, hours) {
  const logStep = deps.logStep ?? (await import('./log.mjs')).logStep;
  return {
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    stopRequested: deps.stopRequested ?? (() => exists(stopFile())),
    outside: deps.outside ? () => deps.outside : loadDeps,
    runPage: deps.runPage ?? runPage,
    readCheckpoint: deps.readCheckpoint ?? readCheckpoint,
    writeReportData: deps.writeReportData ?? writeReportData,
    saveReport: deps.saveReport ?? (async (message) => saveReport(await loadDeps(), message)),
    log: (step, text, { hour, page = null, data = null } = {}) => logStep({ step, hour, page, text, data }),
  };
}

// The time is up, or a person asked the crew to stop.
async function whyStop(env, state) {
  if (env.now() >= state.deadline) return 'the time is up';
  return (await env.stopRequested()) ? 'the STOP file was found' : null;
}

async function openNight(env, { hours, seed }) {
  const saved = await readState();
  const resumed = Boolean(saved) && !saved.finished;
  const now = env.now();
  const state = resumed ? saved : { startedAt: now, hour: 1, seed, hourStartedAt: now, settled: [], waiting: [] };
  state.waiting ??= [];
  state.deadline = state.startedAt + hours * HOUR_MS;
  await saveState(state);
  await env.log('start', `The night starts (pid ${process.pid}), running for ${hours} hours`, { hour: state.hour, data: { hours, resumed } });
  if (!resumed) await env.log('hour', `Hour ${state.hour} begins (seed ${state.seed})`, { hour: state.hour, data: { seed: state.seed } });
  return state;
}

const failedStep = (checkpoint) => checkpoint.state?.steps?.findLast((step) => step.status === 'failed')?.nodeId;

const stepOf = (checkpoint) => checkpoint.nextNodeIds[0] ?? failedStep(checkpoint) ?? 'the start';

// A page can fail in any way; the loop only needs to know that it did.
async function guarded(env, args) {
  try {
    return await env.runPage(args);
  } catch (error) {
    return { status: 'failed', error: error.message, ctx: null };
  }
}

// A failed checkpoint is kept for a person to look at, but must not be resumed again.
async function setAside() {
  await fs.rename(checkpointPath(), `${checkpointPath()}.failed`).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function afterFailure(env, state, result) {
  const page = result.ctx?.page ?? null;
  await env.log('error', `${page ?? 'The page'} failed: ${result.error ?? result.status}`, { hour: state.hour, page });
  await setAside();
  if (page === null) await napUntil(env, state, env.now() + ERROR_PAUSE_MS);
}

// Sleeping in short naps, so a STOP file or the end of the night is noticed within seconds. Every
// two minutes of it the waiting pull requests are looked at again.
async function napUntil(env, state, wakeAt) {
  let checkAt = env.now() + RECHECK_MS;
  while (env.now() < wakeAt && !(await whyStop(env, state))) {
    await env.sleep(Math.min(NAP_MS, wakeAt - env.now()));
    if (env.now() < checkAt) continue;
    checkAt = env.now() + RECHECK_MS;
    await recheckWaiting(env, state);
  }
}

// A pull request SonarQube has not answered yet keeps its page settled in every hour until it is resolved.
const settledPages = (state) => [...new Set([...state.settled, ...state.waiting.map((item) => item.page)])];

function addWaiting(state, ctx) {
  if (ctx?.outcome !== 'needs-you' || !ctx.pr) return;
  if (state.waiting.some((item) => item.pr === ctx.pr.number)) return;
  state.waiting.push({ page: ctx.page, pr: ctx.pr.number, prUrl: ctx.pr.url, branch: ctx.branch, data: ctx.decision ?? null });
}

// Returns true when the pull request is resolved. A failure (a merge conflict, the network) keeps it waiting.
async function recheckOne(env, state, item) {
  const where = { hour: state.hour, page: item.page };
  try {
    const result = await recheckPr(item, await env.outside());
    if (result === null) return false;
    await env.log('decide', decisionLine(item.page, result), { ...where, data: settledData(item, result) });
    return true;
  } catch (error) {
    await env.log('error', `${item.page}: pull request #${item.pr} could not be rechecked: ${firstLine(error.message)}`, where);
    return false;
  }
}

async function recheckWaiting(env, state) {
  for (const item of [...state.waiting]) {
    if (!(await recheckOne(env, state, item))) continue;
    state.waiting = state.waiting.filter((other) => other !== item);
    await saveState(state);
  }
}

async function restBetweenHours(env, state) {
  await env.log('rest', `Hour ${state.hour} has nothing left to fix; resting until the next hour`, { hour: state.hour });
  const wakeAt = state.hourStartedAt + cfg.minutesBetweenHours * MINUTE_MS;
  await napUntil(env, state, wakeAt);
  if (await whyStop(env, state)) return;
  Object.assign(state, { hour: state.hour + 1, seed: state.seed + 1, hourStartedAt: env.now(), settled: [] });
  await saveState(state);
  await env.log('hour', `Hour ${state.hour} begins (seed ${state.seed})`, { hour: state.hour, data: { seed: state.seed } });
  await recheckWaiting(env, state);
}

// One page is done, one way or another: settle it for this hour and decide what comes next.
async function afterPage(env, state, result) {
  const page = result.ctx?.page;
  if (page && !state.settled.includes(page)) state.settled.push(page);
  addWaiting(state, result.ctx);
  await saveState(state);
  await recheckWaiting(env, state);
  if (result.status !== 'succeeded' || !result.ctx) return afterFailure(env, state, result);
  if (result.ctx?.outcome === 'nothing-left') return restBetweenHours(env, state);
  return undefined;
}

// A checkpoint that is unreadable is set aside like a failed one: the night must not die on it.
async function savedCheckpoint(env, state) {
  try {
    const saved = await env.readCheckpoint();
    if (!saved || saved.checkpoint?.phase === 'finished') return null;
    if (!saved.checkpoint?.state?.input) throw new Error('it holds no input');
    return saved;
  } catch (error) {
    await env.log('error', `The saved checkpoint cannot be used (${error.message}), so it is set aside`, { hour: state.hour });
    await setAside();
    return null;
  }
}

// Returns true when a page was carried on from its checkpoint.
async function resumePending(env, state) {
  const saved = await savedCheckpoint(env, state);
  if (!saved || (await whyStop(env, state))) return false;
  const { hour } = saved.checkpoint.state.input;
  await env.log('resume', `Hour ${hour}: carrying on from step ${stepOf(saved.checkpoint)}`, { hour, data: { step: stepOf(saved.checkpoint) } });
  await afterPage(env, state, await guarded(env, { resume: saved }));
  return true;
}

async function finishNight(env, state, reason) {
  await env.log('finish', `The night is over: ${reason}`, { hour: state.hour });
  await saveState({ ...state, finished: true });
  await fs.rm(stopFile(), { force: true });
  await env.writeReportData();
  const problem = await env.saveReport('Rush Hour night report: the night is over');
  if (problem) await env.log('report', `could not save the report to main: ${problem}`, { hour: state.hour });
}

export async function runNight({ hours = DEFAULT_HOURS, seed = 1 } = {}, deps = {}) {
  const env = await makeEnv(deps, hours);
  const state = await openNight(env, { hours, seed });
  if (!(await resumePending(env, state))) await recheckWaiting(env, state);
  let why = await whyStop(env, state);
  while (why === null) {
    const input = { hour: state.hour, seed: state.seed, settled: settledPages(state), startedAt: state.startedAt };
    await afterPage(env, state, await guarded(env, { input }));
    why = await whyStop(env, state);
  }
  await finishNight(env, state, why);
  return state;
}

export async function main(argv = process.argv.slice(2)) {
  await runNight(parseArgs(argv));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
