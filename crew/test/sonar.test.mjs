import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gateFor, waitForGate } from '../src/sonar.mjs';

const cfg = { sonarHost: 'https://sonar.test', sonarProject: 'proj_key', gateWaitMinutes: 12 };

const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('gateFor asks the right URL and reports a pass', async () => {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    return reply(200, { projectStatus: { status: 'OK', conditions: [{ status: 'OK', metricKey: 'x' }] } });
  };
  const gate = await gateFor({ pr: 7 }, { cfg, fetch });
  assert.deepEqual(gate, { status: 'passed', conditions: [] });
  assert.equal(
    urls[0],
    'https://sonar.test/api/qualitygates/project_status?projectKey=proj_key&pullRequest=7',
  );
});

test('gateFor lists only the failing conditions', async () => {
  const body = {
    projectStatus: {
      status: 'ERROR',
      conditions: [
        { status: 'OK', metricKey: 'coverage', actualValue: '90', errorThreshold: '80' },
        { status: 'ERROR', metricKey: 'new_violations', actualValue: '3', errorThreshold: '0' },
      ],
    },
  };
  const gate = await gateFor({ pr: 1 }, { cfg, fetch: async () => reply(200, body) });
  assert.deepEqual(gate, {
    status: 'failed',
    conditions: [{ metric: 'new_violations', actual: '3', limit: '0' }],
  });
});

test('gateFor says none for a 404 and for status NONE', async () => {
  const missing = await gateFor({ pr: 1 }, { cfg, fetch: async () => reply(404, {}) });
  const none = await gateFor({ pr: 1 }, { cfg, fetch: async () => reply(200, { projectStatus: { status: 'NONE' } }) });
  const empty = await gateFor({ pr: 1 }, { cfg, fetch: async () => reply(200, {}) });
  for (const gate of [missing, none, empty]) assert.deepEqual(gate, { status: 'none', conditions: [] });
});

test('gateFor throws on a server error', async () => {
  await assert.rejects(gateFor({ pr: 1 }, { cfg, fetch: async () => reply(500, {}) }), /500/);
});

function clock() {
  let time = 0;
  const sleeps = [];
  return {
    sleeps,
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
  };
}

const sequence = (...answers) => {
  let i = 0;
  return async () => {
    const answer = answers[Math.min(i, answers.length - 1)];
    i += 1;
    if (answer instanceof Error) throw answer;
    return answer;
  };
};

const gateReply = (status) => reply(200, { projectStatus: { status } });

test('waitForGate polls until the gate answers', async () => {
  const { sleeps, now, sleep } = clock();
  const fetch = sequence(reply(404, {}), gateReply('NONE'), gateReply('OK'));
  const gate = await waitForGate({ pr: 3 }, { cfg, fetch, now, sleep });
  assert.equal(gate.status, 'passed');
  assert.deepEqual(sleeps, [20_000, 20_000]);
});

test('waitForGate returns a failure straight away', async () => {
  const { sleeps, now, sleep } = clock();
  const gate = await waitForGate({ pr: 3 }, { cfg, fetch: sequence(gateReply('ERROR')), now, sleep });
  assert.equal(gate.status, 'failed');
  assert.deepEqual(sleeps, []);
});

test('waitForGate gives up with no-answer when time is up', async () => {
  const { sleeps, now, sleep } = clock();
  const gate = await waitForGate({ pr: 3, minutes: 1, everySec: 30 }, { cfg, fetch: sequence(reply(404, {})), now, sleep });
  assert.deepEqual(gate, { status: 'no-answer', conditions: [] });
  assert.deepEqual(sleeps, [30_000, 30_000]);
});

test('waitForGate keeps waiting through a network error', async () => {
  const { now, sleep } = clock();
  const fetch = sequence(new Error('socket hang up'), gateReply('OK'));
  const gate = await waitForGate({ pr: 3 }, { cfg, fetch, now, sleep });
  assert.equal(gate.status, 'passed');
});

test('waitForGate uses the configured wait by default', async () => {
  const { sleeps, now, sleep } = clock();
  await waitForGate({ pr: 3 }, { cfg, fetch: sequence(reply(404, {})), now, sleep });
  assert.equal(sleeps.length, 36);
});
