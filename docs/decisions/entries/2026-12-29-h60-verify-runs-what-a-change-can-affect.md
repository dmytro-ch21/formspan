## 2026-12-29 — H60: local checks run what a change can affect (#1342)

The user: *"decrease the tests run only to those that actually affect and test
an area affected."* `pnpm run verify:affected` picks the links of `verify` from
the changed paths, runs only the mobile tests Jest relates to the changed files
(plus those that read source from disk, which the import graph misses) and only
the Go packages that import what changed. Measured on a one-file recap change:
32 mobile test files, 579 tests, 10 s, and 3 of 48 Go packages.

- A file with no rule, a lockfile or a workflow runs the whole chain.
- CI is unchanged here and still runs everything; slimming CI is separate.
- A break in an area the change does not reach now shows in CI, not locally.
