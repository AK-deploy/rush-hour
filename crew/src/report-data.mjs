// The file the morning report is drawn from. Every number is read back from the night's events,
// so a crew that was killed and restarted still tells the same story.
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeSummary } from './agents.mjs';
import { cfg } from './config.mjs';

const LOG_LINES = 60;

const count = (n) => Number(n).toLocaleString('en-US');

// A temp file and a rename: a kill in the middle of a write leaves the old file whole.
export async function writeJsonAtomic(file, value, space) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(value, null, space)}\n`);
  await fs.rename(temp, file);
}

// The events file keeps every night; this one starts at the last fresh start. A start that only
// picked up a killed night carries `resumed` and does not begin a new one.
export function nightEvents(events) {
  const from = events.findLastIndex((e) => e.step === 'start' && !e.data?.resumed);
  return from < 0 ? events : events.slice(from);
}

const field = (event, name) => event.data?.[name] ?? null;

const fixOf = (e) => ({
  page: e.page,
  what: field(e, 'what'),
  readsBefore: field(e, 'readsBefore'),
  readsAfter: field(e, 'readsAfter'),
  recordsBefore: field(e, 'recordsBefore'),
  recordsAfter: field(e, 'recordsAfter'),
  sameAnswers: field(e, 'sameAnswers'),
  pr: field(e, 'pr'),
  prUrl: field(e, 'prUrl'),
  tirionSession: field(e, 'tirionSession'),
  at: e.at,
});

const thrownAwayOf = (e) => ({
  page: e.page,
  reason: field(e, 'reason'),
  readsBefore: field(e, 'readsBefore'),
  readsAfter: field(e, 'readsAfter'),
  recordsBefore: field(e, 'recordsBefore'),
  recordsAfter: field(e, 'recordsAfter'),
  pr: field(e, 'pr'),
  prUrl: field(e, 'prUrl'),
  at: e.at,
});

const needsYouOf = (e) => ({
  page: e.page,
  what: field(e, 'what'),
  pr: field(e, 'pr'),
  prUrl: field(e, 'prUrl'),
  readsBefore: field(e, 'readsBefore'),
  readsAfter: field(e, 'readsAfter'),
  recordsBefore: field(e, 'recordsBefore'),
  recordsAfter: field(e, 'recordsAfter'),
  sameAnswers: field(e, 'sameAnswers'),
  at: e.at,
});

const RESOLVED = ['merged', 'thrown-away'];

// A waiting pull request is settled by a later decision about the same pull request.
const resolvedBy = (waiting, later) =>
  RESOLVED.includes(field(later, 'outcome')) && field(later, 'pr') !== null && field(later, 'pr') === field(waiting, 'pr');

function stillWaiting(decisions) {
  return decisions
    .filter((e) => field(e, 'outcome') === 'needs-you')
    .filter((e) => !decisions.slice(decisions.indexOf(e) + 1).some((later) => resolvedBy(e, later)));
}

function outcomes(events) {
  const decisions = events.filter((e) => e.step === 'decide');
  const of = (name) => decisions.filter((e) => field(e, 'outcome') === name);
  return {
    fixes: of('merged').map(fixOf),
    thrownAway: of('thrown-away').map(thrownAwayOf),
    needsYou: stillWaiting(decisions).map(needsYouOf),
  };
}

function hoursOf(events) {
  const decided = events.filter((e) => e.step === 'decide');
  const seen = new Map();
  for (const e of events.filter((x) => x.step === 'hour')) {
    seen.set(e.hour, {
      hour: e.hour,
      seed: field(e, 'seed'),
      startedAt: e.at,
      pagesChecked: decided.filter((d) => d.hour === e.hour).length,
    });
  }
  return [...seen.values()];
}

function rushOf(events) {
  const replays = events.filter((e) => e.step === 'replay' && Array.isArray(e.data?.minutes));
  const [first, latest] = [replays[0], replays.at(-1)];
  return {
    rushBefore: first?.data.minutes ?? [],
    rushNow: latest?.data.minutes ?? [],
    first: first?.data.totals ?? {},
    latest: latest?.data.totals ?? {},
  };
}

function totalsOf(rush, found) {
  return {
    readsBefore: rush.first.reads ?? null,
    readsNow: rush.latest.reads ?? null,
    recordsBefore: rush.first.records ?? null,
    recordsNow: rush.latest.records ?? null,
    merged: found.fixes.length,
    thrownAway: found.thrownAway.length,
    needsYou: found.needsYou.length,
  };
}

function plainSummary(totals) {
  const tally = `${totals.merged} merged, ${totals.thrownAway} thrown away, ${totals.needsYou} waiting for you`;
  if (totals.readsBefore === null || totals.readsNow === null) return `The night so far: ${tally}.`;
  return `The night so far: ${tally}. Reads for the busiest hour went from ${count(totals.readsBefore)} to ${count(totals.readsNow)}.`;
}

// The Reporter only has something to say once the crew has settled a page; a model that is down
// leaves the plain sentence in its place.
async function summaryFor(found, totals, deps) {
  if (totals.merged + totals.thrownAway + totals.needsYou === 0) return plainSummary(totals);
  try {
    return await (deps.summarize ?? writeSummary)(found, deps.agent);
  } catch {
    return plainSummary(totals);
  }
}

function stateOf(events) {
  const last = events.findLast((e) => e.step === 'start' || e.step === 'finish');
  return last?.step === 'finish' ? 'finished' : 'running';
}

export async function buildReport(events, deps = {}) {
  const now = (deps.now ?? (() => new Date()))().toISOString();
  const found = outcomes(events);
  const rush = rushOf(events);
  const totals = totalsOf(rush, found);
  return {
    startedAt: events[0]?.at ?? now,
    updatedAt: now,
    state: stateOf(events),
    summary: await summaryFor(found, totals, deps),
    hours: hoursOf(events),
    rushBefore: rush.rushBefore,
    rushNow: rush.rushNow,
    totals,
    ...found,
    log: events.slice(-LOG_LINES).map(({ at, step, text }) => ({ at, step, text })),
  };
}

export async function writeReportData(deps = {}) {
  const readEvents = deps.readEvents ?? (await import('./log.mjs')).readEvents;
  const data = await buildReport(nightEvents(await readEvents()), deps);
  await writeJsonAtomic(cfg.dataFile, data, 2);
  return data;
}
