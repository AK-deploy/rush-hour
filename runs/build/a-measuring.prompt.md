You are building Part A ("measuring") of the Rush Hour crew.

Read crew/CONTRACT.md first: it is the agreement between three sessions building this project at the same time, so export exactly the names and shapes it gives, and create or edit ONLY the files listed for your part (other sessions own the rest; do not edit package.json, config.mjs or CONTRACT.md). crew/src/config.mjs exists already. Dependencies are installed in crew/node_modules; add none.

Working rules: never run a shell command that takes longer than 60 seconds, never start a server or anything that keeps running, and do not use git. Write the tests the brief asks for and run them with `cd crew && node --test test/<your files>` until they pass. Code quality matters: SonarQube will check this with zero new issues allowed, so keep functions small (cognitive complexity under 15), no duplicated blocks, no unused variables or imports, no nested ternaries, no commented-out code. When you are done, answer with a short list: each file you wrote, the exports in it, and anything in the brief you could not do.

Your files: crew/src/appctl.mjs, crew/src/replay.mjs, crew/test/appctl.test.mjs, crew/test/replay.test.mjs.

Facts you can rely on: the copy of the app is in app/ (Express + Prisma, TypeScript); replay/make-hour.mjs and replay/hour-1.json exist, look at them for the shape of an hour; the throwaway Postgres 15 runs on 127.0.0.1:54329 with pg_stat_statements loaded (cfg and pgUrl give the address). pg_stat_statements has columns query, calls, rows, shared_blks_hit, shared_blks_read, dbid; match dbid against pg_database.oid for the database name. The stats are per server, so always filter by database.
You may try your code once against the real database and app if it takes under 60 seconds in total (build the app, start it on port 3911, replay the first 12 requests of hour 1, stop it), but the committed tests must use fakes only.
