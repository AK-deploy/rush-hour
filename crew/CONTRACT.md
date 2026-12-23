# Rush Hour crew: the build brief

Rush Hour is a night crew. It replays an app's busiest hour on a copy filled with made-up data,
finds the page that makes the database do the most work, asks Tirion to fix it, and merges the fix
only if every answer is still the same and SonarQube passes it. It runs alone for hours and must
survive being killed at any moment.

This file is the agreement between the parts. Three sessions build the parts at the same time, so
**export exactly these names with exactly these shapes**, and touch only the files you are given.

## Ground rules for all code

- Plain JavaScript, ES modules (`.mjs`), Node 24. No TypeScript, no build step.
- Named exports only. Every function below is `async` unless it says otherwise.
- No new dependencies. Allowed: Node built-ins, `pg`, `@future-agi/omega-core`, `@future-agi/omega-sdk`.
- Run other programs with `execFile` or `spawn` and an argument list. Never build a shell string.
- Settings come from `crew/src/config.mjs` (`cfg`, `pgUrl(db)`, `ROOT`). It exists already; read it, do not change it.
- Tests use `node:test` and `node:assert/strict`, live in `crew/test/<name>.test.mjs`, and must not
  need the network, the database, Tirion, GitHub or SonarQube: every function that reaches outside
  takes an optional last argument `deps` with the things to fake (`{ exec, fetch, query, now, sleep }`).
  Aim for 85% line coverage of your own files. Run them with `cd crew && node --test test/`.
- Small functions, low nesting, no duplicated blocks, no unused variables, no `console.log` outside
  `night.mjs` and `log.mjs`. SonarQube checks this code with zero new issues allowed.
- Comments say why, in plain words.

## Part A: measuring (`replay.mjs`, `appctl.mjs`)

### `crew/src/appctl.mjs`

- `buildApp(appDir, deps?)` runs, inside `appDir`:
  `npx esbuild src/main.ts --bundle --platform=node --target=node20 --outfile=dist/main.js --external:@prisma/client --log-level=warning`.
  Throws an `Error` carrying stderr when it fails.
- `startApp({ appDir, port, databaseUrl }, deps?)` starts `node dist/main.js` with env
  `PORT`, `DATABASE_URL`, `JWT_SECRET=cfg.jwtSecret`, waits until `GET http://127.0.0.1:<port>/`
  answers 200 (give up after 30 s), and returns `{ pid, port, baseUrl, stop }` where `stop()` ends
  the process and resolves once the port is free. It writes `<cfg.stateDir>/app-<port>.pid`; if that
  file names a live process from an earlier, killed run, it ends that process first.
- `cloneDatabase({ from, to }, deps?)` connects to the `postgres` database, ends other sessions on
  `from` and `to`, runs `DROP DATABASE IF EXISTS "<to>"` then `CREATE DATABASE "<to>" TEMPLATE "<from>"`.
  Database names must match `/^[a-z_]+$/`, else throw.
- `dropDatabase(name, deps?)` ends its sessions and drops it if it exists.
- `migrate({ appDir, databaseUrl }, deps?)` first drops any index a killed
  `CREATE INDEX CONCURRENTLY` left invalid (`pg_index.indisvalid = false`), then runs
  `npx prisma migrate deploy --schema src/prisma/schema.prisma` in `appDir` with `DATABASE_URL` set.
  Returns `{ droppedInvalid: [names] }`.

### `crew/src/replay.mjs`

- `loadHour(seed)` reads `cfg.hourFile(seed)`; when the file is missing it makes it by running
  `node replay/make-hour.mjs <seed>` from `ROOT` and saving the output. Returns the array `requests`;
  each is `{ n, minute, page, path, as }` (`as` is a user id or `null`).
- `tokenFor(userId)` (sync) returns an HS256 JWT `{ user: { id } }` signed with `cfg.jwtSecret`,
  built with `node:crypto`.
- `canonical(body)` (sync) parses the JSON text of an answer and returns a stable string: object
  keys sorted at every level, and a top-level `comments` array sorted by `id` (the app returns
  comments in no fixed order). Text that is not JSON is returned as it is.
- `replayHour({ baseUrl, db, requests }, deps?)` replays the requests **one at a time, in order**.
  Around each one it calls `SELECT pg_stat_statements_reset()` on database `db`, sends the request
  (header `Authorization: Token <tokenFor(as)>` when `as` is set), then reads, from
  `pg_stat_statements` for that database only, the statements whose text starts with `SELECT`
  (leave out any that mention `pg_stat_statements`): `reads = sum(shared_blks_hit + shared_blks_read)`,
  `records = sum(rows)`, and the one statement with the most reads. Returns

  ```js
  {
    requests: [{ n, minute, page, path, as, status, ms, reads, records, answer }], // answer = sha256 hex of status + canonical(body)
    pages:    [{ page, visits, reads, records, ms, readsPerVisit, topQuery: { text, reads, calls } }], // most reads first
    minutes:  [{ minute, reads, records }],   // 60 entries, minute 0 to 59
    totals:   { requests, reads, records, ms }
  }
  ```

  `topQuery.text` is cut to 600 characters. One connection is kept open for the whole replay.
- `compare(before, after, { page, minDrop = cfg.minDrop, noise = cfg.noise })` (sync) returns

  ```js
  {
    verdict: 'faster' | 'not-faster' | 'answers-changed',
    reason,                    // one plain sentence
    sameAnswers, changed,      // changed = up to 10 request numbers whose answer differs
    page: { readsBefore, readsAfter, recordsBefore, recordsAfter },
    totals: { readsBefore, readsAfter, recordsBefore, recordsAfter }
  }
  ```

  Rule, in this order: any answer different → `answers-changed`. Else `faster` only if, for the named
  page, `readsAfter <= readsBefore * (1 - minDrop)` **or** `recordsAfter <= recordsBefore * (1 - minDrop)`,
  **and** neither the page's reads nor its records went above `before * (1 + noise)`, **and** total
  reads did not go above `totals.readsBefore * (1 + noise)`. Otherwise `not-faster`.

## Part B: hands (`log.mjs`, `tirion.mjs`, `github.mjs`, `sonar.mjs`)

### `crew/src/log.mjs`

- `logStep({ step, hour, page, text, data }, deps?)` appends one line to `cfg.logFile`, shaped
  `2026-12-23 21:04:11  check     Article list: 43,606 reads -> 2,104, all 300 answers the same`
  (local time, step name padded to 9), and one JSON line to `cfg.eventsFile`:
  `{ at: <ISO time>, pid, step, hour, page, text, data }`. Creates the folder when missing. Returns the event.
- `readEvents(deps?)` returns every event in `cfg.eventsFile` as an array (empty when there is no file;
  a half-written last line is skipped, because the crew can be killed mid-write).

### `crew/src/tirion.mjs`

- `askTirion({ cwd, prompt, resume, timeoutSec = cfg.tirionTimeoutSec, name }, deps?)` writes the
  prompt to `<cfg.stateDir>/prompts/<name>.md` and runs
  `tirion --prompt @<that file> --cd <cwd> --format result-json --result-file <cfg.stateDir>/prompts/<name>.result.json --access auto --prompt-permission-mode allow-and-record --allow-network=127.0.0.1,localhost --timeout <timeoutSec> --max-model-requests 80`
  (plus `--resume <resume>` when given) with `TIRION_BUILD_PROVIDER_PROFILE=cfg.tirionProvider` in
  the environment. **Tirion never holds keys**: the child's environment is a copy of ours without
  any variable whose name contains `TOKEN`, `KEY`, `SECRET` or `PASSWORD`. Reads the result file and
  returns `{ ok, sessionId, finalText, exitCode, seconds, model }` (`ok` is true when
  `outcome.status === 'completed'`). Never throws for a failed run; it returns `ok: false`.

### `crew/src/github.mjs`

All of these run `git` or `gh`. `gh` calls get `GH_TOKEN` from `gh auth token --user <cfg.ghUser>`
(asked once, kept in memory, never logged), and `--repo cfg.repo`.

- `makeWorktree({ branch }, deps?)` makes `<cfg.stateDir>/worktrees/<branch>` on a new branch from
  `origin/main` (after `git fetch origin`). If the folder exists from a killed run it is reused.
  It links `app/node_modules` in the worktree to the main checkout's `app/node_modules`. Returns `{ dir, appDir }`.
- `removeWorktree({ branch }, deps?)` removes that folder and the local branch; fine if already gone.
- `commitAll({ cwd, message }, deps?)` stages everything and commits. Returns `{ committed: boolean, sha }`
  (`committed` false when there was nothing to commit).
- `changedFiles({ cwd }, deps?)` returns the paths that differ from `origin/main`, committed or not.
- `pushBranch({ cwd, branch }, deps?)` pushes with `--force-with-lease`.
- `openPr({ branch, title, body }, deps?)` returns `{ number, url }`. If a pull request for that
  branch exists already, open or closed, it returns that one and opens nothing: a crew restarted
  after a crash must not open a second one.
- `prState({ number }, deps?)` returns `'OPEN' | 'MERGED' | 'CLOSED'`.
- `mergePr({ number }, deps?)` squash-merges and deletes the branch. Already merged → `{ merged: true, already: true }`.
- `closePr({ number, comment }, deps?)` adds the comment and closes. Already closed → no error.
- `syncMain(deps?)` runs `git pull --ff-only origin main` in `ROOT`.
- `saveToMain({ files, message }, deps?)` stages those paths in `ROOT`, commits and pushes to
  `main`; when the push is refused it pulls with `--rebase` and pushes once more. Nothing to commit → `{ saved: false }`.

### `crew/src/sonar.mjs`

- `gateFor({ pr }, deps?)` asks `<cfg.sonarHost>/api/qualitygates/project_status?projectKey=<cfg.sonarProject>&pullRequest=<pr>`
  (no token: the project is public). Returns `{ status: 'passed' | 'failed' | 'none', conditions }`:
  `passed` for `projectStatus.status === 'OK'`, `failed` for `'ERROR'`, `none` when SonarQube has not
  analysed that pull request yet (404, or status `'NONE'`). `conditions` lists the failing ones as
  `{ metric, actual, limit }`.
- `waitForGate({ pr, minutes = cfg.gateWaitMinutes, everySec = 20 }, deps?)` polls `gateFor` until
  it is `passed` or `failed`, or the time is up, in which case it returns `{ status: 'no-answer', conditions: [] }`.

## Part C: the night (`agents.mjs`, `workflow.mjs`, `night.mjs`, `report-data.mjs`)

Read `.reference/39-crash-safe-workflow/index.mjs` (checkpoint after every superstep, resume in a
new process), `.reference/04-openai-compatible-endpoint/` (an Omega agent on an OpenAI-compatible
endpoint) and the types under `crew/node_modules/@future-agi/omega-core/dist` before writing. The
reference files import `@omega/core`; in this project the package is `@future-agi/omega-core`.

### `crew/src/agents.mjs`: the two Omega agents

- **Finder.** Given the `pages` table of a replay and the list of pages already settled this
  hour, it answers with JSON `{ page, why }`: the page to fix next and one plain sentence why.
- **Reporter.** Given the night's fixes, thrown-away tries and waiting items, it writes one or two
  plain sentences that sum up the night for a developer who has just woken up.
- Both run on the model at `cfg.agentModelUrl` (`cfg.agentModel`), which is OpenAI-compatible.
- **Agents suggest, plain code decides.** `pickPage(pages, settled, suggestion)` (sync, exported)
  returns the Finder's page when it is in the table, not settled, and costs at least
  `cfg.worthFixingReads` reads per visit; otherwise the unsettled page with the most reads per visit
  above that floor; otherwise `null` (nothing left to fix). If the model is down or answers
  nonsense, the crew carries on with the plain choice and logs that it did.

### `crew/src/workflow.mjs`: one page, start to finish, as an Omega workflow

`pageWorkflow` is an Omega workflow (`defineWorkflow`, `toolStep`, `agentStep`) run by
`AgentWorkflowRunner`, with a checkpoint written to `<cfg.stateDir>/checkpoint.json` after every
superstep. Its tools wrap Parts A and B. Steps, each logged with `logStep`:

1. `replay`: build and start the app from `ROOT/app` on `cfg.basePort` against `cfg.dbName`,
   `replayHour`, stop the app. Keep the result in `<cfg.stateDir>/replay-before.json`.
2. `find`: the Finder agent suggests, `pickPage` decides. No page → the workflow ends with `{ outcome: 'nothing-left' }`.
3. `fix`: `makeWorktree` on branch `rush/h<hour>-<page-slug>`, then `askTirion` in the worktree's
   `app` folder with the brief below. A second try resumes the same Tirion session with the
   reason the first try failed.
4. `check`: `commitAll`; `cloneDatabase` to `cfg.candidateDb`; `migrate` the clone using the
   worktree's app; `buildApp` and `startApp` from the worktree on `cfg.candidatePort`; `replayHour`;
   stop; `compare`. Not `faster` and tries left → back to `fix`. No changed files → counts as a failed try.
5. `propose`: `pushBranch`, `openPr` with the numbers in the body.
6. `gate`: `waitForGate`. **SonarQube has the last word.**
7. `decide`: `faster` and gate `passed` → `mergePr`, `syncMain`, `migrate` the main database.
   Answers changed or not faster after the last try → `closePr` with the reason (it is "thrown away"
   and is shown in the report). Gate `failed` → one more Tirion try with the failing conditions, then
   close. Gate `no-answer` → leave it open and record it as "needs you".
8. `report`: `writeReportData()`, then `saveToMain` for `runs/night-shift.log`,
   `runs/night-shift.jsonl` and `docs/data.json`.

Every step must be safe to run twice, because a kill can land anywhere: look before you act
(is the worktree there, is there a pull request for the branch, is it merged already).

**The brief Tirion gets** (build it in an exported sync function `fixBrief({ page, pageRow, example, rule })`):
the page's name, an example request path, visits, reads and records per visit, the statement with
the most reads, and these rules: change only files under `src/` of this app; the answers of the API
must stay byte-for-byte the same for signed-in and signed-out readers; a new index goes in a new
folder under `src/prisma/migrations/` as plain SQL using `CREATE INDEX IF NOT EXISTS` plus the
matching `@@index` line in `src/prisma/schema.prisma`; add or update a jest test in `src/tests`
for what you change; keep functions small; never run a command that takes longer than 60 seconds
and never start a server; finish by saying in two sentences what you changed and why it reads less.

### `crew/src/night.mjs`: the loop (the only file with a `main`)

`node crew/src/night.mjs --hours 6` runs until the time is up or the file `<cfg.stateDir>/STOP`
appears. On start it logs `start` with its pid; if `<cfg.stateDir>/checkpoint.json` holds an
unfinished page it logs `resume` naming the step it carries on from and resumes that workflow run
instead of starting a new one. Then, again and again: run `pageWorkflow` for the current hour;
when it ends with `nothing-left`, log `rest`, wait until `cfg.minutesBetweenHours` have passed since
the hour started, and begin the next hour with seed + 1. A page that failed its tries is settled for
that hour. Errors inside a page are logged as `error` and the loop moves on: one bad page must not
end the night. At the end it logs `finish` and writes the report one last time.
State that must survive a kill (hour number, seed, settled pages, start time) lives in
`<cfg.stateDir>/night.json`, written with a temp file and a rename.

### `crew/src/report-data.mjs`

`writeReportData(deps?)` reads the events and writes `cfg.dataFile` (temp file, then rename):

```js
{
  startedAt, updatedAt, state: 'running' | 'finished',
  summary,                              // the Reporter's sentences, or a plain fallback
  hours: [{ hour, seed, startedAt, pagesChecked }],
  rushBefore: [{ minute, reads }], rushNow: [{ minute, reads }],   // first replay of the night, latest replay
  totals: { readsBefore, readsNow, recordsBefore, recordsNow, merged, thrownAway, needsYou },
  fixes:      [{ page, what, readsBefore, readsAfter, recordsBefore, recordsAfter, sameAnswers, pr, prUrl, tirionSession, at }],
  thrownAway: [{ page, reason, readsBefore, readsAfter, recordsBefore, recordsAfter, pr, prUrl, at }],
  needsYou:   [{ page, what, pr, prUrl, readsBefore, readsAfter, recordsBefore, recordsAfter, sameAnswers, at }],
  log: [{ at, step, text }]             // the last 60 lines, crashes and resumes included
}
```

Every number comes from the events. The page that shows this file is not part of this build.
