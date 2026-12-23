A real run found a bug in Part A. `startApp` in crew/src/appctl.mjs trusted any program that answered on the port. While testing, an old copy of the app, started by hand with a different signing key, was still holding port 3901. The new child could not bind, `startApp` saw the old one answer and returned, and the whole replay ran against the wrong process: every signed-in request came back 401.

Fix it in crew/src/appctl.mjs and crew/test/appctl.test.mjs only:
1. After the stale-pid clean-up and before spawning, if something already answers on the port, throw an Error that says the port is in use by another program and names the port.
2. While waiting for the port, if the child exits first, stop waiting and throw an Error that carries the last lines the child printed.
Keep the exports and shapes in crew/CONTRACT.md as they are. Never run a command that takes longer than 60 seconds, never start a server, do not use git. Run `cd crew && node --test` until every test passes, then answer in three lines: what you changed, and how the tests prove it.
