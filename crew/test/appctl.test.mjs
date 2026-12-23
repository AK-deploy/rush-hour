import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { buildApp, cloneDatabase, dropDatabase, migrate, startApp } from '../src/appctl.mjs';

let clock;
let stateDir;
const fakeTime = () => ({
  now: () => clock,
  sleep: async (ms) => {
    clock += ms;
  },
});

beforeEach(async () => {
  clock = 0;
  stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'appctl-'));
});

afterEach(async () => {
  await fs.rm(stateDir, { recursive: true, force: true });
});

function fakeClient(rows = []) {
  const calls = [];
  return {
    calls,
    ended: false,
    async query(sql, params) {
      calls.push({ sql: sql.trim(), params });
      return { rows };
    },
    async end() {
      this.ended = true;
    },
  };
}

function fakeChild({ exitOnKill = true } = {}) {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stderr = new EventEmitter();
  child.signals = [];
  child.kill = (signal) => {
    child.signals.push(signal);
    if (exitOnKill) child.emit('exit', 0);
  };
  return child;
}

describe('buildApp', () => {
  it('runs esbuild inside the app folder', async () => {
    const seen = [];
    const exec = async (file, args, options) => {
      seen.push({ file, args, cwd: options.cwd });
      return { stdout: '', stderr: '' };
    };
    await buildApp('/some/app', { exec });
    assert.equal(seen[0].file, 'npx');
    assert.equal(seen[0].cwd, '/some/app');
    assert.deepEqual(seen[0].args.slice(0, 3), ['esbuild', 'src/main.ts', '--bundle']);
    assert.ok(seen[0].args.includes('--external:@prisma/client'));
  });

  it('throws an error carrying stderr', async () => {
    const exec = async () => {
      throw Object.assign(new Error('Command failed'), { stderr: 'syntax error on line 3' });
    };
    await assert.rejects(buildApp('/some/app', { exec }), /syntax error on line 3/);
  });

  it('falls back to the error message when the program said nothing', async () => {
    const exec = async () => {
      throw new Error('spawn npx ENOENT');
    };
    await assert.rejects(buildApp('/some/app', { exec }), /ENOENT/);
  });
});

describe('startApp', () => {
  const options = () => ({ appDir: '/some/app', port: 3911, databaseUrl: 'postgresql://x/y' });

  it('starts the app, waits for a 200 and stops it', async () => {
    const child = fakeChild();
    let spawned;
    let answers = 0;
    const deps = {
      ...fakeTime(),
      stateDir,
      kill: () => {
        throw new Error('no such process');
      },
      spawn: (file, args, opts) => {
        spawned = { file, args, env: opts.env, cwd: opts.cwd };
        return child;
      },
      fetch: async () => {
        answers += 1;
        return { status: answers < 3 ? 503 : 200 };
      },
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.equal(app.baseUrl, 'http://127.0.0.1:3911');
    assert.equal(app.pid, 4242);
    assert.deepEqual(spawned.args, ['dist/main.js']);
    assert.equal(spawned.env.PORT, '3911');
    assert.equal(spawned.env.DATABASE_URL, 'postgresql://x/y');
    assert.ok(spawned.env.JWT_SECRET);
    assert.equal(await fs.readFile(path.join(stateDir, 'app-3911.pid'), 'utf8'), '4242');

    await app.stop();
    assert.deepEqual(child.signals, ['SIGTERM']);
    await assert.rejects(fs.access(path.join(stateDir, 'app-3911.pid')));
  });

  it('retries when the first requests are refused', async () => {
    let tries = 0;
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => fakeChild(),
      fetch: async () => {
        tries += 1;
        if (tries < 3) throw new Error('connection refused');
        return { status: 200 };
      },
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.equal(tries, 3);
    await app.stop();
  });

  it('gives up after 30 seconds and ends the process', async () => {
    const child = fakeChild();
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => child,
      fetch: async () => ({ status: 500 }),
      portAnswers: async () => false,
    };
    const failing = startApp(options(), deps);
    await assert.rejects(failing, /did not answer on port 3911/);
    assert.ok(clock >= 30_000);
    assert.deepEqual(child.signals, ['SIGTERM']);
  });

  it('reports stderr when the app dies while starting', async () => {
    const child = fakeChild();
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => {
        queueMicrotask(() => {
          child.stderr.emit('data', 'Cannot find module');
          child.emit('exit', 1);
        });
        return child;
      },
      fetch: async () => ({ status: 500 }),
      portAnswers: async () => false,
    };
    await assert.rejects(startApp(options(), deps), /stopped before it answered on port 3911: Cannot find module/);
  });

  it('does not trust another program that answers while the child has already exited', async () => {
    const child = fakeChild();
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => {
        child.stdout = new EventEmitter();
        queueMicrotask(() => {
          child.stdout.emit('data', 'line one\nEADDRINUSE :::3911\n');
          child.emit('exit', 1);
        });
        return child;
      },
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    await assert.rejects(startApp(options(), deps), /stopped before it answered[^]*EADDRINUSE/);
  });

  it('refuses to start when another program already answers on the port', async () => {
    let spawned = false;
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => {
        spawned = true;
        return fakeChild();
      },
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => true,
    };
    await assert.rejects(startApp(options(), deps), /port 3911 is in use by another program/);
    assert.equal(spawned, false);
    await assert.rejects(fs.access(path.join(stateDir, 'app-3911.pid')));
  });

  it('kills a process that did not stop with SIGTERM', async () => {
    const child = fakeChild({ exitOnKill: false });
    child.kill = (signal) => {
      child.signals.push(signal);
      if (signal === 'SIGKILL') child.emit('exit', null);
    };
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => child,
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    await app.stop();
    assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  });

  it('ends an app left behind by a killed run', async () => {
    await fs.writeFile(path.join(stateDir, 'app-3911.pid'), '777');
    const alive = new Set([777]);
    const signals = [];
    const kill = (pid, signal) => {
      if (!alive.has(pid)) throw new Error('no such process');
      if (signal === 'SIGTERM') {
        signals.push(signal);
        alive.delete(pid);
      }
    };
    const exec = async () => ({ stdout: 'node dist/main.js\n', stderr: '' });
    const deps = {
      ...fakeTime(),
      stateDir,
      kill,
      exec,
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.deepEqual(signals, ['SIGTERM']);
    await app.stop();
  });

  it('leaves alone a live process that is not our app', async () => {
    await fs.writeFile(path.join(stateDir, 'app-3911.pid'), '778');
    const signals = [];
    const deps = {
      ...fakeTime(),
      stateDir,
      kill: (pid, signal) => signals.push(signal),
      exec: async () => ({ stdout: '/usr/bin/vim notes.txt\n', stderr: '' }),
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.deepEqual(signals, [0]);
    await app.stop();
  });

  it('forces a stale process that ignores SIGTERM', async () => {
    await fs.writeFile(path.join(stateDir, 'app-3911.pid'), '779');
    const signals = [];
    const deps = {
      ...fakeTime(),
      stateDir,
      kill: (pid, signal) => signals.push(signal),
      exec: async () => ({ stdout: 'node dist/main.js\n', stderr: '' }),
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.ok(signals.includes('SIGKILL'));
    await app.stop();
  });

  it('ignores a pid file whose process is gone', async () => {
    await fs.writeFile(path.join(stateDir, 'app-3911.pid'), '780');
    const deps = {
      ...fakeTime(),
      stateDir,
      kill: () => {
        throw new Error('no such process');
      },
      exec: async () => {
        throw new Error('must not be asked');
      },
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    await app.stop();
  });

  it('treats a process that ps cannot see as not ours', async () => {
    await fs.writeFile(path.join(stateDir, 'app-3911.pid'), '781');
    const signals = [];
    const deps = {
      ...fakeTime(),
      stateDir,
      kill: (pid, signal) => signals.push(signal),
      exec: async () => {
        throw new Error('ps failed');
      },
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => false,
    };
    const app = await startApp(options(), deps);
    assert.deepEqual(signals, [0]);
    await app.stop();
  });

  it('waits until the port is free before stop resolves', async () => {
    let checks = 0;
    const deps = {
      ...fakeTime(),
      stateDir,
      spawn: () => fakeChild(),
      fetch: async () => ({ status: 200 }),
      portAnswers: async () => {
        checks += 1;
        return checks > 1 && checks < 4;
      },
    };
    const app = await startApp(options(), deps);
    await app.stop();
    assert.equal(checks, 4);
  });
});

describe('cloneDatabase', () => {
  it('ends sessions, drops the target and creates it from the template', async () => {
    const client = fakeClient();
    const urls = [];
    const connect = async (url) => {
      urls.push(url);
      return client;
    };
    await cloneDatabase({ from: 'rushhour', to: 'rushhour_candidate' }, { connect });
    assert.match(urls[0], /\/postgres$/);
    const sql = client.calls.map((call) => call.sql);
    assert.deepEqual(client.calls[0].params, ['rushhour']);
    assert.deepEqual(client.calls[1].params, ['rushhour_candidate']);
    assert.equal(sql[2], 'DROP DATABASE IF EXISTS "rushhour_candidate"');
    assert.equal(sql[3], 'CREATE DATABASE "rushhour_candidate" TEMPLATE "rushhour"');
    assert.ok(client.ended);
  });

  it('refuses names that could carry SQL', async () => {
    const connect = async () => {
      throw new Error('must not connect');
    };
    await assert.rejects(cloneDatabase({ from: 'a', to: 'b"; drop' }, { connect }), /bad database name/);
    await assert.rejects(cloneDatabase({ from: 'Rush', to: 'b' }, { connect }), /bad database name/);
  });

  it('closes the connection when a statement fails', async () => {
    const client = fakeClient();
    client.query = async () => {
      throw new Error('boom');
    };
    await assert.rejects(cloneDatabase({ from: 'a', to: 'b' }, { connect: async () => client }), /boom/);
    assert.ok(client.ended);
  });
});

describe('dropDatabase', () => {
  it('ends sessions and drops the database', async () => {
    const client = fakeClient();
    await dropDatabase('rushhour_candidate', { connect: async () => client });
    assert.deepEqual(client.calls[0].params, ['rushhour_candidate']);
    assert.equal(client.calls[1].sql, 'DROP DATABASE IF EXISTS "rushhour_candidate"');
  });

  it('refuses a bad name', async () => {
    await assert.rejects(dropDatabase('x-y', {}), /bad database name/);
  });
});

describe('migrate', () => {
  it('drops invalid indexes, then runs prisma with DATABASE_URL', async () => {
    const client = fakeClient([{ schema: 'public', name: 'idx_"odd' }]);
    const seen = [];
    const exec = async (file, args, options) => {
      seen.push({ file, args, cwd: options.cwd, url: options.env.DATABASE_URL });
      return { stdout: '', stderr: '' };
    };
    const result = await migrate(
      { appDir: '/some/app', databaseUrl: 'postgresql://x/rushhour' },
      { connect: async () => client, exec },
    );
    assert.deepEqual(result, { droppedInvalid: ['idx_"odd'] });
    assert.equal(client.calls[1].sql, 'DROP INDEX IF EXISTS "public"."idx_""odd"');
    assert.ok(client.ended);
    assert.deepEqual(seen[0].args, ['prisma', 'migrate', 'deploy', '--schema', 'src/prisma/schema.prisma']);
    assert.equal(seen[0].cwd, '/some/app');
    assert.equal(seen[0].url, 'postgresql://x/rushhour');
  });

  it('reports nothing dropped when every index is fine', async () => {
    const exec = async () => ({ stdout: '', stderr: '' });
    const result = await migrate(
      { appDir: '/a', databaseUrl: 'postgresql://x/y' },
      { connect: async () => fakeClient(), exec },
    );
    assert.deepEqual(result, { droppedInvalid: [] });
  });

  it('throws what prisma said when it fails', async () => {
    const exec = async () => {
      throw Object.assign(new Error('failed'), { stdout: 'P3009 migrate found failed migrations' });
    };
    await assert.rejects(
      migrate({ appDir: '/a', databaseUrl: 'postgresql://x/y' }, { connect: async () => fakeClient(), exec }),
      /P3009/,
    );
  });
});
