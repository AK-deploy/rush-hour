import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  changedFiles,
  closePr,
  commitAll,
  makeWorktree,
  mergePr,
  openPr,
  prState,
  pushBranch,
  removeWorktree,
  saveToMain,
  syncMain,
} from '../src/github.mjs';

const cfgBase = { repo: 'owner/repo', ghUser: 'bot' };

// A fake exec: `answers` maps "program arg arg" prefixes to a string, an Error, or a function.
async function setup(answers = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crew-gh-'));
  const root = path.join(dir, 'main');
  const calls = [];
  const exec = async (file, args, options = {}) => {
    const line = [file, ...args].join(' ');
    calls.push({ line, file, args, options });
    const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
    let answer = key === undefined ? '' : answers[key];
    if (typeof answer === 'function') answer = await answer({ args, options });
    if (answer instanceof Error) throw answer;
    return { stdout: answer, stderr: '' };
  };
  const deps = { exec, root, env: { PATH: '/bin' }, cfg: { ...cfgBase, stateDir: path.join(dir, 'state') } };
  return { dir, root, calls, deps };
}

const lineStarts = (calls, prefix) => calls.filter((call) => call.line.startsWith(prefix));
const TOKEN_ASK = { 'gh auth token': 'secret-token\n' };

test('makeWorktree fetches, adds a new branch from origin/main and links node_modules', async () => {
  const { dir, root, calls, deps } = await setup({
    'git rev-parse --verify': new Error('no such branch'),
    'git rev-parse --git-path': '.git-fake/info/exclude',
    'git worktree add': async ({ args }) => fs.mkdir(path.join(args[4], 'app'), { recursive: true }),
  });
  const out = await makeWorktree({ branch: 'rush/h1-articles' }, deps);

  const wt = path.join(dir, 'state', 'worktrees', 'rush', 'h1-articles');
  assert.deepEqual(out, { dir: wt, appDir: path.join(wt, 'app') });
  assert.equal(calls[0].line, 'git fetch origin');
  assert.equal(lineStarts(calls, 'git worktree add -b rush/h1-articles').length, 1);
  assert.ok(calls.at(-1).line.startsWith('git rev-parse --git-path'));
  assert.equal(await fs.readlink(path.join(wt, 'app', 'node_modules')), path.join(root, 'app', 'node_modules'));
  assert.equal(await fs.readFile(path.join(wt, '.git-fake', 'info', 'exclude'), 'utf8'), 'node_modules\n');
});

test('makeWorktree reuses a folder and a branch left by a killed run', async () => {
  const { dir, calls, deps } = await setup({ 'git rev-parse --git-path': 'exclude-file' });
  const wt = path.join(dir, 'state', 'worktrees', 'b1');
  await fs.mkdir(path.join(wt, 'app', 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(wt, 'exclude-file'), 'dist\nnode_modules\n');

  await makeWorktree({ branch: 'b1' }, deps);
  assert.equal(lineStarts(calls, 'git worktree').length, 0);
  assert.equal(await fs.readFile(path.join(wt, 'exclude-file'), 'utf8'), 'dist\nnode_modules\n');
});

test('makeWorktree checks out an existing branch when only the folder is gone', async () => {
  const { calls, deps } = await setup({
    'git rev-parse --git-path': 'exclude-file',
    'git worktree add': async ({ args }) => fs.mkdir(path.join(args[2], 'app'), { recursive: true }),
  });
  await makeWorktree({ branch: 'b2' }, deps);
  const add = lineStarts(calls, 'git worktree add')[0];
  assert.deepEqual(add.args.slice(0, 2), ['worktree', 'add']);
  assert.equal(add.args[3], 'b2');
  assert.ok(!add.args.includes('-b'));
});

test('makeWorktree appends to an exclude file with no final newline', async () => {
  const { dir, deps } = await setup({ 'git rev-parse --git-path': 'exclude-file' });
  const wt = path.join(dir, 'state', 'worktrees', 'b3');
  await fs.mkdir(path.join(wt, 'app'), { recursive: true });
  await fs.writeFile(path.join(wt, 'exclude-file'), 'dist');
  await makeWorktree({ branch: 'b3' }, deps);
  assert.equal(await fs.readFile(path.join(wt, 'exclude-file'), 'utf8'), 'dist\nnode_modules\n');
});

test('removeWorktree removes the folder and the branch, and is fine when already gone', async () => {
  const { dir, calls, deps } = await setup({ 'git worktree remove': new Error('not a worktree'), 'git branch': new Error('no branch') });
  const wt = path.join(dir, 'state', 'worktrees', 'b4');
  await fs.mkdir(wt, { recursive: true });

  await removeWorktree({ branch: 'b4' }, deps);
  await removeWorktree({ branch: 'b4' }, deps);
  await assert.rejects(fs.stat(wt));
  assert.equal(lineStarts(calls, 'git branch -D b4').length, 2);
});

test('commitAll commits when there is something to commit', async () => {
  const { calls, deps } = await setup({ 'git status': ' M app/src/a.ts\n', 'git rev-parse HEAD': 'abc123\n' });
  assert.deepEqual(await commitAll({ cwd: '/w', message: 'fix' }, deps), { committed: true, sha: 'abc123' });
  assert.deepEqual(calls[0].args, ['add', '-A']);
  assert.equal(calls[0].options.cwd, '/w');
  assert.equal(lineStarts(calls, 'git commit -m fix').length, 1);
});

test('commitAll reports nothing to commit', async () => {
  const { calls, deps } = await setup({ 'git status': '', 'git rev-parse HEAD': 'abc123' });
  assert.deepEqual(await commitAll({ cwd: '/w', message: 'fix' }, deps), { committed: false, sha: 'abc123' });
  assert.equal(lineStarts(calls, 'git commit').length, 0);
});

test('changedFiles joins committed, edited and new files without repeats', async () => {
  const { calls, deps } = await setup({
    'git merge-base HEAD origin/main': 'base123\n',
    'git -c core.quotepath=off diff': 'app/src/b.ts\napp/src/a.ts\n',
    'git -c core.quotepath=off ls-files': 'app/src/a.ts\napp/src/new.ts\n',
  });
  assert.deepEqual(await changedFiles({ cwd: '/w' }, deps), ['app/src/a.ts', 'app/src/b.ts', 'app/src/new.ts']);
  // Against the merge base, never the moving tip of origin/main.
  assert.deepEqual(calls[0].args, ['merge-base', 'HEAD', 'origin/main']);
  const diff = lineStarts(calls, 'git -c core.quotepath=off diff')[0];
  assert.equal(diff.args.at(-1), 'base123');
  assert.ok(!diff.args.includes('origin/main'));
});

test('changedFiles is empty when nothing differs', async () => {
  const { deps } = await setup();
  assert.deepEqual(await changedFiles({ cwd: '/w' }, deps), []);
});

test('pushBranch uses --force-with-lease', async () => {
  const { calls, deps } = await setup();
  await pushBranch({ cwd: '/w', branch: 'b5' }, deps);
  assert.equal(calls[0].line, 'git push --force-with-lease -u origin b5');
  assert.equal(calls[0].options.cwd, '/w');
});

test('openPr returns an existing pull request, open or closed, and opens nothing', async () => {
  const listed = JSON.stringify([{ number: 9, url: 'https://github.com/o/r/pull/9', state: 'CLOSED' }]);
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr list': listed });
  const out = await openPr({ branch: 'b6', title: 't', body: 'b' }, deps);
  assert.deepEqual(out, { number: 9, url: 'https://github.com/o/r/pull/9' });
  assert.equal(lineStarts(calls, 'gh pr create').length, 0);
  const list = lineStarts(calls, 'gh pr list')[0];
  assert.ok(list.line.includes('--head b6 --state all --json number,url,state'));
  assert.ok(list.line.endsWith('--repo owner/repo'));
});

test('openPr creates a pull request when there is none', async () => {
  const { calls, deps } = await setup({
    ...TOKEN_ASK,
    'gh pr list': '[]',
    'gh pr create': 'https://github.com/o/r/pull/12\n',
  });
  const out = await openPr({ branch: 'b7', title: 'Title', body: 'Body' }, deps);
  assert.deepEqual(out, { number: 12, url: 'https://github.com/o/r/pull/12' });
  const create = lineStarts(calls, 'gh pr create')[0];
  assert.deepEqual(create.args.slice(0, 9), ['pr', 'create', '--head', 'b7', '--base', 'main', '--title', 'Title', '--body']);
});

test('openPr throws when gh prints no address', async () => {
  const { deps } = await setup({ ...TOKEN_ASK, 'gh pr list': '', 'gh pr create': 'oops' });
  await assert.rejects(openPr({ branch: 'b8', title: 't', body: 'b' }, deps), /pull request address/);
});

test('gh calls get GH_TOKEN, asked once, and never put it on the command line', async () => {
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr view': '{"state":"OPEN"}' });
  assert.equal(await prState({ number: 1 }, deps), 'OPEN');
  assert.equal(await prState({ number: 2 }, deps), 'OPEN');

  assert.equal(lineStarts(calls, 'gh auth token --user bot').length, 1);
  const views = lineStarts(calls, 'gh pr view');
  assert.equal(views[0].options.env.GH_TOKEN, 'secret-token');
  assert.equal(views[0].options.env.PATH, '/bin');
  assert.ok(calls.every((call) => !call.line.includes('secret-token')));
});

test('a failed token lookup is asked again next time', async () => {
  let attempts = 0;
  const { deps } = await setup({
    'gh auth token': () => {
      attempts += 1;
      return attempts === 1 ? new Error('not logged in') : 'tok';
    },
    'gh pr view': '{"state":"MERGED"}',
  });
  await assert.rejects(prState({ number: 1 }, deps), /not logged in/);
  assert.equal(await prState({ number: 1 }, deps), 'MERGED');
});

test('mergePr squash-merges an open pull request', async () => {
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr view': '{"state":"OPEN"}' });
  assert.deepEqual(await mergePr({ number: 5 }, deps), { merged: true, already: false });
  assert.equal(lineStarts(calls, 'gh pr merge 5 --squash --delete-branch').length, 1);
});

test('mergePr on a merged pull request does nothing', async () => {
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr view': '{"state":"MERGED"}' });
  assert.deepEqual(await mergePr({ number: 5 }, deps), { merged: true, already: true });
  assert.equal(lineStarts(calls, 'gh pr merge').length, 0);
});

test('mergePr counts a merge that only failed to delete the local branch', async () => {
  const states = ['OPEN', 'MERGED'];
  const { deps } = await setup({
    ...TOKEN_ASK,
    'gh pr view': () => JSON.stringify({ state: states.shift() }),
    'gh pr merge': new Error('cannot delete branch'),
  });
  assert.deepEqual(await mergePr({ number: 5 }, deps), { merged: true, already: false });
});

test('mergePr throws when the merge really failed', async () => {
  const { deps } = await setup({
    ...TOKEN_ASK,
    'gh pr view': '{"state":"OPEN"}',
    'gh pr merge': new Error('checks failing'),
  });
  await assert.rejects(mergePr({ number: 5 }, deps), /checks failing/);
});

test('closePr comments and closes an open pull request', async () => {
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr view': '{"state":"OPEN"}' });
  assert.deepEqual(await closePr({ number: 6, comment: 'not faster' }, deps), { closed: true, already: false });
  const close = lineStarts(calls, 'gh pr close')[0];
  assert.deepEqual(close.args.slice(0, 5), ['pr', 'close', '6', '--comment', 'not faster']);
});

test('closePr on a closed pull request is not an error', async () => {
  const { calls, deps } = await setup({ ...TOKEN_ASK, 'gh pr view': '{"state":"CLOSED"}' });
  assert.deepEqual(await closePr({ number: 6, comment: 'x' }, deps), { closed: true, already: true });
  assert.equal(lineStarts(calls, 'gh pr close').length, 0);
});

test('syncMain fast-forwards the main checkout', async () => {
  const { root, calls, deps } = await setup();
  await syncMain(deps);
  assert.equal(calls[0].line, 'git pull --ff-only origin main');
  assert.equal(calls[0].options.cwd, root);
});

test('saveToMain stages, commits and pushes just the named files', async () => {
  const { calls, deps } = await setup({
    'git diff --cached': 'runs/night-shift.log\n',
    'git rev-parse HEAD': 'def456\n',
  });
  const files = ['runs/night-shift.log', 'docs/data.json'];
  assert.deepEqual(await saveToMain({ files, message: 'night' }, deps), { saved: true, sha: 'def456' });
  assert.equal(calls[0].line, 'git add -- runs/night-shift.log docs/data.json');
  assert.equal(lineStarts(calls, 'git commit -m night -- runs/night-shift.log docs/data.json').length, 1);
  assert.equal(lineStarts(calls, 'git push origin main').length, 1);
  assert.equal(lineStarts(calls, 'git pull').length, 0);
});

test('saveToMain with nothing to commit saves nothing', async () => {
  const { calls, deps } = await setup({ 'git diff --cached': '' });
  assert.deepEqual(await saveToMain({ files: ['a'], message: 'm' }, deps), { saved: false });
  assert.equal(lineStarts(calls, 'git commit').length, 0);
});

test('saveToMain rebases and pushes once more when the push is refused', async () => {
  let pushes = 0;
  const { calls, deps } = await setup({
    'git diff --cached': 'a\n',
    'git push': () => {
      pushes += 1;
      return pushes === 1 ? new Error('rejected') : '';
    },
    'git rev-parse HEAD': 'sha',
  });
  assert.equal((await saveToMain({ files: ['a'], message: 'm' }, deps)).saved, true);
  assert.equal(pushes, 2);
  assert.equal(lineStarts(calls, 'git pull --rebase origin main').length, 1);
});

test('saveToMain throws when the second push is refused too', async () => {
  const { deps } = await setup({ 'git diff --cached': 'a\n', 'git push': new Error('still rejected') });
  await assert.rejects(saveToMain({ files: ['a'], message: 'm' }, deps), /still rejected/);
});
