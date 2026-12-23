import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { cfg } from '../src/config.mjs';
import { canonical, compare, loadHour, replayHour, tokenFor } from '../src/replay.mjs';

let dir;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'replay-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('loadHour', () => {
  it('reads the requests of an existing file', async () => {
    const file = path.join(dir, 'hour-1.json');
    await fs.writeFile(file, JSON.stringify({ seed: 1, requests: [{ n: 1 }] }));
    const exec = async () => assert.fail('must not make a new hour');
    assert.deepEqual(await loadHour(1, { hourFile: () => file, exec }), [{ n: 1 }]);
  });

  it('makes and saves the hour when the file is missing', async () => {
    const file = path.join(dir, 'sub', 'hour-7.json');
    const seen = [];
    const exec = async (bin, args, options) => {
      seen.push({ bin, args, cwd: options.cwd });
      return { stdout: JSON.stringify({ seed: 7, requests: [{ n: 1 }, { n: 2 }] }) };
    };
    const requests = await loadHour(7, { hourFile: () => file, exec });
    assert.equal(requests.length, 2);
    assert.deepEqual(seen[0].args, ['replay/make-hour.mjs', '7']);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).seed, 7);
  });

  it('passes on errors other than a missing file', async () => {
    await assert.rejects(loadHour(1, { hourFile: () => dir }), /EISDIR/);
  });
});

describe('tokenFor', () => {
  it('signs an HS256 token with the user id', () => {
    const [head, body, signature] = tokenFor(42).split('.');
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'HS256', typ: 'JWT' });
    assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url')), { user: { id: 42 } });
    const expected = createHmac('sha256', cfg.jwtSecret).update(`${head}.${body}`).digest('base64url');
    assert.equal(signature, expected);
  });
});

describe('canonical', () => {
  it('sorts keys at every level', () => {
    assert.equal(canonical('{"b":1,"a":{"d":[{"z":1,"y":2}],"c":null}}'), '{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}');
  });

  it('sorts a top-level comments array by id', () => {
    const body = JSON.stringify({ comments: [{ id: 3 }, { id: 1 }, { id: 2 }] });
    assert.equal(canonical(body), '{"comments":[{"id":1},{"id":2},{"id":3}]}');
  });

  it('keeps the order of other arrays', () => {
    assert.equal(canonical('{"tags":["b","a"]}'), '{"tags":["b","a"]}');
  });

  it('gives the same text for the same comments in any order', () => {
    const a = canonical('{"comments":[{"id":2,"body":"x"},{"id":1,"body":"y"}]}');
    const b = canonical('{"comments":[{"body":"y","id":1},{"body":"x","id":2}]}');
    assert.equal(a, b);
  });

  it('returns text that is not JSON as it is', () => {
    assert.equal(canonical('<html>nope</html>'), '<html>nope</html>');
  });

  it('copes with null and plain values', () => {
    assert.equal(canonical('null'), 'null');
    assert.equal(canonical('5'), '5');
  });
});

// A fake database: one list of statements per request, handed out in order.
function fakeDb(statementsPerRequest) {
  const queries = [];
  let turn = -1;
  const client = {
    queries,
    ended: false,
    async query(sql, params) {
      queries.push(sql.trim().split('\n')[0]);
      if (sql.includes('pg_stat_statements_reset')) {
        turn += 1;
        return { rows: [] };
      }
      assert.deepEqual(params, ['rushhour']);
      return { rows: statementsPerRequest[turn] ?? [] };
    },
    async end() {
      this.ended = true;
    },
  };
  return client;
}

const statement = (text, reads, rows, calls = 1) => ({ text, reads: String(reads), rows: String(rows), calls: String(calls) });

describe('replayHour', () => {
  const requests = [
    { n: 1, minute: 0, page: 'Article list', path: '/api/articles', as: null },
    { n: 2, minute: 0, page: 'Article list', path: '/api/articles?offset=10', as: 5 },
    { n: 3, minute: 59, page: 'Tags', path: '/api/tags', as: null },
  ];

  function setup() {
    const client = fakeDb([
      [statement('SELECT a FROM articles', 100, 10), statement('SELECT b FROM tags', 20, 2)],
      [statement('SELECT a FROM articles', 150, 10, 2)],
      [statement('SELECT t FROM tags', 5, 3)],
    ]);
    const fetched = [];
    const fetchFake = async (url, options) => {
      fetched.push({ url, auth: options.headers.Authorization });
      return { status: 200, text: async () => '{"b":1,"a":2}' };
    };
    let tick = 0;
    const now = () => {
      tick += 5;
      return tick;
    };
    return { client, fetched, deps: { connect: async () => client, fetch: fetchFake, now } };
  }

  it('measures every request, one at a time, in order', async () => {
    const { client, fetched, deps } = setup();
    const result = await replayHour({ baseUrl: 'http://app', db: 'rushhour', requests }, deps);

    assert.deepEqual(fetched.map((f) => f.url), [
      'http://app/api/articles',
      'http://app/api/articles?offset=10',
      'http://app/api/tags',
    ]);
    assert.equal(fetched[0].auth, undefined);
    assert.match(fetched[1].auth, /^Token [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.deepEqual(client.queries.filter((q) => q.startsWith('SELECT pg_stat')).length, 3);
    assert.ok(client.ended);

    assert.equal(result.requests[0].reads, 120);
    assert.equal(result.requests[0].records, 12);
    assert.equal(result.requests[0].status, 200);
    assert.equal(result.requests[0].ms, 5);
    assert.match(result.requests[0].answer, /^[0-9a-f]{64}$/);
    assert.equal(result.requests[0].answer, result.requests[1].answer);
  });

  it('groups by page, most reads first, with the top statement', async () => {
    const { deps } = setup();
    const result = await replayHour({ baseUrl: 'http://app', db: 'rushhour', requests }, deps);
    const [first, second] = result.pages;
    assert.equal(first.page, 'Article list');
    assert.equal(first.visits, 2);
    assert.equal(first.reads, 270);
    assert.equal(first.records, 22);
    assert.equal(first.readsPerVisit, 135);
    assert.deepEqual(first.topQuery, { text: 'SELECT a FROM articles', reads: 250, calls: 3 });
    assert.equal(second.page, 'Tags');
    assert.equal(second.topQuery.text, 'SELECT t FROM tags');
  });

  it('adds up minutes and totals', async () => {
    const { deps } = setup();
    const result = await replayHour({ baseUrl: 'http://app', db: 'rushhour', requests }, deps);
    assert.equal(result.minutes.length, 60);
    assert.deepEqual(result.minutes[0], { minute: 0, reads: 270, records: 22 });
    assert.deepEqual(result.minutes[59], { minute: 59, reads: 5, records: 3 });
    assert.deepEqual(result.minutes[30], { minute: 30, reads: 0, records: 0 });
    assert.deepEqual(result.totals, { requests: 3, reads: 275, records: 25, ms: 15 });
  });

  it('cuts the top statement to 600 characters', async () => {
    const long = `SELECT ${'x'.repeat(900)}`;
    const client = fakeDb([[statement(long, 9, 1)]]);
    const deps = { connect: async () => client, fetch: async () => ({ status: 200, text: async () => '[]' }) };
    const result = await replayHour({ baseUrl: 'http://app', db: 'rushhour', requests: [requests[0]] }, deps);
    assert.equal(result.pages[0].topQuery.text.length, 600);
  });

  it('records a refused connection as status 0 and carries on', async () => {
    const client = fakeDb([]);
    const deps = {
      connect: async () => client,
      fetch: async () => {
        throw new Error('connection refused');
      },
    };
    const result = await replayHour({ baseUrl: 'http://app', db: 'rushhour', requests: [requests[0]] }, deps);
    assert.equal(result.requests[0].status, 0);
    assert.equal(result.requests[0].reads, 0);
    assert.deepEqual(result.pages[0].topQuery, { text: '', reads: 0, calls: 0 });
  });

  it('closes the connection when the database fails', async () => {
    const client = fakeDb([]);
    client.query = async () => {
      throw new Error('db down');
    };
    const deps = { connect: async () => client, fetch: async () => ({ status: 200, text: async () => '' }) };
    await assert.rejects(replayHour({ baseUrl: 'http://app', db: 'rushhour', requests }, deps), /db down/);
    assert.ok(client.ended);
  });
});

function replay({ page, reads, records, totalReads = reads, totalRecords = records, answers = ['a', 'b'] }) {
  return {
    requests: answers.map((answer, i) => ({ n: i + 1, answer })),
    pages: [{ page, visits: 2, reads, records }],
    totals: { reads: totalReads, records: totalRecords },
  };
}

describe('compare', () => {
  const before = replay({ page: 'Article list', reads: 1000, records: 400 });

  it('is faster when reads halve and answers match', () => {
    const result = compare(before, replay({ page: 'Article list', reads: 500, records: 400 }), { page: 'Article list' });
    assert.equal(result.verdict, 'faster');
    assert.equal(result.sameAnswers, true);
    assert.deepEqual(result.changed, []);
    assert.deepEqual(result.page, { readsBefore: 1000, readsAfter: 500, recordsBefore: 400, recordsAfter: 400 });
    assert.deepEqual(result.totals, { readsBefore: 1000, readsAfter: 500, recordsBefore: 400, recordsAfter: 400 });
    assert.match(result.reason, /1000 to 500/);
  });

  it('is faster when only the records halve', () => {
    const after = replay({ page: 'Article list', reads: 1000, records: 200 });
    assert.equal(compare(before, after, { page: 'Article list' }).verdict, 'faster');
  });

  it('puts different answers first, even when the page got faster', () => {
    const after = replay({ page: 'Article list', reads: 10, records: 1, answers: ['a', 'x'] });
    const result = compare(before, after, { page: 'Article list' });
    assert.equal(result.verdict, 'answers-changed');
    assert.equal(result.sameAnswers, false);
    assert.deepEqual(result.changed, [2]);
  });

  it('counts a missing answer as changed and lists at most ten', () => {
    const many = Array.from({ length: 15 }, (_, i) => `a${i}`);
    const wide = replay({ page: 'Tags', reads: 10, records: 10, answers: many });
    const gone = replay({ page: 'Tags', reads: 5, records: 5, answers: [] });
    const result = compare(wide, gone, { page: 'Tags' });
    assert.equal(result.verdict, 'answers-changed');
    assert.equal(result.changed.length, 10);
    assert.equal(result.changed[0], 1);
  });

  it('is not faster when the drop is too small', () => {
    const after = replay({ page: 'Article list', reads: 600, records: 300 });
    const result = compare(before, after, { page: 'Article list' });
    assert.equal(result.verdict, 'not-faster');
    assert.match(result.reason, /not enough/);
  });

  it('honours a custom minDrop', () => {
    const after = replay({ page: 'Article list', reads: 600, records: 400 });
    assert.equal(compare(before, after, { page: 'Article list', minDrop: 0.3 }).verdict, 'faster');
  });

  it('is not faster when the other count rises past the noise', () => {
    const after = replay({ page: 'Article list', reads: 400, records: 500 });
    const result = compare(before, after, { page: 'Article list' });
    assert.equal(result.verdict, 'not-faster');
    assert.match(result.reason, /rose on the other/);
  });

  it('allows a rise within the noise', () => {
    const after = replay({ page: 'Article list', reads: 400, records: 405 });
    assert.equal(compare(before, after, { page: 'Article list' }).verdict, 'faster');
  });

  it('is not faster when total reads rise', () => {
    const after = replay({ page: 'Article list', reads: 400, records: 400, totalReads: 1200 });
    const mixed = { ...before, totals: { reads: 1000, records: 400 } };
    const result = compare(mixed, after, { page: 'Article list' });
    assert.equal(result.verdict, 'not-faster');
    assert.match(result.reason, /Total reads rose from 1000 to 1200/);
  });

  it('is not faster when the page is not in the first replay', () => {
    const result = compare(before, before, { page: 'Nowhere' });
    assert.equal(result.verdict, 'not-faster');
    assert.match(result.reason, /Nowhere/);
  });
});
