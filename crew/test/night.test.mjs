import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cfg } from '../src/config.mjs';
import { parseArgs, runNight } from '../src/night.mjs';

const MINUTE = 60_000;
const START = Date.parse('2026-12-23T21:00:00Z');

async function freshState() {
  cfg.stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'night-state-'));
  return cfg.stateDir;
}

// A clock that only moves when the crew sleeps or a page takes its time.
function world({ pageMinutes = 5, runPage } = {}) {
  const clock = { t: START };
  const events = [];
  const inputs = [];
  const sleeps = [];
  const calls = { report: 0, saved: 0 };
  const deps = {
    now: () => clock.t,
    sleep: async (ms) => { sleeps.push(ms); clock.t += ms; },
    logStep: async (event) => { events.push(event); return event; },
    runPage: async (args) => {
      inputs.push(args);
      clock.t += pageMinutes * MINUTE;
      return runPage(args, clock);
    },
    writeReportData: async () => { calls.report += 1; },
    saveReport: async () => { calls.saved += 1; return null; },
  };
  return { deps, clock, events, inputs, sleeps, calls };
}

const done = (page, outcome = 'merged') => ({ status: 'succeeded', ctx: { page, outcome }, error: null });
const nothingLeft = { status: 'succeeded', ctx: { page: undefined, outcome: 'nothing-left' }, error: null };

// Two pages to fix in every hour, then nothing left.
const twoPagesAnHour = ({ input }) => {
  const todo = ['Article list', 'Tag page'].filter((page) => !input.settled.includes(page));
  return todo.length === 0 ? nothingLeft : done(todo[0], todo[0] === 'Tag page' ? 'thrown-away' : 'merged');
};

const steps = (events) => events.map((e) => e.step);

test('parseArgs reads --hours and --seed and refuses nonsense', () => {
  assert.deepEqual(parseArgs([]), { hours: 6, seed: 1 });
  assert.deepEqual(parseArgs(['--hours', '2.5', '--seed', '4']), { hours: 2.5, seed: 4 });
  assert.throws(() => parseArgs(['--hours', 'soon']), /usage/);
  assert.throws(() => parseArgs(['--hours', '0']), /usage/);
  assert.throws(() => parseArgs(['--seed', '1.5']), /usage/);
});

test('the night goes page by page, rests when nothing is left, and starts the next hour with seed + 1', async () => {
  await freshState();
  const w = world({ runPage: twoPagesAnHour });
  const state = await runNight({ hours: 1, seed: 7 }, w.deps);

  assert.deepEqual(w.inputs.slice(0, 3).map((a) => a.input), [
    { hour: 1, seed: 7, settled: [], startedAt: START },
    { hour: 1, seed: 7, settled: ['Article list'], startedAt: START },
    { hour: 1, seed: 7, settled: ['Article list', 'Tag page'], startedAt: START },
  ]);
  assert.deepEqual(w.inputs[3].input, { hour: 2, seed: 8, settled: [], startedAt: START });
  assert.deepEqual(steps(w.events).slice(0, 5), ['start', 'hour', 'rest', 'hour', 'rest']);
  assert.equal(steps(w.events).at(-1), 'finish');
  assert.equal(state.finished, undefined);

  const rest = w.events.find((e) => e.step === 'rest');
  assert.equal(rest.hour, 1);
  // Hour 1 began at START and rests until 20 minutes after it, in naps of at most 30 s.
  const hour2 = w.events.filter((e) => e.step === 'hour')[1];
  assert.equal(hour2.data.seed, 8);
  assert.ok(Math.max(...w.sleeps) <= 30_000);
  assert.equal(w.calls.report, 1);
  assert.equal(w.calls.saved, 1);
});

test('the next hour does not start before minutesBetweenHours have passed since the last one began', async () => {
  await freshState();
  const w = world({ pageMinutes: 1, runPage: twoPagesAnHour });
  await runNight({ hours: 1 }, w.deps);
  const restedAt = w.inputs.findIndex((a) => a.input.hour === 2);
  assert.ok(restedAt > 0);
  const slept = w.sleeps.reduce((a, b) => a + b, 0);
  assert.ok(slept >= (cfg.minutesBetweenHours - 3) * MINUTE, `slept ${slept}`);
});

test('the night ends when the time is up and says so in the finish line', async () => {
  await freshState();
  const w = world({ pageMinutes: 30, runPage: ({ input }) => done(`page ${input.settled.length}`) });
  await runNight({ hours: 1 }, w.deps);
  assert.equal(w.inputs.length, 2);
  const finish = w.events.at(-1);
  assert.equal(finish.step, 'finish');
  assert.match(finish.text, /the time is up/);
});

test('the STOP file ends the night after the page in hand, and is taken away', async () => {
  const dir = await freshState();
  const w = world({ runPage: async () => { await fs.writeFile(path.join(dir, 'STOP'), ''); return done('Article list'); } });
  await runNight({ hours: 6 }, { ...w.deps, stopRequested: undefined });
  assert.equal(w.inputs.length, 1);
  assert.match(w.events.at(-1).text, /STOP file/);
  assert.equal(await fs.access(path.join(dir, 'STOP')).then(() => true, () => false), false);
});

test('what must survive a kill is written to night.json after every page', async () => {
  const dir = await freshState();
  const seen = [];
  const w = world({
    runPage: async ({ input }) => {
      seen.push(JSON.parse(await fs.readFile(path.join(dir, 'night.json'), 'utf8')));
      return input.settled.length === 0 ? done('Article list') : nothingLeft;
    },
  });
  await runNight({ hours: 1 }, w.deps);
  assert.deepEqual(seen[0].settled, []);
  assert.deepEqual(seen[1].settled, ['Article list']);
  assert.equal(seen[1].startedAt, START);
  assert.equal(seen[1].hour, 1);
  const final = JSON.parse(await fs.readFile(path.join(dir, 'night.json'), 'utf8'));
  assert.equal(final.finished, true);
  assert.deepEqual(await fs.readdir(dir), ['night.json']);
});

test('a page that fails is logged as an error, settled for the hour, and the loop moves on', async () => {
  const dir = await freshState();
  let calls = 0;
  const w = world({
    runPage: async ({ input }) => {
      calls += 1;
      if (calls === 1) {
        await fs.writeFile(path.join(dir, 'checkpoint.json'), JSON.stringify(checkpointAt('failed')));
        return { status: 'failed', error: 'tirion is not installed', ctx: { page: 'Tags' } };
      }
      return input.settled.includes('Tags') ? nothingLeft : done('never');
    },
  });
  await runNight({ hours: 1 }, w.deps);
  const error = w.events.find((e) => e.step === 'error');
  assert.equal(error.page, 'Tags');
  assert.match(error.text, /Tags failed: tirion is not installed/);
  assert.deepEqual(w.inputs[1].input.settled, ['Tags']);
  assert.equal(await fs.access(path.join(dir, 'checkpoint.json')).then(() => true, () => false), false);
  assert.equal(await fs.access(path.join(dir, 'checkpoint.json.failed')).then(() => true, () => false), true);
});

test('an error before any page is known pauses the crew instead of spinning', async () => {
  await freshState();
  let calls = 0;
  const w = world({
    pageMinutes: 0,
    runPage: () => {
      calls += 1;
      if (calls === 1) throw new Error('database is down');
      return nothingLeft;
    },
  });
  await runNight({ hours: 1 }, w.deps);
  assert.match(w.events.find((e) => e.step === 'error').text, /The page failed: database is down/);
  assert.equal(w.sleeps.slice(0, 10).reduce((a, b) => a + b, 0), 5 * MINUTE);
});

test('a run that succeeds without a context counts as a failure', async () => {
  await freshState();
  let calls = 0;
  const w = world({ pageMinutes: 0, runPage: () => (++calls === 1 ? { status: 'succeeded', ctx: null } : nothingLeft) });
  await runNight({ hours: 1 }, w.deps);
  assert.equal(steps(w.events).filter((s) => s === 'error').length, 1);
});

// ---- pull requests that wait for SonarQube ----

const WAITING_CTX = {
  page: 'Article list',
  outcome: 'needs-you',
  pr: { number: 7, url: 'https://example.test/pull/7' },
  branch: 'rush/h1-article-list',
  decision: { outcome: 'needs-you', what: 'no answer', change: 'Added an index.', readsBefore: 500, readsAfter: 50, recordsBefore: 80, recordsAfter: 80, sameAnswers: true, tirionSession: 's1' },
};

// Outside functions that count their calls; `state` and `gate` are functions of the call count.
function outside({ state = () => 'OPEN', gate = () => ({ status: 'none', conditions: [] }) } = {}) {
  const calls = [];
  const count = (name) => calls.filter((c) => c === name).length;
  const fakes = {
    prState: async () => { calls.push('prState'); return state(count('prState')); },
    gateFor: async () => { calls.push('gateFor'); return gate(count('gateFor')); },
    mergePr: async () => { calls.push('mergePr'); },
    closePr: async () => { calls.push('closePr'); },
    syncMain: async () => { calls.push('syncMain'); },
    migrate: async () => { calls.push('migrate'); },
  };
  return { fakes, calls, count };
}

const waitingFirst = ({ input }) => (input.settled.length === 0 && input.hour === 1 ? { status: 'succeeded', ctx: WAITING_CTX } : nothingLeft);
const readNight = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'night.json'), 'utf8'));

test('a page left waiting stays settled in every hour and is rechecked after the page, at every hour and every 2 minutes of rest', async () => {
  const dir = await freshState();
  const out = outside();
  const w = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w.deps, outside: out.fakes });

  const later = w.inputs.slice(1).map((a) => a.input);
  assert.ok(later.some((input) => input.hour === 2));
  for (const input of later) assert.ok(input.settled.includes('Article list'), JSON.stringify(input));
  const night = await readNight(dir);
  assert.deepEqual(night.waiting, [{ page: 'Article list', pr: 7, prUrl: 'https://example.test/pull/7', branch: 'rush/h1-article-list', data: WAITING_CTX.decision }]);
  assert.ok(out.count('gateFor') >= 10, `gateFor ${out.count('gateFor')}`);
  assert.equal(w.events.some((e) => e.step === 'decide'), false);
});

test('a waiting pull request that a person merged is logged as merged with the recorded numbers and dropped', async () => {
  const dir = await freshState();
  const out = outside({ state: (n) => (n < 4 ? 'OPEN' : 'MERGED') });
  const w = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w.deps, outside: out.fakes });

  const decides = w.events.filter((e) => e.step === 'decide');
  assert.equal(decides.length, 1);
  assert.equal(decides[0].page, 'Article list');
  assert.deepEqual(decides[0].data, { ...WAITING_CTX.decision, outcome: 'merged', reason: null, what: 'Added an index.', pr: 7, prUrl: 'https://example.test/pull/7' });
  assert.equal(out.count('syncMain'), 1);
  assert.equal(out.count('migrate'), 1);
  assert.deepEqual((await readNight(dir)).waiting, []);
  assert.equal(out.count('prState'), 4);
});

test('a passed gate merges the pull request, a failed gate closes it, none logs nothing', async () => {
  await freshState();
  const passing = outside({ gate: () => ({ status: 'passed', conditions: [] }) });
  const w1 = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w1.deps, outside: passing.fakes });
  assert.equal(passing.count('mergePr'), 1);
  assert.equal(w1.events.find((e) => e.step === 'decide').data.outcome, 'merged');

  await freshState();
  const failing = outside({ gate: () => ({ status: 'failed', conditions: [{ metric: 'm', actual: '1', limit: '0' }] }) });
  const w2 = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w2.deps, outside: failing.fakes });
  assert.equal(failing.count('closePr'), 1);
  const decide = w2.events.find((e) => e.step === 'decide');
  assert.equal(decide.data.outcome, 'thrown-away');
  assert.match(decide.data.reason, /m was 1 \(limit 0\)/);
  assert.equal(failing.count('gateFor'), 1);
});

test('a waiting pull request that a person closed is thrown away', async () => {
  await freshState();
  const out = outside({ state: () => 'CLOSED' });
  const w = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w.deps, outside: out.fakes });
  const decide = w.events.find((e) => e.step === 'decide');
  assert.equal(decide.data.reason, 'closed by a person');
  assert.match(decide.text, /Article list: thrown away, closed by a person/);
});

test('a recheck that fails is logged with its first line and the pull request keeps waiting', async () => {
  const dir = await freshState();
  const out = outside({ state: () => { throw new Error('merge conflict\nmore text'); } });
  const w = world({ runPage: waitingFirst });
  await runNight({ hours: 1 }, { ...w.deps, outside: out.fakes });
  const errors = w.events.filter((e) => e.step === 'error');
  assert.ok(errors.length > 1);
  assert.equal(errors[0].text, 'Article list: pull request #7 could not be rechecked: merge conflict');
  assert.equal(errors[0].page, 'Article list');
  assert.equal((await readNight(dir)).waiting.length, 1);
});

test('a waiting pull request from before a kill is rechecked when the night starts again', async () => {
  const dir = await freshState();
  const item = { page: 'Tags', pr: 3, prUrl: 'u', branch: 'b', data: { outcome: 'needs-you', change: 'x' } };
  const saved = { startedAt: START - MINUTE, hour: 1, seed: 1, hourStartedAt: START - MINUTE, settled: [], waiting: [item] };
  await fs.writeFile(path.join(dir, 'night.json'), JSON.stringify(saved));
  const out = outside({ state: () => 'MERGED' });
  const w = world({ runPage: () => nothingLeft });
  w.deps.readCheckpoint = async () => null;
  await runNight({ hours: 1 }, { ...w.deps, outside: out.fakes });
  assert.deepEqual(steps(w.events).slice(0, 2), ['start', 'decide']);
  assert.equal(w.inputs[0].input.hour, 1);
  assert.equal(out.count('prState'), 1);
});

function checkpointAt(phase, extra = {}) {
  return {
    workflowRunId: 'run-1',
    checkpoint: { phase, nextNodeIds: [], state: { input: { hour: 2, seed: 8, settled: ['Tags'] }, steps: [] }, ...extra },
  };
}

async function crashedNight(dir, saved) {
  const state = { startedAt: START - 30 * MINUTE, hour: 2, seed: 8, hourStartedAt: START - 5 * MINUTE, settled: ['Tags'] };
  await fs.writeFile(path.join(dir, 'night.json'), JSON.stringify(state));
  await fs.writeFile(path.join(dir, 'checkpoint.json'), JSON.stringify(saved));
}

test('a killed night carries on: it resumes the unfinished page at the step it was in, then goes on', async () => {
  const dir = await freshState();
  await crashedNight(dir, checkpointAt('after_superstep', { nextNodeIds: ['check'] }));
  const w = world({
    runPage: ({ resume, input }) => (resume ? done('Article list') : input.settled.includes('Article list') ? nothingLeft : done('no')),
  });
  w.deps.readCheckpoint = async () => JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8'));
  await runNight({ hours: 1 }, w.deps);

  assert.deepEqual(steps(w.events).slice(0, 3), ['start', 'resume', 'rest']);
  assert.equal(w.events[0].data.resumed, true);
  assert.match(w.events[1].text, /Hour 2: carrying on from step check/);
  assert.equal(w.events[1].data.step, 'check');
  assert.equal(w.inputs[0].resume.workflowRunId, 'run-1');
  assert.deepEqual(w.inputs[1].input, { hour: 2, seed: 8, settled: ['Tags', 'Article list'], startedAt: START - 30 * MINUTE });
  const next = w.events.find((e) => e.step === 'hour');
  assert.deepEqual([next.hour, next.data.seed], [3, 9]);
});

test('a checkpoint that cannot be read is set aside and the night starts anyway', async () => {
  const dir = await freshState();
  await fs.writeFile(path.join(dir, 'checkpoint.json'), '{ broken');
  const w = world({ runPage: () => nothingLeft });
  w.deps.readCheckpoint = async () => JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8'));
  await runNight({ hours: 1 }, w.deps);
  assert.match(w.events.find((e) => e.step === 'error').text, /cannot be used/);
  assert.equal(w.inputs[0].resume, undefined);
  assert.equal(await fs.access(path.join(dir, 'checkpoint.json.failed')).then(() => true, () => false), true);
});

test('a failed checkpoint names the step that failed, and a finished one is not resumed', async () => {
  const dir = await freshState();
  const failed = checkpointAt('failed', { state: { input: { hour: 2 }, steps: [{ nodeId: 'fix', status: 'succeeded' }, { nodeId: 'check', status: 'failed' }] } });
  await crashedNight(dir, failed);
  const w = world({ runPage: () => nothingLeft });
  w.deps.readCheckpoint = async () => failed;
  await runNight({ hours: 1 }, w.deps);
  assert.equal(w.events.find((e) => e.step === 'resume').data.step, 'check');

  const dir2 = await freshState();
  const finished = checkpointAt('finished');
  await crashedNight(dir2, finished);
  const w2 = world({ runPage: () => nothingLeft });
  w2.deps.readCheckpoint = async () => finished;
  await runNight({ hours: 1 }, w2.deps);
  assert.equal(steps(w2.events).includes('resume'), false);
});

test('a night that was finished starts fresh, and nothing to resume starts with a hour line', async () => {
  const dir = await freshState();
  await fs.writeFile(path.join(dir, 'night.json'), JSON.stringify({ startedAt: 1, hour: 9, seed: 9, hourStartedAt: 1, settled: ['x'], finished: true }));
  const w = world({ runPage: () => nothingLeft });
  w.deps.readCheckpoint = async () => null;
  await runNight({ hours: 1, seed: 3 }, w.deps);
  assert.deepEqual(w.inputs[0].input, { hour: 1, seed: 3, settled: [], startedAt: START });
  assert.equal(w.events[0].data.resumed, false);
  assert.equal(w.events[1].step, 'hour');
});

test('when the report cannot be saved at the end the night still finishes', async () => {
  await freshState();
  const w = world({ runPage: () => nothingLeft });
  w.deps.saveReport = async () => 'push refused';
  await runNight({ hours: 1 }, w.deps);
  assert.match(w.events.at(-1).text, /could not save the report to main: push refused/);
  assert.equal(w.events.at(-2).step, 'finish');
});
