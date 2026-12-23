One more thing a kill can leave behind. When the crew is killed with SIGKILL while Tirion is working, the tirion child keeps running as an orphan. The restarted crew resumes the `fix` step and starts a second Tirion in the same folder while the first is still editing it.

Fix it in crew/src/tirion.mjs and crew/test/tirion.test.mjs only:
1. `askTirion` writes the child's pid to `<cfg.stateDir>/prompts/<name>.pid` as soon as the child starts, and removes the file when the child ends.
2. Before starting, if that file names a live process whose command line contains `tirion`, it ends that process (SIGTERM, then SIGKILL after 5 seconds) and waits until it is gone. A pid that belongs to some other program is left alone.
3. If a result file from the earlier, orphaned run exists and its outcome is `completed`, `askTirion` does not start Tirion again: it returns that result, because the work was finished and only the crew died. The existing behaviour of deleting an old result file must not delete it in this case; delete it only when starting a fresh run.
Keep the exports and shapes in crew/CONTRACT.md. Same working rules: no command over 60 seconds, no servers, no git, fakes only in tests, small functions. Run `cd crew && node --test test/tirion.test.mjs` until it passes. Do not touch files under runs/. Answer in a few lines.
