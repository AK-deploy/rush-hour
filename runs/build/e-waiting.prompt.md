A real constraint the brief missed. SonarQube can take longer than the crew waits, or may not be connected to the repository yet. Today a page whose pull request got no answer (outcome `needs-you`) is settled only for that hour. So the next hour would fix the same page again and open a second pull request, and nobody ever looks at the first one again.

Change it, in crew/src/night.mjs, crew/src/report-data.mjs and crew/src/workflow.mjs and their tests only:

1. `night.json` keeps a list `waiting` of `{ page, pr, prUrl, branch, data }`, where `data` is what the decide step recorded for that page (reads and records before and after, sameAnswers, tirionSession, what). A page with a waiting pull request counts as settled in every hour until its pull request is resolved.
2. At the start of every hour, after every page, and every 2 minutes while the crew rests, the night rechecks each waiting pull request:
   - `prState` says MERGED (a person merged it): `syncMain`, `migrate` the main database, log `decide` with outcome `merged`, drop it from the list.
   - `prState` says CLOSED: log `decide` with outcome `thrown-away` and reason "closed by a person", drop it.
   - otherwise ask `gateFor`: `passed` means `mergePr`, `syncMain`, `migrate` the main database, log `decide` with outcome `merged`; `failed` means `closePr` with the failing conditions and log `decide` with outcome `thrown-away`; `none` means keep waiting and log nothing.
   - if any of this throws (a merge conflict because main moved, the network), log `error` with the first line of the message and keep the pull request waiting.
   The `decide` events logged here carry the same `data` shape as the workflow's decide step, so the report shows the page under Fixed or Thrown away.
3. `report-data.mjs`: an item leaves `needsYou` once a later `decide` event for the same pull request says `merged` or `thrown-away`, and it then appears in `fixes` or `thrownAway` with its numbers.
4. After a recheck that merged something, the next replay must measure the app with that change in it, so do not reuse an old `replay-before.json`.

Keep every export and shape in crew/CONTRACT.md. Same working rules as before: no command over 60 seconds, no servers, no git, tests with fakes only, small functions, no duplicated blocks. Run `cd crew && node --test` until every test passes. Do not touch files under runs/. Answer with what you changed, file by file, in a few lines.
