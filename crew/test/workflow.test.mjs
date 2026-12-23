import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cfg } from '../src/config.mjs';
import { pickPage } from '../src/agents.mjs';
import {
  branchName,
  buildPageWorkflow,
  buildTools,
  checkpointPath,
  ctxOf,
  fixBrief,
  gateBrief,
  decisionLine,
  loadDeps,
  nightStamp,
  pageWorkflow,
  recheckPr,
  settledData,
  readCheckpoint,
  retryBrief,
  runPage,
} from '../src/workflow.mjs';

// Local time on purpose: the branch name shows the night's start as the person saw it.
const NIGHT_START = new Date(2026, 11, 23, 21, 4).getTime();
const INPUT = { hour: 1, seed: 1, settled: [], startedAt: NIGHT_START };

const pageRow = (page, readsPerVisit) => ({
  page,
  visits: 2,
  reads: readsPerVisit * 2,
  records: 20,
  ms: 6,
  readsPerVisit,
  topQuery: { text: 'SELECT * FROM articles', reads: readsPerVisit, calls: 2 },
});

const replayOf = (pages) => ({
  requests: pages.map((row, n) => ({ n, minute: n, page: row.page, path: `/api/${slug(row.page)}`, as: null })),
  pages,
  minutes: Array.from({ length: 60 }, (_, minute) => ({ minute, reads: minute === 0 ? 100 : 0, records: 1 })),
  totals: { requests: pages.length, reads: 100, records: 25, ms: 7 },
});

const slug = (text) => text.toLowerCase().replaceAll(' ', '-');
const BUSY = replayOf([pageRow('Article list', 40000), pageRow('Tags', 5)]);
const QUIET = replayOf([pageRow('Tags', 5)]);

const compareOf = (verdict, reason = `${verdict} reason`) => ({
  verdict,
  reason,
  sameAnswers: verdict !== 'answers-changed',
  changed: verdict === 'answers-changed' ? [3] : [],
  page: { readsBefore: 80000, readsAfter: 2000, recordsBefore: 20, recordsAfter: 20 },
  totals: { readsBefore: 90000, readsAfter: 12000, recordsBefore: 25, recordsAfter: 25 },
});

// Every outside function is a fake that writes its name into `calls`.
function fakes({ before = BUSY, compares = [compareOf('faster')], gates = [{ status: 'passed', conditions: [] }], ...over } = {}) {
  const calls = [];
  const events = [];
  const asked = [];
  const record = (name, result) => async (arg) => {
    calls.push(name);
    return typeof result === 'function' ? result(arg) : result;
  };
  const remaining = { compares: [...compares], gates: [...gates] };
  const deps = {
    pickPage,
    logStep: async (event) => { events.push(event); return event; },
    loadHour: record('loadHour', BUSY.requests),
    buildApp: record('buildApp', null),
    startApp: record('startApp', ({ port }) => ({ baseUrl: `http://127.0.0.1:${port}`, stop: async () => { calls.push('stop'); } })),
    replayHour: record('replayHour', ({ db }) => (db === cfg.dbName ? before : { ...BUSY, totals: { ...BUSY.totals, reads: 10 } })),
    compare: () => { calls.push('compare'); return remaining.compares.length > 1 ? remaining.compares.shift() : remaining.compares[0]; },
    suggestPage: record('suggestPage', { page: 'Article list', why: 'It reads the most.' }),
    makeWorktree: record('makeWorktree', { dir: '/wt', appDir: '/wt/app' }),
    askTirion: async (arg) => { calls.push('askTirion'); asked.push(arg); return { ok: true, sessionId: 'sess-1', finalText: 'Added an index.', seconds: 5 }; },
    commitAll: record('commitAll', { committed: true, sha: 'abc' }),
    changedFiles: record('changedFiles', ['app/src/prisma/schema.prisma']),
    cloneDatabase: record('cloneDatabase', null),
    migrate: record('migrate', { droppedInvalid: [] }),
    pushBranch: record('pushBranch', null),
    openPr: record('openPr', { number: 7, url: 'https://example.test/pull/7' }),
    waitForGate: async () => { calls.push('waitForGate'); return remaining.gates.length > 1 ? remaining.gates.shift() : remaining.gates[0]; },
    prState: record('prState', 'OPEN'),
    mergePr: record('mergePr', { merged: true }),
    closePr: record('closePr', null),
    syncMain: record('syncMain', null),
    removeWorktree: record('removeWorktree', null),
    writeReportData: record('writeReportData', {}),
    saveToMain: record('saveToMain', { saved: true }),
    ...over,
  };
  return { deps, calls, events, asked };
}

async function freshState() {
  cfg.stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-state-'));
}

async function run(deps, extra = {}) {
  return runPage({ input: INPUT, deps, ...extra });
}

const count = (calls, name) => calls.filter((c) => c === name).length;

test('a page goes from replay to merge, and the checkpoint on disk says it finished', async () => {
  await freshState();
  const { deps, calls, events } = fakes();
  const result = await run(deps);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.ctx.outcome, 'merged');
  assert.deepEqual(events.map((e) => e.step), ['replay', 'find', 'fix', 'check', 'propose', 'gate', 'decide', 'report']);
  for (const name of ['mergePr', 'syncMain', 'saveToMain', 'writeReportData']) assert.equal(count(calls, name), 1, name);
  assert.equal(count(calls, 'closePr'), 0);
  assert.equal((await readCheckpoint()).checkpoint.phase, 'finished');
  assert.equal(checkpointPath(), path.join(cfg.stateDir, 'checkpoint.json'));
  const before = JSON.parse(await fs.readFile(path.join(cfg.stateDir, 'replay-before.json'), 'utf8'));
  assert.equal(before.pages[0].page, 'Article list');
});

test('the replay, the find and the decision are written down with the numbers the report needs', async () => {
  await freshState();
  const { deps, events } = fakes();
  await run(deps);
  const replay = events.find((e) => e.step === 'replay');
  assert.equal(replay.data.minutes.length, 60);
  assert.deepEqual(replay.data.minutes[0], { minute: 0, reads: 100 });
  assert.equal(replay.data.totals.reads, 100);
  const decide = events.find((e) => e.step === 'decide');
  assert.equal(decide.page, 'Article list');
  assert.equal(decide.hour, 1);
  assert.deepEqual(
    { ...decide.data },
    {
      outcome: 'merged',
      reason: null,
      what: 'Added an index.',
      change: 'Added an index.',
      readsBefore: 80000,
      readsAfter: 2000,
      recordsBefore: 20,
      recordsAfter: 20,
      sameAnswers: true,
      pr: 7,
      prUrl: 'https://example.test/pull/7',
      tirionSession: 'sess-1',
    },
  );
});

test('the candidate is built from the worktree on its own port and database', async () => {
  await freshState();
  const seen = [];
  const { deps, asked } = fakes({
    startApp: async ({ appDir, port, databaseUrl }) => {
      seen.push({ appDir, port, databaseUrl });
      return { baseUrl: 'http://x', stop: async () => {} };
    },
    migrate: async (arg) => { seen.push({ migrate: arg }); return { droppedInvalid: [] }; },
  });
  await run(deps);
  assert.equal(asked[0].cwd, '/wt/app');
  assert.equal(asked[0].resume, undefined);
  assert.equal(asked[0].name, 'rush-1223-2104-h1-article-list-try1');
  assert.deepEqual(seen.map((s) => s.port ?? 'migrate'), [cfg.basePort, 'migrate', cfg.candidatePort, 'migrate']);
  assert.match(seen[2].databaseUrl, new RegExp(`/${cfg.candidateDb}$`));
  assert.equal(seen[1].migrate.appDir, '/wt/app');
  assert.equal(seen[3].migrate.appDir, cfg.appDir);
});

test('nothing worth fixing ends the page with nothing-left, and still writes the report', async () => {
  await freshState();
  const { deps, calls, events } = fakes({ before: QUIET });
  const result = await run(deps);
  assert.equal(result.status, 'succeeded');
  assert.equal(result.ctx.outcome, 'nothing-left');
  assert.deepEqual(events.map((e) => e.step), ['replay', 'find', 'report']);
  assert.equal(count(calls, 'askTirion'), 0);
  assert.equal(count(calls, 'suggestPage'), 0);
  assert.equal(count(calls, 'saveToMain'), 1);
});

test('settled pages are not picked again', async () => {
  await freshState();
  const { deps } = fakes();
  const result = await runPage({ input: { ...INPUT, settled: ['Article list'] }, deps });
  assert.equal(result.ctx.outcome, 'nothing-left');
});

test('a model that is down does not stop the find: the plain choice carries on and is logged', async () => {
  await freshState();
  const { deps, events } = fakes({ suggestPage: async () => { throw new Error('connect ECONNREFUSED\nmore'); } });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'merged');
  const find = events.find((e) => e.step === 'find');
  assert.match(find.text, /the model could not help \(connect ECONNREFUSED\)/);
  assert.match(find.text, /Article list: 40,000 reads a visit/);
});

test('a suggestion that is not in the table is ignored', async () => {
  await freshState();
  const { deps } = fakes({ suggestPage: async () => ({ page: 'Nowhere', why: 'x' }) });
  assert.equal((await run(deps)).ctx.page, 'Article list');
});

test('a try that is not faster goes back to Tirion in the same session with the reason', async () => {
  await freshState();
  const { deps, asked, calls } = fakes({ compares: [compareOf('not-faster', 'reads only fell 10%'), compareOf('faster')] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'merged');
  assert.equal(asked.length, 2);
  assert.equal(asked[1].resume, 'sess-1');
  assert.match(asked[1].prompt, /reads only fell 10%/);
  assert.equal(asked[1].name, 'rush-1223-2104-h1-article-list-try2');
  assert.equal(count(calls, 'cloneDatabase'), 2);
  assert.equal(count(calls, 'openPr'), 1);
});

test('after the last try that is not faster the page is thrown away without a pull request', async () => {
  await freshState();
  const { deps, calls, events } = fakes({ compares: [compareOf('answers-changed', 'answers differ on request 3')] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  assert.equal(count(calls, 'askTirion'), cfg.triesPerPage);
  for (const name of ['pushBranch', 'openPr', 'waitForGate', 'closePr', 'mergePr']) assert.equal(count(calls, name), 0, name);
  assert.equal(count(calls, 'removeWorktree'), 1);
  const decide = events.find((e) => e.step === 'decide');
  assert.equal(decide.data.outcome, 'thrown-away');
  assert.equal(decide.data.reason, 'answers differ on request 3');
  assert.equal(decide.data.pr, null);
});

test('no changed files counts as a failed try, and so do files outside src', async () => {
  await freshState();
  const answers = [[], ['README.md', 'app/src/a.ts']];
  const { deps, asked, events } = fakes({ changedFiles: async () => answers.shift() });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  const checks = events.filter((e) => e.step === 'check').map((e) => e.data.reason);
  assert.equal(checks[0], 'Tirion changed no files.');
  assert.equal(asked.length, 2);
  assert.match(asked[1].prompt, /Tirion changed no files/);
  assert.equal(answers.length, 0);
  assert.match(events.filter((e) => e.step === 'check')[1].data.reason, /outside src\/: README\.md/);
});

test('files outside src are named in the reason', async () => {
  await freshState();
  const { deps, events } = fakes({ changedFiles: async () => ['README.md'] });
  await run(deps);
  assert.match(events.find((e) => e.step === 'check').data.reason, /outside src\/: README\.md/);
});

const stoppedEarly = async () => ({ ok: false, sessionId: 'sess-1', finalText: 'Added an index.', seconds: 1 });

test('a Tirion run that stopped early is still measured when it changed files under src', async () => {
  await freshState();
  const { deps, calls, events } = fakes({ askTirion: stoppedEarly });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'merged');
  assert.equal(count(calls, 'cloneDatabase'), 1);
  assert.equal(count(calls, 'commitAll'), 1);
  assert.equal(events.find((e) => e.step === 'fix').text, 'Article list: try 1 (first): Tirion stopped early, measuring what it changed');
});

test('a Tirion run that stopped early and changed nothing is a failed try', async () => {
  await freshState();
  const { deps, calls, events } = fakes({ askTirion: stoppedEarly, changedFiles: async () => [] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  assert.equal(count(calls, 'cloneDatabase'), 0);
  assert.equal(events.find((e) => e.step === 'check').data.reason, 'Tirion changed no files.');
});

test('reads a visit are rounded to a whole number in the lines written for people', async () => {
  await freshState();
  const rows = [{ ...pageRow('Article list', 48545.4), reads: 97090.8 }];
  const { deps, events } = fakes({ before: replayOf(rows) });
  await run(deps);
  assert.match(events.find((e) => e.step === 'find').text, /^Article list: 48,545 reads a visit\./);
});

test('a change that does not build is a failed try with the first line of the error', async () => {
  await freshState();
  const { deps, events } = fakes({ buildApp: async (dir) => { if (dir !== cfg.appDir) throw new Error('esbuild: Unexpected "}"\nstack'); } });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  assert.equal(events.find((e) => e.step === 'check').data.reason, 'The change did not build or run: esbuild: Unexpected "}"');
});

test('the candidate app is stopped even when the replay fails', async () => {
  await freshState();
  const { deps, calls } = fakes({ replayHour: async ({ db }) => { if (db !== cfg.dbName) throw new Error('boom'); return BUSY; } });
  await run(deps);
  assert.equal(count(calls, 'stop'), 1 + cfg.triesPerPage);
});

test('SonarQube has the last word: a failed gate sends one more try with the conditions, then merges when it passes', async () => {
  await freshState();
  const failing = { status: 'failed', conditions: [{ metric: 'new_duplicated_lines_density', actual: '4.2', limit: '3' }] };
  const { deps, asked, calls } = fakes({ gates: [failing, { status: 'passed', conditions: [] }] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'merged');
  assert.equal(asked.length, 2);
  assert.equal(asked[1].resume, 'sess-1');
  assert.match(asked[1].prompt, /new_duplicated_lines_density was 4\.2 \(limit 3\)/);
  assert.equal(count(calls, 'pushBranch'), 2);
  assert.equal(count(calls, 'openPr'), 2);
  assert.equal(count(calls, 'waitForGate'), 2);
  assert.equal(count(calls, 'mergePr'), 1);
});

test('a gate that fails twice closes the pull request with SonarQube as the reason', async () => {
  await freshState();
  const failing = { status: 'failed', conditions: [{ metric: 'new_coverage', actual: '50', limit: '80' }] };
  const { deps, calls, events } = fakes({ gates: [failing] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  assert.equal(count(calls, 'mergePr'), 0);
  assert.equal(count(calls, 'closePr'), 1);
  const decide = events.find((e) => e.step === 'decide');
  assert.match(decide.data.reason, /SonarQube failed the pull request: new_coverage was 50 \(limit 80\)/);
  assert.equal(decide.data.pr, 7);
});

test('a gate try that is no longer faster closes the pull request', async () => {
  await freshState();
  const failing = { status: 'failed', conditions: [] };
  const { deps, calls, events } = fakes({ gates: [failing], compares: [compareOf('faster'), compareOf('not-faster', 'reads are back up')] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'thrown-away');
  assert.equal(count(calls, 'closePr'), 1);
  assert.match(events.find((e) => e.step === 'decide').data.reason, /SonarQube failed the first version.*reads are back up/);
});

test('a gate with no answer leaves the pull request open and says it needs you', async () => {
  await freshState();
  const { deps, calls, events } = fakes({ gates: [{ status: 'no-answer', conditions: [] }] });
  const result = await run(deps);
  assert.equal(result.ctx.outcome, 'needs-you');
  assert.equal(count(calls, 'mergePr'), 0);
  assert.equal(count(calls, 'closePr'), 0);
  const decide = events.find((e) => e.step === 'decide');
  assert.equal(decide.data.outcome, 'needs-you');
  assert.match(decide.data.what, /gave no answer/);
  assert.equal(decide.data.prUrl, 'https://example.test/pull/7');
});

test('a pull request that is already merged is not merged again, and one that was closed is thrown away', async () => {
  await freshState();
  const merged = fakes({ prState: async () => 'MERGED' });
  assert.equal((await run(merged.deps)).ctx.outcome, 'merged');
  assert.equal(count(merged.calls, 'mergePr'), 0);
  assert.equal(count(merged.calls, 'syncMain'), 1);

  await freshState();
  const closed = fakes({ prState: async () => 'CLOSED' });
  assert.equal((await run(closed.deps)).ctx.outcome, 'thrown-away');
  assert.equal(count(closed.calls, 'mergePr'), 0);
  assert.equal(count(closed.calls, 'closePr'), 1);
});

test('a report that cannot be saved to main does not fail the page', async () => {
  await freshState();
  const { deps, events } = fakes({ saveToMain: async () => { throw new Error('push refused\nhint'); } });
  const result = await run(deps);
  assert.equal(result.status, 'succeeded');
  assert.match(events.at(-1).text, /could not save the report to main: push refused/);
});

test('the report is saved with the three files, relative to the repository', async () => {
  await freshState();
  let saved;
  const { deps } = fakes({ saveToMain: async (arg) => { saved = arg; return { saved: true }; } });
  await run(deps);
  assert.deepEqual(saved.files, ['runs/night-shift.log', 'runs/night-shift.jsonl', 'docs/data.json']);
});

test('killed after fix: resuming from the saved checkpoint does not run replay, find or fix again', async () => {
  await freshState();
  const first = fakes({
    commitAll: async () => { throw new Error('process killed'); },
  });
  const crashed = await run(first.deps);
  assert.equal(crashed.status, 'failed');
  assert.match(crashed.error, /process killed/);
  assert.equal(crashed.ctx.page, 'Article list');
  assert.deepEqual(first.calls.filter((c) => ['loadHour', 'suggestPage', 'askTirion'].includes(c)), ['loadHour', 'suggestPage', 'askTirion']);

  // A new process: fresh fakes, and only the file on disk to go by.
  const saved = await readCheckpoint();
  assert.equal(saved.checkpoint.state.input.hour, 1);
  const second = fakes();
  const resumed = await runPage({ deps: second.deps, resume: saved });
  assert.equal(resumed.status, 'succeeded');
  assert.equal(resumed.ctx.outcome, 'merged');
  assert.equal(second.calls.includes('suggestPage'), false);
  assert.equal(second.calls.includes('askTirion'), false);
  assert.equal(second.calls.includes('makeWorktree'), false);
  assert.equal(second.events.some((e) => ['replay', 'find', 'fix'].includes(e.step)), false);
  assert.deepEqual(second.events.map((e) => e.step), ['check', 'propose', 'gate', 'decide', 'report']);
  assert.equal((await readCheckpoint()).checkpoint.phase, 'finished');
});

test('a kill between two steps resumes at the next step from the after-superstep checkpoint', async () => {
  await freshState();
  let atCheck;
  const first = fakes();
  const stopAfterFix = async (event) => {
    if (event.kind !== 'workflow.checkpointed' || event.checkpoint.nextNodeIds[0] !== 'check') return;
    atCheck = JSON.parse(await fs.readFile(checkpointPath(), 'utf8'));
    throw new Error('killed here');
  };
  const crashed = await run(first.deps, { onEvent: stopAfterFix });
  assert.equal(crashed.status, 'failed');
  assert.equal(atCheck.checkpoint.phase, 'after_superstep');
  assert.equal(count(first.calls, 'askTirion'), 1);
  assert.equal(count(first.calls, 'commitAll'), 0);

  const second = fakes();
  const resumed = await runPage({ deps: second.deps, resume: atCheck });
  assert.equal(resumed.ctx.outcome, 'merged');
  assert.equal(second.calls.includes('askTirion'), false);
  assert.equal(second.calls[0], 'commitAll');
});

test('the graph has one fix and check per try, and a second round for the gate', () => {
  const ids = (workflow) => workflow.nodes.map((n) => n.id);
  assert.deepEqual(ids(buildPageWorkflow({ tries: 1 })).filter((id) => id.startsWith('fix')), ['fix', 'fix-gate']);
  assert.deepEqual(ids(pageWorkflow).filter((id) => id.startsWith('check')), ['check', 'check-2', 'check-gate']);
  assert.equal(buildTools({}).length, 8);
});

test('ctxOf takes the page context out of the previous tool result', () => {
  const ctx = { hour: 1, seed: 1 };
  assert.deepEqual(ctxOf({ ...ctx, callId: 'x' }), ctx);
  assert.deepEqual(ctxOf({ id: 't', name: 'replay', ok: true, content: ctx, callId: 'y' }), ctx);
});

test('the briefs carry what Tirion needs to know', () => {
  const brief = fixBrief({ page: 'Article list', pageRow: pageRow('Article list', 40000), example: '/api/articles?limit=10' });
  for (const part of [
    'Article list',
    'GET /api/articles?limit=10',
    'Visits in the hour: 2',
    'Reads per visit: 40,000',
    'Records per visit: 10',
    'SELECT * FROM articles',
    'at least 50%',
    'Change only files under src/ of this app.',
    'byte-for-byte the same for signed-in and signed-out readers',
    'CREATE INDEX IF NOT EXISTS',
    '@@index',
    'src/tests',
    'Keep functions small.',
    'Seven tests in src/tests/services/auth.service.test.ts need a live database and fail in a clean checkout. They are not yours to fix: do not run the whole suite as your closing check.',
    'Run only the tests for what you changed, for example `npx jest src/tests/services/article.service.test.ts`.',
    '60 seconds',
    'never start a server',
    'in two sentences',
  ]) {
    assert.ok(brief.includes(part), part);
  }
  assert.match(fixBrief({ page: 'p', pageRow: pageRow('p', 1), example: null, rule: 'Halve it.' }), /Halve it\./);
  assert.match(fixBrief({ page: 'p', pageRow: pageRow('p', 1), rule: { minDrop: 0.25, noise: 0.1 } }), /at least 25%.*more than 10% worse/);
  assert.match(retryBrief('answers differ'), /did not work: answers differ/);
  assert.match(gateBrief([]), /no condition was listed/);
});

test('a waiting page keeps its decision in the context for the night to look at again', async () => {
  await freshState();
  const { deps } = fakes({ gates: [{ status: 'no-answer', conditions: [] }] });
  const { ctx } = await run(deps);
  assert.equal(ctx.outcome, 'needs-you');
  assert.equal(ctx.decision.change, 'Added an index.');
  assert.equal(ctx.pr.number, 7);
  assert.equal(ctx.branch, 'rush/1223-2104/h1-article-list');
});

test('the branch carries the night\'s start, so a second night never meets the first one\'s pull request', async () => {
  await freshState();
  const branches = [];
  const { deps } = fakes({ makeWorktree: async ({ branch }) => { branches.push(branch); return { dir: '/wt', appDir: '/wt/app' }; } });
  await run(deps);
  await runPage({ input: { ...INPUT, startedAt: new Date(2026, 11, 24, 1, 5).getTime() }, deps });
  assert.deepEqual([...new Set(branches)], ['rush/1223-2104/h1-article-list', 'rush/1224-0105/h1-article-list']);
  assert.equal(nightStamp(new Date(2027, 0, 2, 9, 7).getTime()), '0102-0907');
  assert.equal(branchName({ hour: 3 }, 'Tag page'), 'rush/h3-tag-page');
});

const ITEM = {
  page: 'Article list',
  pr: 7,
  prUrl: 'https://example.test/pull/7',
  branch: 'rush/h1-article-list',
  data: { outcome: 'needs-you', reason: 'no answer', what: 'no answer', change: 'Added an index.', readsBefore: 80000, readsAfter: 2000, sameAnswers: true },
};

function recheckFakes({ state = 'OPEN', gate = { status: 'none', conditions: [] } } = {}) {
  const calls = [];
  const record = (name, result) => async () => { calls.push(name); return result; };
  const deps = {
    prState: record('prState', state),
    gateFor: record('gateFor', gate),
    mergePr: record('mergePr', { merged: true }),
    closePr: async (arg) => { calls.push('closePr'); calls.push(arg.comment); },
    syncMain: record('syncMain', null),
    migrate: async (arg) => { calls.push(`migrate ${arg.appDir === cfg.appDir}`); },
  };
  return { deps, calls };
}

const BEFORE = () => path.join(cfg.stateDir, 'replay-before.json');

test('a pull request a person merged is landed: main is synced, migrated, and the old measurement goes', async () => {
  await freshState();
  await fs.writeFile(BEFORE(), '{}');
  const { deps, calls } = recheckFakes({ state: 'MERGED' });
  assert.deepEqual(await recheckPr(ITEM, deps), { outcome: 'merged', reason: null });
  assert.deepEqual(calls, ['prState', 'syncMain', 'migrate true']);
  await assert.rejects(fs.access(BEFORE()));
});

test('a pull request a person closed is thrown away and nothing else happens', async () => {
  await freshState();
  const { deps, calls } = recheckFakes({ state: 'CLOSED' });
  assert.deepEqual(await recheckPr(ITEM, deps), { outcome: 'thrown-away', reason: 'closed by a person' });
  assert.deepEqual(calls, ['prState']);
});

test('an open pull request whose gate passed is merged and landed', async () => {
  await freshState();
  await fs.writeFile(BEFORE(), '{}');
  const { deps, calls } = recheckFakes({ gate: { status: 'passed', conditions: [] } });
  assert.equal((await recheckPr(ITEM, deps)).outcome, 'merged');
  assert.deepEqual(calls, ['prState', 'gateFor', 'mergePr', 'syncMain', 'migrate true']);
  await assert.rejects(fs.access(BEFORE()));
});

test('an open pull request whose gate failed is closed with the failing conditions', async () => {
  await freshState();
  await fs.writeFile(BEFORE(), '{}');
  const gate = { status: 'failed', conditions: [{ metric: 'new_coverage', actual: '50', limit: '80' }] };
  const { deps, calls } = recheckFakes({ gate });
  const result = await recheckPr(ITEM, deps);
  assert.equal(result.outcome, 'thrown-away');
  assert.match(result.reason, /new_coverage was 50 \(limit 80\)/);
  assert.deepEqual(calls.slice(0, 3), ['prState', 'gateFor', 'closePr']);
  assert.match(calls[3], /new_coverage was 50/);
  await fs.access(BEFORE());
});

test('a gate with no answer keeps the pull request waiting and touches nothing', async () => {
  await freshState();
  const { deps, calls } = recheckFakes();
  assert.equal(await recheckPr(ITEM, deps), null);
  assert.deepEqual(calls, ['prState', 'gateFor']);
});

test('settledData has the decide shape: the recorded numbers, the new outcome and Tirion\'s own words', () => {
  const data = settledData(ITEM, { outcome: 'merged', reason: null });
  assert.deepEqual(data, { ...ITEM.data, outcome: 'merged', reason: null, what: 'Added an index.', pr: 7, prUrl: ITEM.prUrl });
  assert.equal(settledData({ ...ITEM, data: null }, { outcome: 'thrown-away', reason: 'x' }).what, '');
  assert.equal(decisionLine('Tags', { outcome: 'thrown-away', reason: 'closed by a person' }), 'Tags: thrown away, closed by a person');
  assert.equal(decisionLine('Tags', { outcome: 'merged', reason: null }), 'Tags: merged');
});

test('loadDeps brings in the real modules of the other parts', async () => {
  const deps = await loadDeps();
  for (const name of ['replayHour', 'buildApp', 'logStep', 'askTirion', 'openPr', 'waitForGate', 'pickPage', 'writeReportData']) {
    assert.equal(typeof deps[name], 'function', name);
  }
});
