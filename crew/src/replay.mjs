// Replays an hour of requests against the app and counts what each page costs the database.
import { createHash, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { connectPg } from './appctl.mjs';
import { ROOT, cfg, pgUrl } from './config.mjs';

const execFileAsync = promisify(execFile);

const QUERY_TEXT_LIMIT = 600;
const CHANGED_LIMIT = 10;
const MINUTES = 60;

/** The requests of one hour; the file is made the first time it is asked for. */
export async function loadHour(seed, deps = {}) {
  const file = (deps.hourFile ?? cfg.hourFile)(seed);
  const text = await fs.readFile(file, 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (text !== null) return JSON.parse(text).requests;
  const exec = deps.exec ?? execFileAsync;
  const { stdout } = await exec('node', ['replay/make-hour.mjs', String(seed)], {
    cwd: ROOT,
    maxBuffer: 16 * 1024 * 1024,
  });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, stdout);
  return JSON.parse(stdout).requests;
}

const base64url = (value) => Buffer.from(value).toString('base64url');

export function tokenFor(userId) {
  const head = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify({ user: { id: userId } }));
  const signature = createHmac('sha256', cfg.jwtSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${signature}`;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}

const byId = (a, b) => {
  if (a?.id === b?.id) return 0;
  return a?.id < b?.id ? -1 : 1;
};

/** A stable text for an answer, so two runs can be compared byte for byte. */
export function canonical(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (parsed !== null && Array.isArray(parsed.comments)) {
    parsed = { ...parsed, comments: [...parsed.comments].sort(byId) };
  }
  return JSON.stringify(sortKeys(parsed));
}

const STATEMENTS = `
  SELECT s.query AS text, s.calls, s.rows, s.shared_blks_hit + s.shared_blks_read AS reads
  FROM pg_stat_statements s
  JOIN pg_database d ON d.oid = s.dbid
  WHERE d.datname = $1
    AND ltrim(s.query) ILIKE 'select%'
    AND s.query NOT ILIKE '%pg_stat_statements%'`;

async function sendRequest(baseUrl, request, deps) {
  const headers = request.as ? { Authorization: `Token ${tokenFor(request.as)}` } : {};
  try {
    const res = await (deps.fetch ?? fetch)(`${baseUrl}${request.path}`, { headers });
    return { status: res.status, body: await res.text() };
  } catch (err) {
    return { status: 0, body: String(err.message) };
  }
}

async function readStatements(client, db) {
  const { rows } = await client.query(STATEMENTS, [db]);
  return rows.map((row) => ({
    text: row.text,
    calls: Number(row.calls),
    rows: Number(row.rows),
    reads: Number(row.reads),
  }));
}

const sum = (items, key) => items.reduce((total, item) => total + item[key], 0);

async function measure(client, { baseUrl, db }, request, deps) {
  const now = deps.now ?? (() => performance.now());
  await client.query('SELECT pg_stat_statements_reset()');
  const started = now();
  const { status, body } = await sendRequest(baseUrl, request, deps);
  const ms = Math.round(now() - started);
  const statements = await readStatements(client, db);
  const answer = createHash('sha256').update(`${status}${canonical(body)}`).digest('hex');
  const result = {
    ...request,
    status,
    ms,
    reads: sum(statements, 'reads'),
    records: sum(statements, 'rows'),
    answer,
  };
  return { result, statements };
}

// Adds one visit to its page: the totals, and the cost of each statement (for the page's top query).
function addVisit(pages, { result, statements }) {
  const page = pages.get(result.page) ?? { visits: 0, reads: 0, records: 0, ms: 0, queries: new Map() };
  page.visits += 1;
  page.reads += result.reads;
  page.records += result.records;
  page.ms += result.ms;
  for (const statement of statements) {
    const seen = page.queries.get(statement.text) ?? { reads: 0, calls: 0 };
    seen.reads += statement.reads;
    seen.calls += statement.calls;
    page.queries.set(statement.text, seen);
  }
  pages.set(result.page, page);
}

function topQueryOf(queries) {
  let top = { text: '', reads: 0, calls: 0 };
  for (const [text, seen] of queries) {
    if (seen.reads > top.reads) top = { text, ...seen };
  }
  return { ...top, text: top.text.slice(0, QUERY_TEXT_LIMIT) };
}

function pageRows(pages) {
  return [...pages]
    .map(([page, row]) => ({
      page,
      visits: row.visits,
      reads: row.reads,
      records: row.records,
      ms: row.ms,
      readsPerVisit: Math.round((row.reads / row.visits) * 10) / 10,
      topQuery: topQueryOf(row.queries),
    }))
    .sort((a, b) => b.reads - a.reads);
}

function minuteRows(results) {
  const rows = Array.from({ length: MINUTES }, (_, minute) => ({ minute, reads: 0, records: 0 }));
  for (const result of results) {
    const row = rows[result.minute];
    if (row) {
      row.reads += result.reads;
      row.records += result.records;
    }
  }
  return rows;
}

export async function replayHour({ baseUrl, db, requests }, deps = {}) {
  const client = await connectPg(pgUrl(db), deps);
  const results = [];
  const pages = new Map();
  try {
    for (const request of requests) {
      const measured = await measure(client, { baseUrl, db }, request, deps);
      results.push(measured.result);
      addVisit(pages, measured);
    }
  } finally {
    await client.end();
  }
  return {
    requests: results,
    pages: pageRows(pages),
    minutes: minuteRows(results),
    totals: {
      requests: results.length,
      reads: sum(results, 'reads'),
      records: sum(results, 'records'),
      ms: sum(results, 'ms'),
    },
  };
}

function changedRequests(before, after) {
  const answers = new Map(after.requests.map((request) => [request.n, request.answer]));
  return before.requests
    .filter((request) => answers.get(request.n) !== request.answer)
    .map((request) => request.n);
}

function pageNumbers(before, after, page) {
  const find = (replay) => replay.pages.find((row) => row.page === page);
  const [was, now] = [find(before), find(after)];
  return {
    known: Boolean(was),
    numbers: {
      readsBefore: was?.reads ?? 0,
      readsAfter: now?.reads ?? 0,
      recordsBefore: was?.records ?? 0,
      recordsAfter: now?.records ?? 0,
    },
  };
}

const percent = (before, after) => `${Math.round((1 - after / before) * 100)}%`;

// The first rule that says no gives the reason; null means the change passes.
function refusal(page, totals, { minDrop, noise }, name) {
  const grew = (before, after) => after > before * (1 + noise);
  const dropped = (before, after) => after <= before * (1 - minDrop);
  if (!dropped(page.readsBefore, page.readsAfter) && !dropped(page.recordsBefore, page.recordsAfter)) {
    return `${name} reads went from ${page.readsBefore} to ${page.readsAfter} (${percent(page.readsBefore, page.readsAfter)} less), not enough.`;
  }
  if (grew(page.readsBefore, page.readsAfter) || grew(page.recordsBefore, page.recordsAfter)) {
    return `${name} dropped on one count but rose on the other.`;
  }
  if (grew(totals.readsBefore, totals.readsAfter)) {
    return `Total reads rose from ${totals.readsBefore} to ${totals.readsAfter}.`;
  }
  return null;
}

export function compare(before, after, { page, minDrop = cfg.minDrop, noise = cfg.noise } = {}) {
  const wrong = changedRequests(before, after);
  const { known, numbers } = pageNumbers(before, after, page);
  const totals = {
    readsBefore: before.totals.reads,
    readsAfter: after.totals.reads,
    recordsBefore: before.totals.records,
    recordsAfter: after.totals.records,
  };
  const summary = { sameAnswers: wrong.length === 0, changed: wrong.slice(0, CHANGED_LIMIT), page: numbers, totals };
  if (wrong.length > 0) {
    return { verdict: 'answers-changed', reason: `${wrong.length} answers are not the same as before.`, ...summary };
  }
  const why = known ? refusal(numbers, totals, { minDrop, noise }, page) : `The page "${page}" was not in the first replay.`;
  if (why) return { verdict: 'not-faster', reason: why, ...summary };
  const reason = `${page} reads went from ${numbers.readsBefore} to ${numbers.readsAfter} and every answer is the same.`;
  return { verdict: 'faster', reason, ...summary };
}
