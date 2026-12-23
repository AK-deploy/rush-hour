You are building Part B ("hands") of the Rush Hour crew.

Read crew/CONTRACT.md first: it is the agreement between three sessions building this project at the same time, so export exactly the names and shapes it gives, and create or edit ONLY the files listed for your part (other sessions own the rest; do not edit package.json, config.mjs or CONTRACT.md). crew/src/config.mjs exists already. Dependencies are installed in crew/node_modules; add none.

Working rules: never run a shell command that takes longer than 60 seconds, never start a server or anything that keeps running, and do not use git. Write the tests the brief asks for and run them with `cd crew && node --test test/<your files>` until they pass. Code quality matters: SonarQube will check this with zero new issues allowed, so keep functions small (cognitive complexity under 15), no duplicated blocks, no unused variables or imports, no nested ternaries, no commented-out code. When you are done, answer with a short list: each file you wrote, the exports in it, and anything in the brief you could not do.

Your files: crew/src/log.mjs, crew/src/tirion.mjs, crew/src/github.mjs, crew/src/sonar.mjs, and one test file for each in crew/test/.

Facts you can rely on: `tirion --prompt @file --format result-json --result-file <file>` writes one JSON object with the fields session_id, outcome.status ("completed" or "failed"), exit_code, final_text and usage.pricing_status[0].model. `gh pr list --head <branch> --state all --json number,url,state`, `gh pr create`, `gh pr merge <n> --squash --delete-branch`, `gh pr close <n> --comment <text>` and `gh pr view <n> --json state` are the gh calls to use. Do not call the real tirion, gh, git push or SonarQube while building: test with fakes passed through `deps`.
