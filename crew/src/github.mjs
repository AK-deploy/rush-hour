// Git and GitHub for the crew. Every call looks before it acts, because a kill can land anywhere.
import fs from 'node:fs/promises';
import path from 'node:path';
import { cfg as defaultCfg, ROOT } from './config.mjs';
import { execFileText } from './tirion.mjs';

// The token is asked for once per exec function and kept in memory only.
const tokens = new WeakMap();

function context(deps) {
  const exec = deps.exec ?? execFileText;
  return {
    config: deps.cfg ?? defaultCfg,
    root: deps.root ?? ROOT,
    exec,
    env: deps.env ?? process.env,
  };
}

async function git(ctx, args, cwd) {
  const { stdout } = await ctx.exec('git', args, { cwd });
  return stdout.trim();
}

function ghToken(ctx) {
  if (!tokens.has(ctx.exec)) {
    const asked = ctx.exec('gh', ['auth', 'token', '--user', ctx.config.ghUser], { env: ctx.env });
    tokens.set(ctx.exec, asked.then(({ stdout }) => stdout.trim()));
    // A failed lookup must not stay cached.
    asked.catch(() => tokens.delete(ctx.exec));
  }
  return tokens.get(ctx.exec);
}

async function gh(ctx, args) {
  const token = await ghToken(ctx);
  const { stdout } = await ctx.exec('gh', [...args, '--repo', ctx.config.repo], {
    cwd: ctx.root,
    env: { ...ctx.env, GH_TOKEN: token },
  });
  return stdout.trim();
}

async function exists(file) {
  try {
    await fs.lstat(file);
    return true;
  } catch {
    return false;
  }
}

async function succeeds(action) {
  try {
    await action();
    return true;
  } catch {
    return false;
  }
}

// ---- worktrees -------------------------------------------------------------------------------

const worktreeDir = (ctx, branch) => path.join(ctx.config.stateDir, 'worktrees', branch);

async function addWorktree(ctx, branch, dir) {
  await git(ctx, ['worktree', 'prune'], ctx.root);
  const branchExists = await succeeds(() =>
    git(ctx, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], ctx.root),
  );
  const args = branchExists
    ? ['worktree', 'add', dir, branch]
    : ['worktree', 'add', '-b', branch, dir, 'origin/main'];
  await git(ctx, args, ctx.root);
}

async function linkNodeModules(ctx, appDir) {
  const link = path.join(appDir, 'node_modules');
  if (await exists(link)) return;
  await fs.symlink(path.join(ctx.root, 'app', 'node_modules'), link, 'dir');
}

// The ignore rule "node_modules/" does not match a symlink, so the link is excluded by name,
// for this worktree only. Otherwise `git add -A` would commit it.
async function excludeNodeModules(ctx, dir) {
  const rel = await git(ctx, ['rev-parse', '--git-path', 'info/exclude'], dir);
  const file = path.resolve(dir, rel);
  const current = await fs.readFile(file, 'utf8').catch(() => '');
  if (current.split('\n').includes('node_modules')) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}node_modules\n`);
}

export async function makeWorktree({ branch }, deps = {}) {
  const ctx = context(deps);
  const dir = worktreeDir(ctx, branch);
  const appDir = path.join(dir, 'app');

  await git(ctx, ['fetch', 'origin'], ctx.root);
  if (!(await exists(dir))) await addWorktree(ctx, branch, dir);
  await linkNodeModules(ctx, appDir);
  await excludeNodeModules(ctx, dir);
  return { dir, appDir };
}

export async function removeWorktree({ branch }, deps = {}) {
  const ctx = context(deps);
  const dir = worktreeDir(ctx, branch);

  await succeeds(() => git(ctx, ['worktree', 'remove', '--force', dir], ctx.root));
  await fs.rm(dir, { recursive: true, force: true });
  await succeeds(() => git(ctx, ['worktree', 'prune'], ctx.root));
  await succeeds(() => git(ctx, ['branch', '-D', branch], ctx.root));
}

// ---- commits ---------------------------------------------------------------------------------

export async function commitAll({ cwd, message }, deps = {}) {
  const ctx = context(deps);
  await git(ctx, ['add', '-A'], cwd);
  const pending = await git(ctx, ['status', '--porcelain'], cwd);
  if (pending !== '') await git(ctx, ['commit', '-m', message], cwd);
  const sha = await git(ctx, ['rev-parse', 'HEAD'], cwd);
  return { committed: pending !== '', sha };
}

const lines = (text) => text.split('\n').filter((line) => line !== '');

export async function changedFiles({ cwd }, deps = {}) {
  const ctx = context(deps);
  // The tip of origin/main moves while the crew works; only the point where the branch left it is fixed.
  const base = await git(ctx, ['merge-base', 'HEAD', 'origin/main'], cwd);
  const tracked = await git(ctx, ['-c', 'core.quotepath=off', 'diff', '--name-only', base], cwd);
  const untracked = await git(ctx, ['-c', 'core.quotepath=off', 'ls-files', '--others', '--exclude-standard'], cwd);
  return [...new Set([...lines(tracked), ...lines(untracked)])].sort();
}

export async function pushBranch({ cwd, branch }, deps = {}) {
  const ctx = context(deps);
  await git(ctx, ['push', '--force-with-lease', '-u', 'origin', branch], cwd);
}

// ---- pull requests ---------------------------------------------------------------------------

const PR_NUMBER = /\/pull\/(\d+)/;

async function findPr(ctx, branch) {
  const out = await gh(ctx, ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,url,state']);
  const [first] = JSON.parse(out || '[]');
  return first ? { number: first.number, url: first.url } : null;
}

export async function openPr({ branch, title, body }, deps = {}) {
  const ctx = context(deps);
  const existing = await findPr(ctx, branch);
  if (existing) return existing;

  const url = await gh(ctx, ['pr', 'create', '--head', branch, '--base', 'main', '--title', title, '--body', body]);
  const match = PR_NUMBER.exec(url);
  if (!match) throw new Error(`gh pr create did not print a pull request address: ${url}`);
  return { number: Number(match[1]), url };
}

export async function prState({ number }, deps = {}) {
  const out = await gh(context(deps), ['pr', 'view', String(number), '--json', 'state']);
  return JSON.parse(out).state;
}

export async function mergePr({ number }, deps = {}) {
  const ctx = context(deps);
  if ((await prState({ number }, deps)) === 'MERGED') return { merged: true, already: true };

  try {
    await gh(ctx, ['pr', 'merge', String(number), '--squash', '--delete-branch']);
  } catch (err) {
    // gh can merge and then fail to delete the local branch that a worktree still holds.
    if ((await prState({ number }, deps)) !== 'MERGED') throw err;
  }
  return { merged: true, already: false };
}

export async function closePr({ number, comment }, deps = {}) {
  const ctx = context(deps);
  if ((await prState({ number }, deps)) !== 'OPEN') return { closed: true, already: true };
  await gh(ctx, ['pr', 'close', String(number), '--comment', comment]);
  return { closed: true, already: false };
}

// ---- main ------------------------------------------------------------------------------------

export async function syncMain(deps = {}) {
  const ctx = context(deps);
  await git(ctx, ['pull', '--ff-only', 'origin', 'main'], ctx.root);
}

async function pushMain(ctx) {
  if (await succeeds(() => git(ctx, ['push', 'origin', 'main'], ctx.root))) return;
  await git(ctx, ['pull', '--rebase', 'origin', 'main'], ctx.root);
  await git(ctx, ['push', 'origin', 'main'], ctx.root);
}

export async function saveToMain({ files, message }, deps = {}) {
  const ctx = context(deps);
  await git(ctx, ['add', '--', ...files], ctx.root);
  const staged = await git(ctx, ['diff', '--cached', '--name-only', '--', ...files], ctx.root);
  if (staged === '') return { saved: false };

  // Naming the files keeps anything else that happens to be staged out of this commit.
  await git(ctx, ['commit', '-m', message, '--', ...files], ctx.root);
  await pushMain(ctx);
  return { saved: true, sha: await git(ctx, ['rev-parse', 'HEAD'], ctx.root) };
}
