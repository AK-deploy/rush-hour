// The two Omega agents. They only suggest and describe: plain code (pickPage) makes every decision,
// so a model that is down or talks nonsense never stops the night.
import { chatCompletionsModel, runAgent } from '@future-agi/omega-core';
import { cfg } from './config.mjs';

const MODEL_ID = 'rush-agent';
const ANSWER_MS = 90_000;
const LISTED_PAGES = 10;
const MAX_SENTENCES_CHARS = 600;
const MAX_WHY_CHARS = 300;

export const finderSpec = (model = MODEL_ID) => ({
  id: 'finder',
  name: 'Finder',
  model,
  tools: [],
  instructions:
    'You choose which page of a web app to speed up next. You get a table of pages with how many database reads one visit costs. ' +
    'Pick one page from the table that has not been settled yet, preferring pages where one visit costs the most reads. ' +
    'Answer with JSON only, no other text, in the shape {"page": "<name exactly as in the table>", "why": "<one plain sentence>"}.',
});

export const reporterSpec = (model = MODEL_ID) => ({
  id: 'reporter',
  name: 'Reporter',
  model,
  tools: [],
  instructions:
    'You write the morning note for a developer who has just woken up after a night in which a crew sped up pages of their app. ' +
    'You get the fixes that were merged, the tries that were thrown away and the items that wait for the developer. ' +
    'Write one or two plain sentences. Use only the facts you are given and the numbers exactly as given. No lists, no headings.',
});

export function agentModel() {
  // No transport retries: a model that is down is skipped at once and the plain choice carries on.
  return chatCompletionsModel({ id: MODEL_ID, baseUrl: cfg.agentModelUrl, model: cfg.agentModel, retry: false });
}

async function ask(makeSpec, prompt, deps) {
  const model = deps.model ?? agentModel();
  const result = await runAgent(makeSpec(model.id), prompt, {
    providers: [model],
    run: { signal: AbortSignal.timeout(deps.answerMs ?? ANSWER_MS) },
  });
  return String(result.content ?? '').trim();
}

// Pages that are still open and worth a fix, most reads for one visit first.
export function candidates(pages, settled) {
  return pages
    .filter((row) => !settled.includes(row.page) && row.readsPerVisit >= cfg.worthFixingReads)
    .sort((a, b) => b.readsPerVisit - a.readsPerVisit);
}

// Agents suggest, plain code decides.
export function pickPage(pages, settled, suggestion) {
  const open = candidates(pages, settled);
  const wanted = typeof suggestion === 'string' ? suggestion : suggestion?.page;
  const chosen = open.find((row) => row.page === wanted) ?? open[0];
  return chosen ? chosen.page : null;
}

function parseJsonObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('the model did not answer with JSON');
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('the model did not answer with valid JSON');
  }
}

function tableFor(pages, settled) {
  return candidates(pages, settled)
    .slice(0, LISTED_PAGES)
    .map((row) => `- ${row.page}: ${row.visits} visits, ${row.readsPerVisit} reads a visit`)
    .join('\n');
}

export async function suggestPage({ pages, settled = [] }, deps = {}) {
  const prompt = `Pages not settled yet:\n${tableFor(pages, settled)}\n\nWhich page should be fixed next?`;
  const answer = parseJsonObject(await ask(finderSpec, prompt, deps));
  if (typeof answer.page !== 'string' || answer.page.trim() === '') {
    throw new Error('the model answered without a page');
  }
  const why = typeof answer.why === 'string' ? answer.why.trim().slice(0, MAX_WHY_CHARS) : '';
  return { page: answer.page.trim(), why };
}

const brief = (items, line) => (items.length === 0 ? 'none' : items.map(line).join('; '));

export async function writeSummary({ fixes = [], thrownAway = [], needsYou = [] }, deps = {}) {
  const prompt = [
    `Merged fixes: ${brief(fixes, (f) => `${f.page} (${f.readsBefore} reads down to ${f.readsAfter})`)}`,
    `Thrown away: ${brief(thrownAway, (t) => `${t.page} (${t.reason})`)}`,
    `Waiting for you: ${brief(needsYou, (n) => `${n.page} (${n.what})`)}`,
    'Sum up the night in one or two sentences.',
  ].join('\n');
  const text = await ask(reporterSpec, prompt, deps);
  if (text === '') throw new Error('the model wrote nothing');
  return text.slice(0, MAX_SENTENCES_CHARS);
}
