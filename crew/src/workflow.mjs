// One page, start to finish, as an Omega workflow. Every step is a tool that takes the page's
// context (plain JSON) and returns it a little fuller; Omega saves a checkpoint after each step, so
// a crew that was killed carries on from the step it was in instead of starting the page again.
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  workflowEdge,
} from '@future-agi/omega-core';
import { pickPage, suggestPage } from './agents.mjs';
import { ROOT, cfg, pgUrl } from './config.mjs';
import { writeJsonAtomic, writeReportData } from './report-data.mjs';

const BEFORE_FILE = 'replay-before.json';
const INSIDE_SRC = /^(app\/)?src\//;

// Whole numbers only: a line written for people never shows 48,545.4 reads.
const num = (n) => Math.round(Number(n ?? 0)).toLocaleString('en-US');
const stateFile = (name) => path.join(cfg.stateDir, name);
export const checkpointPath = () => stateFile('checkpoint.json');
const slug = (text) => String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-');
export const firstLine = (text) => String(text).split('\n').find((line) => line.trim() !== '') ?? 'no message';

// ---- the outside world -------------------------------------------------------------------------

// Loaded on first use, so a test can run before the files of the other parts exist.
let realDeps;
export async function loadDeps() {
  if (!realDeps) {
    const files = ['./replay.mjs', './appctl.mjs', './log.mjs', './tirion.mjs', './github.mjs', './sonar.mjs'];
    const modules = await Promise.all(files.map((file) => import(file)));
    realDeps = Object.assign({ pickPage, suggestPage, writeReportData }, ...modules);
  }
  return realDeps;
}

const note = (deps, ctx, step, text, data) =>
  deps.logStep({ step, hour: ctx.hour, page: ctx.page ?? null, text, data });

// ---- what Tirion is told -----------------------------------------------------------------------

function describeRule(rule) {
  if (typeof rule === 'string') return rule;
  const { minDrop = cfg.minDrop, noise = cfg.noise } = rule ?? {};
  return (
    `It counts as faster when this page's reads or records drop by at least ${Math.round(minDrop * 100)}%, ` +
    `no page or the whole hour gets more than ${Math.round(noise * 100)}% worse, and every answer stays the same.`
  );
}

export function fixBrief({ page, pageRow, example, rule }) {
  const visits = Math.max(pageRow.visits, 1);
  const top = pageRow.topQuery ?? {};
  return [
    `Tonight's replay of a busy hour found that the page "${page}" makes the database do the most work. Make it read less.`,
    '',
    'What was measured:',
    `- Example request: GET ${example ?? 'unknown'}`,
    `- Visits in the hour: ${num(pageRow.visits)}`,
    `- Reads per visit: ${num(pageRow.readsPerVisit)}`,
    `- Records per visit: ${num(Math.round(pageRow.records / visits))}`,
    `- The statement with the most reads (${num(top.calls)} calls, ${num(top.reads)} reads):`,
    `  ${top.text ?? 'not recorded'}`,
    '',
    describeRule(rule),
    '',
    'Rules:',
    '- Change only files under src/ of this app.',
    '- The answers of the API must stay byte-for-byte the same for signed-in and signed-out readers.',
    '- A new index goes in a new folder under src/prisma/migrations/ as plain SQL using CREATE INDEX IF NOT EXISTS, ' +
      'plus the matching @@index line in src/prisma/schema.prisma.',
    '- Add or update a jest test in src/tests for what you change.',
    '- Keep functions small.',
    '- Seven tests in src/tests/services/auth.service.test.ts need a live database and fail in a clean checkout. ' +
      'They are not yours to fix: do not run the whole suite as your closing check.',
    '- Run only the tests for what you changed, for example `npx jest src/tests/services/article.service.test.ts`.',
    '- Never run a command that takes longer than 60 seconds and never start a server.',
    '- Finish by saying in two sentences what you changed and why it reads less.',
  ].join('\n');
}

export const retryBrief = (reason) =>
  `Your last change was checked and it did not work: ${reason}\n` +
  'Fix it in this same folder, keeping every rule from before. Finish by saying in two sentences what you changed and why it reads less.';

const conditionsText = (conditions = []) =>
  conditions.length === 0
    ? 'no condition was listed'
    : conditions.map((c) => `${c.metric} was ${c.actual} (limit ${c.limit})`).join(', ');

export const gateBrief = (conditions) =>
  `SonarQube failed the pull request for your change: ${conditionsText(conditions)}.\n` +
  'Fix exactly that without changing any answer and without making the page read more. Finish by saying in two sentences what you changed.';

// ---- the steps ---------------------------------------------------------------------------------

async function measure({ appDir, port, db, requests }, deps) {
  await deps.buildApp(appDir);
  const app = await deps.startApp({ appDir, port, databaseUrl: pgUrl(db) });
  try {
    return await deps.replayHour({ baseUrl: app.baseUrl, db, requests });
  } finally {
    await app.stop();
  }
}

const readBefore = async () => JSON.parse(await fs.readFile(stateFile(BEFORE_FILE), 'utf8'));

export async function replayStep(ctx, deps) {
  const requests = await deps.loadHour(ctx.seed);
  const before = await measure({ appDir: cfg.appDir, port: cfg.basePort, db: cfg.dbName, requests }, deps);
  await writeJsonAtomic(stateFile(BEFORE_FILE), before);
  const { totals } = before;
  const minutes = before.minutes.map(({ minute, reads }) => ({ minute, reads }));
  const text = `Hour ${ctx.hour}: ${num(totals.requests)} requests, ${num(totals.reads)} reads, ${num(totals.records)} records`;
  await note(deps, ctx, 'replay', text, { seed: ctx.seed, totals, minutes });
  return { ...ctx, tries: [] };
}

// The model suggests; pickPage decides. A model that is down only costs the suggestion.
async function askFinder(pages, settled, deps) {
  try {
    const suggestion = await deps.suggestPage({ pages, settled });
    return { suggestion, note: suggestion.why };
  } catch (error) {
    return { suggestion: null, note: `the model could not help (${firstLine(error.message)}), so the dearest page was taken` };
  }
}

const two = (n) => String(n).padStart(2, '0');

// Local time of the night's start, MMDD-HHmm. A killed and resumed night keeps its startedAt, so it keeps its names.
export function nightStamp(startedAt) {
  const d = new Date(startedAt);
  return `${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
}

// Two nights must never share a branch: openPr would hand the second one the first one's closed pull request.
export function branchName({ hour, startedAt }, page) {
  const night = startedAt === undefined ? 'rush' : `rush/${nightStamp(startedAt)}`;
  return `${night}/h${hour}-${slug(page)}`;
}

export async function findStep(ctx, deps) {
  const before = await readBefore();
  if (deps.pickPage(before.pages, ctx.settled, null) === null) {
    await note(deps, ctx, 'find', `Hour ${ctx.hour}: nothing left worth fixing`, { outcome: 'nothing-left' });
    return { ...ctx, outcome: 'nothing-left' };
  }
  const { suggestion, note: why } = await askFinder(before.pages, ctx.settled, deps);
  const page = deps.pickPage(before.pages, ctx.settled, suggestion);
  const pageRow = before.pages.find((row) => row.page === page);
  const example = before.requests.find((request) => request.page === page)?.path ?? null;
  await note(deps, { ...ctx, page }, 'find', `${page}: ${num(pageRow.readsPerVisit)} reads a visit. ${why}`, { why });
  return { ...ctx, page, pageRow, example, branch: branchName(ctx, page) };
}

function fixKind(ctx) {
  if (ctx.gate?.status === 'failed') return 'gate';
  return ctx.tries.length === 0 ? 'first' : 'retry';
}

function promptFor(ctx, kind) {
  const brief = fixBrief({ page: ctx.page, pageRow: ctx.pageRow, example: ctx.example });
  if (kind === 'first') return brief;
  const feedback = kind === 'gate' ? gateBrief(ctx.gate.conditions) : retryBrief(ctx.reason);
  // Without a session to resume, Tirion has not seen the first brief, so it is sent again.
  return ctx.session ? feedback : `${brief}\n\n${feedback}`;
}

export async function fixStep(ctx, deps) {
  const kind = fixKind(ctx);
  const n = ctx.tries.length + 1;
  const tree = await deps.makeWorktree({ branch: ctx.branch });
  const result = await deps.askTirion({
    cwd: tree.appDir,
    prompt: promptFor(ctx, kind),
    resume: ctx.session,
    name: `${ctx.branch.replaceAll('/', '-')}-try${n}`,
  });
  const attempt = { n, kind, what: result.finalText ?? '' };
  // Tirion's own verdict does not decide: the files it changed and the replay do.
  const text = result.ok ? `try ${n} (${kind}): Tirion finished in ${num(result.seconds)}s` : `try ${n} (${kind}): Tirion stopped early, measuring what it changed`;
  await note(deps, ctx, 'fix', `${ctx.page}: ${text}`, { n, kind, ok: result.ok, session: result.sessionId ?? null });
  return { ...ctx, tree, session: result.sessionId ?? ctx.session, tries: [...ctx.tries, attempt] };
}

const failed = (verdict, reason) => ({ verdict, reason, compare: null });

function filesProblem(files) {
  if (files.length === 0) return 'Tirion changed no files.';
  const outside = files.filter((file) => !INSIDE_SRC.test(file));
  return outside.length === 0 ? null : `Tirion changed files outside src/: ${outside.slice(0, 5).join(', ')}.`;
}

async function candidateVerdict(ctx, deps) {
  const [before, requests] = [await readBefore(), await deps.loadHour(ctx.seed)];
  const { appDir } = ctx.tree;
  await deps.cloneDatabase({ from: cfg.dbName, to: cfg.candidateDb });
  let after;
  try {
    await deps.migrate({ appDir, databaseUrl: pgUrl(cfg.candidateDb) });
    after = await measure({ appDir, port: cfg.candidatePort, db: cfg.candidateDb, requests }, deps);
  } catch (error) {
    return failed('failed', `The change did not build or run: ${firstLine(error.message)}`);
  }
  const compare = deps.compare(before, after, { page: ctx.page });
  return { verdict: compare.verdict, reason: compare.reason, compare };
}

async function judge(ctx, deps) {
  const { dir } = ctx.tree;
  await deps.commitAll({ cwd: dir, message: `Rush Hour: fewer reads for ${ctx.page}` });
  const problem = filesProblem(await deps.changedFiles({ cwd: dir }));
  return problem ? failed('no-change', problem) : candidateVerdict(ctx, deps);
}

function checkText(ctx, result, requests) {
  const { compare } = result;
  if (!compare) return `${ctx.page}: ${result.reason}`;
  const answers = compare.sameAnswers ? `all ${num(requests)} answers the same` : `${compare.changed.length} answers changed`;
  return `${ctx.page}: ${num(compare.page.readsBefore)} reads -> ${num(compare.page.readsAfter)}, ${answers}`;
}

export async function checkStep(ctx, deps) {
  const result = await judge(ctx, deps);
  const requests = (await readBefore()).totals.requests;
  const { verdict, reason, compare } = result;
  await note(deps, ctx, 'check', checkText(ctx, result, requests), { verdict, reason, compare });
  const tries = ctx.tries.map((attempt, i) => (i === ctx.tries.length - 1 ? { ...attempt, verdict, reason } : attempt));
  return { ...ctx, tries, verdict, reason, compare };
}

function prBody(ctx) {
  const { page, totals, sameAnswers } = ctx.compare;
  return [
    `The Rush Hour crew replayed busy hour ${ctx.hour} and found that **${ctx.page}** makes the database do the most work.`,
    '',
    '| | before | after |',
    '|---|---|---|',
    `| Reads for this page | ${num(page.readsBefore)} | ${num(page.readsAfter)} |`,
    `| Records for this page | ${num(page.recordsBefore)} | ${num(page.recordsAfter)} |`,
    `| Reads for the whole hour | ${num(totals.readsBefore)} | ${num(totals.readsAfter)} |`,
    '',
    `Answers compared with the answers before the change: ${sameAnswers ? 'every one is the same' : 'some differ'}.`,
    '',
    ctx.tries.at(-1)?.what ?? '',
  ].join('\n');
}

export async function proposeStep(ctx, deps) {
  const { dir } = ctx.tree;
  await deps.pushBranch({ cwd: dir, branch: ctx.branch });
  const pr = await deps.openPr({ branch: ctx.branch, title: `Rush Hour: fewer reads for ${ctx.page}`, body: prBody(ctx) });
  await note(deps, ctx, 'propose', `${ctx.page}: pull request #${pr.number}`, { pr: pr.number, prUrl: pr.url });
  return { ...ctx, pr: { number: pr.number, url: pr.url } };
}

export async function gateStep(ctx, deps) {
  const result = await deps.waitForGate({ pr: ctx.pr.number });
  const gate = { status: result.status, conditions: result.conditions ?? [] };
  await note(deps, ctx, 'gate', `${ctx.page}: SonarQube says ${gate.status}`, { ...gate, pr: ctx.pr.number });
  return { ...ctx, gate };
}

function failureReason(ctx) {
  if (ctx.verdict === 'faster') return `SonarQube failed the pull request: ${conditionsText(ctx.gate?.conditions)}.`;
  const reason = ctx.reason ?? 'no reason was recorded';
  const retried = ctx.tries.some((attempt) => attempt.kind === 'gate');
  return retried ? `SonarQube failed the first version, and the second try did not hold up: ${reason}` : reason;
}

function chooseOutcome(ctx) {
  if (ctx.verdict !== 'faster') return 'thrown-away';
  if (ctx.gate?.status === 'passed') return 'merged';
  return ctx.gate?.status === 'no-answer' ? 'needs-you' : 'thrown-away';
}

async function throwAway(ctx, deps, reason) {
  if (ctx.pr) await deps.closePr({ number: ctx.pr.number, comment: `Closed by the Rush Hour crew: ${reason}` });
  await deps.removeWorktree({ branch: ctx.branch });
  return { outcome: 'thrown-away', reason };
}

// Look before acting: a crew that died after the merge finds the pull request merged and only
// finishes the rest.
async function mergeIt(ctx, deps) {
  const { number } = ctx.pr;
  const state = await deps.prState({ number });
  if (state === 'CLOSED') return throwAway(ctx, deps, 'The pull request was closed before it could be merged.');
  if (state === 'OPEN') await deps.mergePr({ number });
  await deps.syncMain();
  await deps.migrate({ appDir: cfg.appDir, databaseUrl: pgUrl(cfg.dbName) });
  await deps.removeWorktree({ branch: ctx.branch });
  return { outcome: 'merged', reason: null };
}

async function waitForYou(ctx, deps) {
  await deps.removeWorktree({ branch: ctx.branch });
  return { outcome: 'needs-you', reason: `SonarQube gave no answer in ${cfg.gateWaitMinutes} minutes, so the pull request stays open.` };
}

const DECIDERS = {
  merged: mergeIt,
  'needs-you': waitForYou,
  'thrown-away': (ctx, deps) => throwAway(ctx, deps, failureReason(ctx)),
};

function decisionData(ctx, { outcome, reason }) {
  const compare = ctx.compare?.page;
  return {
    outcome,
    reason,
    what: outcome === 'needs-you' ? reason : (ctx.tries.at(-1)?.what ?? ''),
    // Tirion's own words, kept apart so a page that waits for SonarQube can still say what it changed.
    change: ctx.tries.at(-1)?.what ?? '',
    readsBefore: compare?.readsBefore ?? ctx.pageRow.reads,
    readsAfter: compare?.readsAfter ?? null,
    recordsBefore: compare?.recordsBefore ?? ctx.pageRow.records,
    recordsAfter: compare?.recordsAfter ?? null,
    sameAnswers: ctx.compare?.sameAnswers ?? null,
    pr: ctx.pr?.number ?? null,
    prUrl: ctx.pr?.url ?? null,
    tirionSession: ctx.session ?? null,
  };
}

const DECISION_TEXT = { merged: 'merged', 'needs-you': 'waiting for you', 'thrown-away': 'thrown away' };

export function decisionLine(page, { outcome, reason }) {
  const detail = reason ? `, ${reason}` : '';
  return `${page}: ${DECISION_TEXT[outcome]}${detail}`;
}

// `decision` stays in the context so the night can keep a waiting pull request and look at it again.
export async function decideStep(ctx, deps) {
  const decided = await DECIDERS[chooseOutcome(ctx)](ctx, deps);
  const decision = decisionData(ctx, decided);
  await note(deps, ctx, 'decide', decisionLine(ctx.page, decided), decision);
  return { ...ctx, outcome: decided.outcome, decision };
}

// ---- a pull request that was left waiting ------------------------------------------------------

// The next replay must measure the app with the merged change in it, so the old measurement goes.
async function landed(deps) {
  await deps.syncMain();
  await deps.migrate({ appDir: cfg.appDir, databaseUrl: pgUrl(cfg.dbName) });
  await fs.rm(stateFile(BEFORE_FILE), { force: true });
  return { outcome: 'merged', reason: null };
}

async function byGate(item, gate, deps) {
  if (gate.status === 'passed') {
    await deps.mergePr({ number: item.pr });
    return landed(deps);
  }
  if (gate.status !== 'failed') return null;
  const reason = `SonarQube failed the pull request: ${conditionsText(gate.conditions)}.`;
  await deps.closePr({ number: item.pr, comment: `Closed by the Rush Hour crew: ${reason}` });
  return { outcome: 'thrown-away', reason };
}

// Looks again at one waiting pull request. Returns the decision, or null when it still waits.
// Every call is safe to repeat: a pull request merged by a killed run is found MERGED next time.
export async function recheckPr(item, deps) {
  const state = await deps.prState({ number: item.pr });
  if (state === 'MERGED') return landed(deps);
  if (state === 'CLOSED') return { outcome: 'thrown-away', reason: 'closed by a person' };
  return byGate(item, await deps.gateFor({ pr: item.pr }), deps);
}

// The numbers are those the decide step recorded, so the report shows the page as Fixed or Thrown away.
export function settledData(item, { outcome, reason }) {
  const data = item.data ?? {};
  return { ...data, outcome, reason, what: data.change ?? data.what ?? '', pr: item.pr, prUrl: item.prUrl };
}

// The report is a record, not part of the work: when it cannot be saved this says why and the caller
// carries on. Returns null when it was saved.
export async function saveReport(deps, message) {
  const files = [cfg.logFile, cfg.eventsFile, cfg.dataFile].map((file) => path.relative(ROOT, file));
  try {
    await deps.saveToMain({ files, message });
    return null;
  } catch (error) {
    return firstLine(error.message);
  }
}

export async function reportStep(ctx, deps) {
  await note(deps, ctx, 'report', ctx.page ? `${ctx.page}: report written` : `Hour ${ctx.hour}: report written`, null);
  await deps.writeReportData();
  const problem = await saveReport(deps, `Rush Hour night report: hour ${ctx.hour}`);
  if (problem) await note(deps, ctx, 'report', `could not save the report to main: ${problem}`, null);
  return ctx;
}

// ---- the workflow ------------------------------------------------------------------------------

const STEPS = {
  replay: replayStep,
  find: findStep,
  fix: fixStep,
  check: checkStep,
  propose: proposeStep,
  gate: gateStep,
  decide: decideStep,
  report: reportStep,
};

// A tool step hands the next step the previous tool's whole result, so the context is taken out of it.
export function ctxOf(args) {
  const rest = { ...args };
  delete rest.callId;
  const wrapped = rest.ok === true && rest.content !== null && typeof rest.content === 'object';
  return wrapped ? rest.content : rest;
}

export function buildTools(deps) {
  return Object.entries(STEPS).map(([name, run]) =>
    tool({
      name,
      description: `The "${name}" step of one page's night.`,
      inputSchema: { type: 'object', additionalProperties: true },
      execute: async (args) => JSON.parse(JSON.stringify(await run(ctxOf(args), deps))),
    }),
  );
}

const idFor = (base, k) => (k === 1 ? base : `${base}-${k}`);
const next = (from, to) => workflowEdge(from, to);
const branch = (from, to, at, equals) => workflowEdge(from, to, { kind: 'branch', condition: { path: at, equals } });
const otherwise = (from, to) => workflowEdge(from, to, { kind: 'fallback' });
const VERDICT = 'output.content.verdict';

// A try that is not faster goes back to fix while tries are left; the last one goes to decide.
function tryEdges(tries) {
  return Array.from({ length: tries }, (_, i) => i + 1).flatMap((k) => [
    next(idFor('fix', k), idFor('check', k)),
    branch(idFor('check', k), 'propose', VERDICT, 'faster'),
    otherwise(idFor('check', k), k < tries ? idFor('fix', k + 1) : 'decide'),
  ]);
}

const GATE_EDGES = [
  next('propose', 'gate'),
  branch('gate', 'fix-gate', 'output.content.gate.status', 'failed'),
  otherwise('gate', 'decide'),
  next('fix-gate', 'check-gate'),
  branch('check-gate', 'propose-gate', VERDICT, 'faster'),
  otherwise('check-gate', 'decide'),
  next('propose-gate', 'gate-gate'),
  next('gate-gate', 'decide'),
];

export function buildPageWorkflow({ tries = cfg.triesPerPage } = {}) {
  const steps = (ids) => ids.map(([id, name]) => toolStep(id, name));
  const attempts = Array.from({ length: tries }, (_, i) => i + 1).flatMap((k) => [[idFor('fix', k), 'fix'], [idFor('check', k), 'check']]);
  const gateRetry = [['fix-gate', 'fix'], ['check-gate', 'check'], ['propose-gate', 'propose'], ['gate-gate', 'gate']];
  const ids = [['replay', 'replay'], ['find', 'find'], ...attempts, ['propose', 'propose'], ['gate', 'gate'], ...gateRetry, ['decide', 'decide'], ['report', 'report']];
  return defineWorkflow({
    id: 'rush-hour-page',
    name: 'Rush Hour: one page',
    steps: [inputStep(), ...steps(ids), outputStep('final')],
    edges: [
      next('input', 'replay'),
      next('replay', 'find'),
      branch('find', 'report', 'output.content.outcome', 'nothing-left'),
      otherwise('find', 'fix'),
      ...tryEdges(tries),
      ...GATE_EDGES,
      next('decide', 'report'),
      next('report', 'final'),
    ],
    entryNodeIds: ['input'],
    outputNodeId: 'final',
  }).workflow;
}

export const pageWorkflow = buildPageWorkflow();

// ---- running it, saving it, resuming it --------------------------------------------------------

// The runner awaits this before the next step starts, so a checkpoint is on disk before more work is done.
export function checkpointSaver(file = checkpointPath()) {
  return async (event) => {
    if (event.kind !== 'workflow.checkpointed') return;
    await writeJsonAtomic(file, { workflowRunId: event.workflowRunId, checkpoint: event.checkpoint });
  };
}

export async function readCheckpoint(file = checkpointPath()) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function createRunner(deps, onEvent) {
  const tools = new ToolRegistry();
  for (const definition of buildTools(deps)) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
  // No tool journal: a step that was in flight at a kill is simply run again, and each step is safe to repeat.
  return new AgentWorkflowRunner({ runtime, journal: false, onEvent });
}

function contextOf(run) {
  const step = run.steps.findLast((s) => s.status === 'succeeded' && s.output?.content?.hour !== undefined);
  return step ? step.output.content : null;
}

// Start the page for `input` ({ hour, seed, settled, startedAt }), or carry on from a saved `resume` file's checkpoint.
export async function runPage({ input, resume, deps, onEvent } = {}) {
  const real = deps ?? (await loadDeps());
  const save = checkpointSaver();
  const runner = createRunner(real, async (event) => {
    await save(event);
    await onEvent?.(event);
  });
  const run = resume
    ? await runner.resume(pageWorkflow, { input: resume.checkpoint.state.input }, { checkpoint: resume.checkpoint })
    : await runner.run(pageWorkflow, { input });
  return { status: run.status, error: run.output?.error ?? null, ctx: contextOf(run), run };
}
