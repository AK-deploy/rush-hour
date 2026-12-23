The morning report page needs to show what a waiting pull request would gain, and today the data does not carry it.

In crew/src/report-data.mjs:
- Each item in `needsYou` currently has only `{ page, what, prUrl, at }`. Add `pr`, `readsBefore`, `readsAfter`, `recordsBefore`, `recordsAfter` and `sameAnswers`, taken from the same `decide` event (they are already in its `data`).
- Each item in `thrownAway` also gets `recordsBefore` and `recordsAfter`.
Update the shape written in crew/CONTRACT.md (the report-data section only) and crew/test/report-data.test.mjs.

Read crew/CONTRACT.md first for the working rules. Touch only those three files. No command over 60 seconds, no servers, no git, fakes only in tests, small functions. Run `cd crew && node --test` until every test passes. Answer in three lines.
