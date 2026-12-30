## 2026-12-30 — H62: a pull request runs at most 100 tests

The slim suite from H60 still ran about 1,300 tests (958 on the phone side plus
the server packages), and the user asked for 100 at most. `scripts/bat.py` now
lists 90 tests by name, 48 phone and 42 server. CI runs exactly those.

The diff-affected tests, the source-scanning tests, and the web, admin and engine
suites moved to the nightly run. The cost is deliberate: a break outside the list
merges and is found the next morning. `verify:affected` still runs a changed
area's tests locally.

A listed test that is renamed, removed or skipped does not fail its runner, so
the list is compared with what passed. Proven by renaming one, skipping one,
lowering the cap and adding a second suite to `ci.yml`; each failed.

Gap: there is no direct test of `auth.RequireAdmin`.
