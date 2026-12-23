The first real run found two things.

1. Tirion ended a fix session with outcome `incomplete` (reason `recovery_exhausted`) although its change was finished: its own closing check ran the app's whole test suite, and seven tests in `src/tests/services/auth.service.test.ts` need a live database and fail in any clean checkout. The crew logged "Tirion did not finish", never measured the change, and asked for a second try.
   Change `crew/src/workflow.mjs` (and its test): **Tirion's own verdict does not decide, the replay does.** When a session ends without `completed` but files under `src/` changed, the change is committed and measured like any other. Only "no files changed" or "files outside src/" counts as a failed try. The `fix` log line then reads `try 1 (first): Tirion stopped early, measuring what it changed`.
   Add two rules to `fixBrief`: "Seven tests in src/tests/services/auth.service.test.ts need a live database and fail in a clean checkout. They are not yours to fix: do not run the whole suite as your closing check." and "Run only the tests for what you changed, for example `npx jest src/tests/services/article.service.test.ts`."
2. The `find` log line printed `48,545.4 reads a visit`. Round reads per visit to a whole number wherever a line is written for people.

Same working rules as before: only crew/src/workflow.mjs and crew/test/workflow.test.mjs, no command over 60 seconds, no servers, no git, fakes only, small functions, do not touch files under runs/. Run `cd crew && node --test` until every test passes. Answer in a few lines.
