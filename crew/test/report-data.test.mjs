import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cfg } from '../src/config.mjs';
import { buildReport, nightEvents, writeJsonAtomic, writeReportData } from '../src/report-data.mjs';

const minutes = (reads) => Array.from({ length: 60 }, (_, minute) => ({ minute, reads }));
const event = (at, step, extra = {}) => ({ at, pid: 1, step, hour: 1, page: null, text: `${step} text`, data: null, ...extra });

const OLD_NIGHT = [event('2026-12-22T21:00:00Z', 'start'), event('2026-12-22T22:00:00Z', 'finish')];

const NIGHT = [
  ...OLD_NIGHT,
  event('2026-12-23T21:00:00Z', 'start', { data: { resumed: false } }),
  event('2026-12-23T21:00:05Z', 'hour', { data: { seed: 1 } }),
  event('2026-12-23T21:01:00Z', 'replay', { data: { minutes: minutes(10), totals: { reads: 600, records: 90 } } }),
  event('2026-12-23T21:30:00Z', 'decide', {
    page: 'Article list',
    data: {
      outcome: 'merged',
      what: 'Added an index.',
      readsBefore: 500,
      readsAfter: 50,
      recordsBefore: 80,
      recordsAfter: 80,
      sameAnswers: true,
      pr: 7,
      prUrl: 'https://example.test/pull/7',
      tirionSession: 'sess-1',
    },
  }),
  event('2026-12-23T21:40:00Z', 'start', { data: { resumed: true } }),
  event('2026-12-23T21:50:00Z', 'decide', {
    page: 'Tags',
    data: { outcome: 'thrown-away', reason: 'answers changed', readsBefore: 20, readsAfter: 20, recordsBefore: 5, recordsAfter: 6, pr: null, prUrl: null },
  }),
  event('2026-12-23T22:00:00Z', 'decide', {
    page: 'Comments',
    data: {
      outcome: 'needs-you',
      what: 'SonarQube did not answer',
      pr: 9,
      prUrl: 'https://example.test/pull/9',
      readsBefore: 300,
      readsAfter: 30,
      recordsBefore: 40,
      recordsAfter: 35,
      sameAnswers: true,
    },
  }),
  event('2026-12-23T22:05:00Z', 'hour', { hour: 2, data: { seed: 2 } }),
  event('2026-12-23T22:06:00Z', 'replay', { hour: 2, data: { minutes: minutes(2), totals: { reads: 120, records: 60 } } }),
];

const fixedNow = () => new Date('2026-12-23T23:00:00Z');

test('nightEvents starts at the last fresh start, not at a start that only resumed', () => {
  const night = nightEvents(NIGHT);
  assert.equal(night[0].at, '2026-12-23T21:00:00Z');
  assert.equal(night.length, NIGHT.length - 2);
  assert.deepEqual(nightEvents([event('a', 'replay')]).length, 1);
});

test('buildReport reads every number from the events', async () => {
  const data = await buildReport(nightEvents(NIGHT), { now: fixedNow, summarize: async () => 'A good night.' });
  assert.equal(data.startedAt, '2026-12-23T21:00:00Z');
  assert.equal(data.updatedAt, '2026-12-23T23:00:00.000Z');
  assert.equal(data.state, 'running');
  assert.equal(data.summary, 'A good night.');
  assert.deepEqual(data.hours, [
    { hour: 1, seed: 1, startedAt: '2026-12-23T21:00:05Z', pagesChecked: 3 },
    { hour: 2, seed: 2, startedAt: '2026-12-23T22:05:00Z', pagesChecked: 0 },
  ]);
  assert.equal(data.rushBefore.length, 60);
  assert.deepEqual(data.rushBefore[0], { minute: 0, reads: 10 });
  assert.deepEqual(data.rushNow[59], { minute: 59, reads: 2 });
  assert.deepEqual(data.totals, {
    readsBefore: 600,
    readsNow: 120,
    recordsBefore: 90,
    recordsNow: 60,
    merged: 1,
    thrownAway: 1,
    needsYou: 1,
  });
});

test('buildReport sorts the decisions into fixes, thrown away and needs you', async () => {
  const data = await buildReport(nightEvents(NIGHT), { now: fixedNow, summarize: async () => 'x' });
  assert.deepEqual(data.fixes, [
    {
      page: 'Article list',
      what: 'Added an index.',
      readsBefore: 500,
      readsAfter: 50,
      recordsBefore: 80,
      recordsAfter: 80,
      sameAnswers: true,
      pr: 7,
      prUrl: 'https://example.test/pull/7',
      tirionSession: 'sess-1',
      at: '2026-12-23T21:30:00Z',
    },
  ]);
  assert.deepEqual(data.thrownAway, [
    {
      page: 'Tags',
      reason: 'answers changed',
      readsBefore: 20,
      readsAfter: 20,
      recordsBefore: 5,
      recordsAfter: 6,
      pr: null,
      prUrl: null,
      at: '2026-12-23T21:50:00Z',
    },
  ]);
  assert.deepEqual(data.needsYou, [
    {
      page: 'Comments',
      what: 'SonarQube did not answer',
      pr: 9,
      prUrl: 'https://example.test/pull/9',
      readsBefore: 300,
      readsAfter: 30,
      recordsBefore: 40,
      recordsAfter: 35,
      sameAnswers: true,
      at: '2026-12-23T22:00:00Z',
    },
  ]);
});

test('a waiting item without numbers in its event carries nulls for them', async () => {
  const bare = event('2026-12-23T21:00:00Z', 'decide', { page: 'A', data: { outcome: 'needs-you', what: 'w' } });
  const data = await buildReport([bare], { now: fixedNow, summarize: async () => 'x' });
  assert.deepEqual(data.needsYou[0], {
    page: 'A',
    what: 'w',
    pr: null,
    prUrl: null,
    readsBefore: null,
    readsAfter: null,
    recordsBefore: null,
    recordsAfter: null,
    sameAnswers: null,
    at: '2026-12-23T21:00:00Z',
  });
});

test('a waiting item leaves needsYou once a later decision about the same pull request settles it', async () => {
  const waiting = event('2026-12-23T21:00:00Z', 'decide', { page: 'Comments', data: { outcome: 'needs-you', what: 'no answer', pr: 9, prUrl: 'u9' } });
  const other = event('2026-12-23T21:10:00Z', 'decide', { page: 'Tags', data: { outcome: 'needs-you', what: 'no answer', pr: 10, prUrl: 'u10' } });
  const merged = event('2026-12-23T22:00:00Z', 'decide', {
    page: 'Comments',
    data: { outcome: 'merged', what: 'Added an index.', readsBefore: 400, readsAfter: 40, recordsBefore: 9, recordsAfter: 9, sameAnswers: true, pr: 9, prUrl: 'u9', tirionSession: 's' },
  });
  const closed = event('2026-12-23T22:30:00Z', 'decide', { page: 'Tags', data: { outcome: 'thrown-away', reason: 'closed by a person', readsBefore: 30, readsAfter: 5, pr: 10, prUrl: 'u10' } });
  const build = (events) => buildReport(events, { now: fixedNow, summarize: async () => 'x' });

  const open = await build([waiting, other]);
  assert.deepEqual(open.needsYou.map((n) => n.page), ['Comments', 'Tags']);

  const one = await build([waiting, other, merged]);
  assert.deepEqual(one.needsYou.map((n) => n.page), ['Tags']);
  assert.deepEqual([one.fixes[0].page, one.fixes[0].readsAfter, one.fixes[0].what, one.fixes[0].pr], ['Comments', 40, 'Added an index.', 9]);

  const both = await build([waiting, other, merged, closed]);
  assert.deepEqual(both.needsYou, []);
  assert.deepEqual([both.thrownAway[0].page, both.thrownAway[0].reason, both.thrownAway[0].readsAfter], ['Tags', 'closed by a person', 5]);
  assert.deepEqual([both.totals.merged, both.totals.thrownAway, both.totals.needsYou], [1, 1, 0]);
});

test('a decision about another pull request, or one that came earlier, does not settle a waiting item', async () => {
  const settledFirst = event('2026-12-23T20:00:00Z', 'decide', { page: 'A', data: { outcome: 'merged', pr: 9 } });
  const waiting = event('2026-12-23T21:00:00Z', 'decide', { page: 'A', data: { outcome: 'needs-you', pr: 9 } });
  const unrelated = event('2026-12-23T22:00:00Z', 'decide', { page: 'B', data: { outcome: 'merged', pr: 4 } });
  const noNumber = event('2026-12-23T22:10:00Z', 'decide', { page: 'C', data: { outcome: 'thrown-away' } });
  const data = await buildReport([settledFirst, waiting, unrelated, noNumber], { now: fixedNow, summarize: async () => 'x' });
  assert.equal(data.needsYou.length, 1);
});

test('the Reporter gets the findings, and a failing Reporter leaves a plain sentence', async () => {
  let seen;
  const events = nightEvents(NIGHT);
  await buildReport(events, { summarize: async (found) => { seen = found; return 'ok'; } });
  assert.equal(seen.fixes.length, 1);

  const plain = await buildReport(events, { summarize: async () => { throw new Error('model is down'); } });
  assert.equal(
    plain.summary,
    'The night so far: 1 merged, 1 thrown away, 1 waiting for you. Reads for the busiest hour went from 600 to 120.',
  );
});

test('a night with nothing settled yet does not call the Reporter', async () => {
  const summarize = async () => { throw new Error('should not be called'); };
  const data = await buildReport([event('2026-12-23T21:00:00Z', 'start')], { now: fixedNow, summarize });
  assert.equal(data.summary, 'The night so far: 0 merged, 0 thrown away, 0 waiting for you.');
  assert.deepEqual(data.totals.readsBefore, null);
  assert.deepEqual(data.rushNow, []);
});

test('the state is finished once the last start or finish event is a finish', async () => {
  const events = [...nightEvents(NIGHT), event('2026-12-23T23:00:00Z', 'finish')];
  assert.equal((await buildReport(events, { summarize: async () => 'x' })).state, 'finished');
});

test('the log keeps the last 60 lines with only at, step and text', async () => {
  const many = Array.from({ length: 80 }, (_, i) => event(`2026-12-23T21:${String(i % 60).padStart(2, '0')}:00Z`, 'error', { text: `line ${i}` }));
  const data = await buildReport(many, { now: fixedNow });
  assert.equal(data.log.length, 60);
  assert.deepEqual(Object.keys(data.log[0]), ['at', 'step', 'text']);
  assert.equal(data.log.at(-1).text, 'line 79');
  assert.equal(data.startedAt, many[0].at);
});

test('with no events the report still has its shape', async () => {
  const data = await buildReport([], { now: fixedNow });
  assert.equal(data.startedAt, '2026-12-23T23:00:00.000Z');
  assert.deepEqual(data.fixes, []);
  assert.deepEqual(data.log, []);
});

test('writeReportData writes cfg.dataFile through a temp file and returns the data', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'report-data-'));
  cfg.dataFile = path.join(dir, 'docs', 'data.json');
  const data = await writeReportData({ readEvents: async () => NIGHT, summarize: async () => 'Fine.', now: fixedNow });
  const onDisk = JSON.parse(await fs.readFile(cfg.dataFile, 'utf8'));
  assert.deepEqual(onDisk, data);
  assert.deepEqual(await fs.readdir(path.dirname(cfg.dataFile)), ['data.json']);
});

test('writeJsonAtomic replaces a file whole', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'a', 'b.json');
  await writeJsonAtomic(file, { n: 1 });
  await writeJsonAtomic(file, { n: 2 });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), { n: 2 });
});
