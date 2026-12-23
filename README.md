# Rush Hour

A night crew that replays your app's busiest hour on a copy filled with made-up data, finds the
page that makes the database do the most work, and gets it fixed. A fix is merged only if every
answer is still the same and SonarQube passes it. Anything else is thrown away, and the morning
report says so.

**Demo video (2 min):** https://youtu.be/_-sSgga5IgQ · **Morning report:** https://ak-deploy.github.io/rush-hour/ · **Run log:** [`runs/night-shift.log`](runs/night-shift.log)

Built with **Tirion**, runs on **Omega**, gated by **SonarQube**, for the WeMakeDevs Night Shift hackathon.

## Read this first: what this entry does not have

The rules ask for agents that run alone for at least six hours during the hackathon. This project
was started at 8:10 pm on the last evening, 23 December 2026, so that is not possible, and nothing
here pretends otherwise. The log in `runs/` has the real start time and every line the crew wrote.
The run was left going past the deadline; the part after 11:59 pm does not count and is not claimed.

## What happened on 23 December 2026

Times are India time. Every number is in the logs named.

| When | What | Where to check |
|---|---|---|
| 20:24 to 20:36 | Tirion wrote the crew in three sessions at the same time: 1,897 lines and 165 tests. | [`runs/build/`](runs/build) |
| 20:39 | First trial. Tirion's fix was fine, but its session ended as "incomplete" and the crew never measured it. Tirion fixed the crew. | [`runs/trials/trial-1.log`](runs/trials/trial-1.log) |
| 20:47 to 21:06 | Second trial. The crew picked the tag page (48,545 database reads for one visit). Tirion's first try kept all 300 answers but saved only 3%, so the crew sent it back. The second try went from 2,184,543 reads to 1,079,812 with all 300 answers the same. The crew opened pull request #1 and waited for SonarQube. That pull request was closed afterwards, because it came from a trial. | [`runs/trials/trial-2.log`](runs/trials/trial-2.log) |
| 21:01:49 | Pull-the-plug test, inside that trial: `kill -9` in the middle of a check. Started again at 21:01:52, and at 21:01:55 the crew logged "carrying on from step check". | [`runs/trials/trial-2-plug-test.txt`](runs/trials/trial-2-plug-test.txt) |
| 21:09:00 | The night run starts, asked to run for six hours. | [`runs/night-shift.log`](runs/night-shift.log) |
| 21:16 | Night run, tag page: thrown away. One Tirion session died with a provider error ("Claude Code stopped before it answered") and the other try saved only 3%. | same log |
| 21:26 | Night run, article list: 2,657,743 reads down to 1,397,258, all 300 answers the same. Pull request #2 is open and waiting for SonarQube. | same log, [pull request 2](https://github.com/AK-deploy/rush-hour/pull/2) |
| 21:39 | Night run, your feed: 499,422 reads down to 63,097, all 300 answers the same. Pull request #3 is open and waiting for SonarQube. | same log, [pull request 3](https://github.com/AK-deploy/rush-hour/pull/3) |
| 21:52 | Night run, author's articles: thrown away. Reads went from 426,190 to 381,256, only 11% less. | same log |
| 22:00 | Night run, comments: the first try (451,393 reads to 241,606) was sent back; the second reached 68,055 with all 300 answers the same. Pull request #4. | same log, [pull request 4](https://github.com/AK-deploy/rush-hour/pull/4) |
| 22:11 | Night run, liked articles: 59,479 reads down to 29,933, all 300 answers the same. Pull request #5. | same log, [pull request 5](https://github.com/AK-deploy/rush-hour/pull/5) |
| 22:23 | Night run, article: 121,749 reads down to 68,381 and records sent back from 210,381 to 42,173, all 300 answers the same. Pull request #6. | same log, [pull request 6](https://github.com/AK-deploy/rush-hour/pull/6) |
| 22:43 | Hour 2, tag page again: the first try (2,176,764 reads to 2,104,193) was sent back; the second reached 1,060,897 with all 300 answers the same. Pull request #7. | same log, [pull request 7](https://github.com/AK-deploy/rush-hour/pull/7) |
| 22:57 | Hour 2, author's articles again: the first try (320,827 reads to 287,250) was sent back; the second reached 1,731 with all 300 answers the same. Pull request #8. | same log, [pull request 8](https://github.com/AK-deploy/rush-hour/pull/8) |
| 23:06 | Hour 3: the Finder agent reports nothing left worth fixing, and the crew rests until the next hour. | same log |

What came after that is on the [morning report](https://ak-deploy.github.io/rush-hour/), which the crew
updates by itself after every page.

Testing the parts and the two trials turned up six problems in the crew, and one thing the report
was missing. Tirion handled each from a written prompt, most in under a minute; the prompts and
results are in `runs/build/` (d to j).

**SonarQube Cloud was not connected to this repository when the night run started.** So the crew's
pull requests get no verdict, nothing is merged, and the report lists every finished fix under
"Needs you" with what it would save. The crew checks again every two minutes; once SonarQube
answers, a passing fix is merged without anyone asking.

## How it works

One page at a time, around a ring road with five stops:

| Stop | Who does it | What happens |
|---|---|---|
| Replay | plain code | 300 saved requests are replayed, one at a time, against the copy. For each one the crew reads from Postgres how many blocks were read and how many records were sent back. |
| Find | an Omega agent | It reads the table of pages and says which to fix. Plain code checks the pick: it must be a real page, not already settled, and cost at least 1,000 reads a visit. |
| Fix | Tirion | Tirion gets the page, an example request, the numbers and the slowest statement, and changes the app in its own git worktree. It never holds a GitHub or SonarQube key. |
| Check | plain code | The crew clones the database, applies the change, replays the same hour and compares. Every one of the 300 answers must match, and reads or records must drop by half without the other going up. If not, Tirion gets one more try with the reason. |
| Approve | SonarQube | The crew opens a pull request and waits for SonarQube's quality gate. Passed means merged. Failed means one more try, then closed. No answer means the pull request stays open and the report lists it under "Needs you". |

Agents suggest, plain code decides. A model that is down or talks nonsense only costs a suggestion.

When nothing is left worth fixing, the crew rests and starts a new hour (a new made-up busy hour
from the next seed) every 20 minutes.

## Pull the plug

Every stop is a step in an Omega workflow, and Omega saves a checkpoint after each one. Every step
is written so that running it twice is safe: it looks before it acts (is the worktree there, is
there a pull request for this branch already, is it merged).

The test on 23 December, from the crew's own log:

```text
21:00:22  find      Article list: 29,512 reads a visit.
21:01:13  fix       Article list: try 1 (first): Tirion finished in 48s
21:01:49            kill -9 63001        (the crew was replaying the hour against Tirion's change)
21:01:52            started again
21:01:55  start     The night starts (pid 70505), running for 0.6 hours
21:01:55  resume    Hour 1: carrying on from step check
21:03:29  check     Article list: 2,656,103 reads -> 2,293,928, all 300 answers the same
```

The replay, the pick and Tirion's fix were not run again. Only the step the crew was in when it
died, the check, started over.

A crew that dies with nobody around also needs something to start it again. `crew/supervise.sh`
is that watchdog: once a minute it looks for the crew's process and starts it again if it is gone.
It was started beside the night run at 21:41 on 23 December, 32 minutes in, and does nothing while
the crew is alive.

To try it yourself while the crew is running: `bash crew/plug-test.sh`. It waits until the crew is
in the middle of checking a fix, kills it with `kill -9`, and starts it again three seconds later.

## How the three tools are used

- **Tirion built the crew.** `crew/CONTRACT.md` is the brief, written with Claude Code. Three Tirion
  sessions built from it at the same time, and later sessions fixed what real runs found. Every prompt and every
  result, with its session id, is in [`runs/build/`](runs/build). Tirion also writes every fix the
  crew makes at night: the session id is in the log line and in the report data.
- **Omega runs the crew.** `crew/src/workflow.mjs` is one Omega workflow per page
  (`defineWorkflow`, tool steps, branch edges, a checkpoint after every superstep, resume in a new
  process). `crew/src/agents.mjs` holds the two Omega agents, the Finder and the Reporter.
- **SonarQube has the last word.** Nothing the crew writes reaches `main` unless the pull
  request's quality gate passes. The crew reads the gate from SonarQube Cloud's public API, so it
  needs no token. The gate is the default "Sonar way", unchanged.

## Run it yourself

You need Node 22.18 or newer, Docker, the GitHub CLI signed in, Tirion, and Ollama with `gemma4:e4b`.

```bash
# 1. a throwaway Postgres that only this machine can reach
docker run -d --name rushhour-pg -p 127.0.0.1:54329:5432 \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=rushhour postgres:15-alpine \
  -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.track=all

# 2. the copy of the app, its tables, and the made-up data
(cd app && npm ci && npx prisma generate && \
  DATABASE_URL=postgresql://postgres@127.0.0.1:54329/rushhour npx prisma migrate deploy)
psql postgresql://postgres@127.0.0.1:54329/rushhour -c 'create extension if not exists pg_stat_statements' -f replay/seed.sql

# 3. the crew
(cd crew && npm ci && npm test)
node crew/src/night.mjs --hours 6
```

Set `RUSH_REPO`, `RUSH_GH_USER` and `RUSH_SONAR_PROJECT` if the repository is not this one.
To stop the crew early, create the file `runs/state/STOP`.

## What is made up, and what is not

- **Made up:** the people, the articles, and the "busy hour". `replay/make-hour.mjs` writes 300
  requests from a seed; it is not a recording of a real app. `replay/seed.sql` writes 20,000
  people, 80,000 articles, 504,000 comments, and a rush on the ten newest articles.
- **Not ours:** `app/` is a plain copy of
  [gothinkster/node-express-realworld-example-app](https://github.com/gothinkster/node-express-realworld-example-app)
  (MIT). It was copied, not forked, so no pull request can reach its authors. See [`app/CREDIT.md`](app/CREDIT.md).
- **Real:** every number in the log, the report and the pull requests. They are read from
  Postgres (`pg_stat_statements`) during the replays on this machine.

## Other tools used

Tirion is the main tool. These helped:

- **Claude Code** wrote the brief and the prompts Tirion built from, the made-up data and busy hour,
  this README, the morning report page in `docs/`, and the demo video. It also ran the trials and
  the pull-the-plug test.
- **Ollama** with `gemma4:e4b` is the local model behind the two Omega agents.
- **Kokoro** (open text-to-speech) is the voice in the video.

## Licence

MIT. See [LICENSE](LICENSE).
