## 2026-12-30 — H62: a pull request runs at most 100 tests

The slim suite from H60 still ran about 1,300 tests (958 on the phone side plus
the server packages), and the user asked for 100 at most. `scripts/bat.py` now
lists 98 tests by name, 52 phone and 46 server. CI runs exactly those.

The diff-affected tests, the source-scanning tests, and the web, admin and engine
suites moved to the nightly run. The cost is deliberate: a break outside the list
merges and is found the next morning. `verify:affected` still runs a changed
area's tests locally.

A listed test that is renamed, removed or skipped does not fail its runner, so
the list is compared with what passed. Proven by renaming one, skipping one,
lowering the cap and adding a second suite to `ci.yml`; each failed.

Review then found that Go was replaying cached results: in one nightly run 41 of
50 packages printed `(cached)`. The cache ignores the database and files outside
the module, so a broken API spec or a dropped table passed. Every run now uses
`-count=1`. It predates this change, but the nightly is now the only safety net.

Gaps: there is no direct test of `auth.RequireAdmin`; the body `replaceSets`
puts on the wire is not checked by the list (the push paths above it are).

The same day, to make CI actually faster: lint ran twice, so the three per-app
steps went and `check-lint-ratchet.mjs` now fails on errors as well as on warning
budgets (it had ignored errors). The Docker build and Trivy scans moved to the
nightly run, so a broken Dockerfile or a fixable CVE is found the next morning;
Railway's own build still refuses a Dockerfile that does not build.
