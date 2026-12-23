import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { logStep, readEvents } from '../src/log.mjs';

async function tempDeps() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crew-log-'));
  const cfg = { logFile: path.join(dir, 'deep', 'night.log'), eventsFile: path.join(dir, 'deep', 'night.jsonl') };
  const printed = [];
  const now = () => new Date(2026, 11, 23, 21, 4, 11);
  return { dir, cfg, printed, deps: { cfg, now, pid: 42, print: (line) => printed.push(line) } };
}

test('logStep writes a readable line and a JSON event, creating the folder', async () => {
  const { cfg, printed, deps } = await tempDeps();
  const event = await logStep(
    { step: 'check', hour: 1, page: 'Article list', text: 'Article list: 43,606 reads -> 2,104', data: { n: 3 } },
    deps,
  );

  const line = await fs.readFile(cfg.logFile, 'utf8');
  assert.equal(line, '2026-12-23 21:04:11  check     Article list: 43,606 reads -> 2,104\n');
  assert.equal(printed.length, 1);
  assert.equal(event.pid, 42);
  assert.equal(event.step, 'check');
  assert.deepEqual(event.data, { n: 3 });
  assert.deepEqual(await readEvents(deps), [event]);
});

test('logStep keeps a multi-line text on one diary line', async () => {
  const { cfg, deps } = await tempDeps();
  await logStep({ step: 'error', text: 'boom\n  at somewhere' }, deps);
  const line = await fs.readFile(cfg.logFile, 'utf8');
  assert.equal(line, '2026-12-23 21:04:11  error     boom at somewhere\n');
});

test('logStep appends, so events come back in order', async () => {
  const { deps } = await tempDeps();
  await logStep({ step: 'start', text: 'one' }, deps);
  await logStep({ step: 'rest', text: 'two' }, deps);
  const events = await readEvents(deps);
  assert.deepEqual(
    events.map((e) => e.text),
    ['one', 'two'],
  );
});

test('readEvents returns an empty array when there is no file', async () => {
  const { deps } = await tempDeps();
  assert.deepEqual(await readEvents(deps), []);
});

test('readEvents skips a half-written last line', async () => {
  const { cfg, deps } = await tempDeps();
  await logStep({ step: 'start', text: 'ok' }, deps);
  await fs.appendFile(cfg.eventsFile, '{"at":"2026-12-23T21:0');
  const events = await readEvents(deps);
  assert.equal(events.length, 1);
  assert.equal(events[0].text, 'ok');
});

test('readEvents passes on errors other than a missing file', async () => {
  const { dir } = await tempDeps();
  await assert.rejects(readEvents({ cfg: { eventsFile: dir } }), { code: 'EISDIR' });
});

test('logStep prints to the console by default', async (t) => {
  const { deps } = await tempDeps();
  const spy = t.mock.method(console, 'log', () => {});
  await logStep({ step: 'start', text: 'hello' }, { cfg: deps.cfg, now: deps.now });
  assert.equal(spy.mock.callCount(), 1);
});
