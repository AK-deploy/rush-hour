import assert from 'node:assert/strict';
import { test } from 'node:test';
import { functionModel, scriptedModel } from '@future-agi/omega-core/testing';
import { cfg } from '../src/config.mjs';
import { agentModel, candidates, finderSpec, pickPage, reporterSpec, suggestPage, writeSummary } from '../src/agents.mjs';

const row = (page, readsPerVisit, visits = 10) => ({ page, readsPerVisit, visits });
const PAGES = [row('Article list', 40000), row('Tag page', 9000), row('Comments', 1500), row('Tags', 12)];

test('pickPage takes the Finder page when it is open and worth fixing', () => {
  assert.equal(pickPage(PAGES, [], { page: 'Tag page', why: 'busy' }), 'Tag page');
  assert.equal(pickPage(PAGES, [], 'Comments'), 'Comments');
});

test('pickPage ignores a suggestion that is unknown, settled or below the floor', () => {
  assert.equal(pickPage(PAGES, [], { page: 'Nowhere' }), 'Article list');
  assert.equal(pickPage(PAGES, ['Article list'], { page: 'Article list' }), 'Tag page');
  assert.equal(pickPage(PAGES, [], { page: 'Tags' }), 'Article list');
  assert.equal(pickPage(PAGES, [], null), 'Article list');
});

test('pickPage falls back to the most reads for one visit, not the most reads in total', () => {
  const pages = [row('Busy but cheap', 1200, 500), row('Rare but dear', 30000, 2)];
  assert.equal(pickPage(pages, [], undefined), 'Rare but dear');
});

test('pickPage answers null when nothing is left above the floor', () => {
  assert.equal(pickPage(PAGES, ['Article list', 'Tag page', 'Comments'], null), null);
  assert.equal(pickPage([], [], null), null);
  assert.equal(pickPage([row('At the floor', cfg.worthFixingReads)], [], null), 'At the floor');
});

test('candidates lists only open pages above the floor, dearest first', () => {
  assert.deepEqual(candidates(PAGES, ['Tag page']).map((r) => r.page), ['Article list', 'Comments']);
});

test('the specs name the model and offer no tools', () => {
  for (const spec of [finderSpec('m'), reporterSpec('m')]) {
    assert.equal(spec.model, 'm');
    assert.deepEqual(spec.tools, []);
    assert.ok(spec.instructions.length > 40);
  }
});

test('agentModel points at the configured OpenAI-compatible endpoint', () => {
  assert.equal(agentModel().id, 'rush-agent');
});

test('suggestPage reads the JSON answer and shows the model only open pages', async () => {
  const model = scriptedModel({ turns: ['Sure: {"page": "Tag page", "why": "It reads a lot."} done'] });
  const found = await suggestPage({ pages: PAGES, settled: ['Article list'] }, { model });
  assert.deepEqual(found, { page: 'Tag page', why: 'It reads a lot.' });
  const shown = model.requests[0].messages.findLast((m) => m.role === 'user').content;
  assert.match(shown, /Tag page: 10 visits, 9000 reads a visit/);
  assert.doesNotMatch(shown, /Article list|Tags:/);
});

test('suggestPage refuses answers that are not usable', async () => {
  const answers = ['no json here', '{"page": ', '{"why": "x"}', '{"page": "  "}'];
  for (const answer of answers) {
    const model = scriptedModel({ turns: [answer] });
    await assert.rejects(suggestPage({ pages: PAGES, settled: [] }, { model }), /model/);
  }
});

test('suggestPage fails when the model call fails', async () => {
  const model = scriptedModel({ turns: [new Error('connection refused')] });
  await assert.rejects(suggestPage({ pages: PAGES }, { model }), /connection refused/);
});

test('writeSummary returns the sentences and gives the model the night as facts', async () => {
  const model = scriptedModel({ turns: ['  Two pages got faster overnight.  '] });
  const text = await writeSummary(
    {
      fixes: [{ page: 'Article list', readsBefore: 40000, readsAfter: 900 }],
      thrownAway: [{ page: 'Tags', reason: 'answers changed' }],
      needsYou: [],
    },
    { model },
  );
  assert.equal(text, 'Two pages got faster overnight.');
  const shown = model.requests[0].messages.findLast((m) => m.role === 'user').content;
  assert.match(shown, /Article list \(40000 reads down to 900\)/);
  assert.match(shown, /Tags \(answers changed\)/);
  assert.match(shown, /Waiting for you: none/);
});

test('writeSummary fails when the model keeps answering with nothing', async () => {
  // Omega asks an empty answer again, so a model that only ever answers blank ends in an error.
  const model = functionModel({ respond: () => '   ' });
  await assert.rejects(writeSummary({}, { model }));
});
