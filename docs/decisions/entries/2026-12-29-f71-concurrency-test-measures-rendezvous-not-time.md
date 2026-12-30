## 2026-12-29 — F71 (#1308): the worker concurrency test compares no durations any more

`TestFiveConcurrentWorkersProvisionWithoutSerializing` failed CI while all five
workers were overlapping: 604ms for the five against a 183ms single-worker
baseline, over its 3x bound, with every worker taking about 540ms. The bound
was crossed by a slow host, so it measured the host and not the code.

**The fix the ticket suggested does not work, and was measured before being
rejected.** The idea was that sum(per-worker) / wall clock is about 1.0 when
serialized. A worker's duration includes its time in the queue, so with a mutex
around all of `Provision` the ratio read 2.5 to 2.8 (three runs), not 1.0,
against 4.45 in the CI failure. A threshold between those would be another
timing bound.

**What it does now.** Each external step `Provision` takes (git clone, checkout,
remote; `CREATE ROLE`, `CREATE DATABASE`, `ALTER DATABASE`) is held until all
five workers have reached it, and so is "all five workspaces live". A lock,
pool or queue spanning any of those leaves the others unable to arrive, and the
failure names the step and how many got there. The git steps are held by a
`git` wrapper first on `PATH`, the SQL ones by a local TCP proxy in front of
Postgres. No production code changed. The only clock left is how long the first
arrival waits for the rest (45s); a passing run never waits on it. Each step
must also be reached by all five on a green run, so a reworded statement cannot
quietly turn the test into a test of nothing.

**Both directions.**

- Serialized, all red as ordinary test failures (no panic): a mutex around all
  of `Provision`; around the clone only; around `CREATE DATABASE` only; a
  Postgres advisory lock before `CREATE ROLE`; a lock held from `Provision` to
  `Teardown`; a pool of two slots ("only 2 of 5").
- Parallel but slow: a 900ms sleep in each of the five concurrent workers turns
  the old test red with the CI symptom, and the new one passes. 30 of 30 runs
  passed at load average 85 to 126, widest arrival gap 263ms.
- Steady heavy load alone did **not** reproduce the old failure (40 of 40
  passed), because it slows the baseline too. The flake needs contention that
  arrives after the baseline, which is what the injected sleep stands in for.

**What it does not see.** Only serialization that spans one of those steps. A
lock around pure in-process work between them, or inside Postgres itself after a
statement is sent, is not detected. A new step added to `Provision` is covered
by a lock that also spans an existing one, and otherwise needs adding to the
lists in the test.

**Siblings in `engine/internal/worker`.** One had the same shape:
`TestRemoveDockerResourceWithRetry_CommandFailsButResourceIsAlreadyGone` proved
"no retry" with a 250ms ceiling on spawning a process. It now counts the
existence checks, and reds with "consulted 2 times" when a retry is introduced.
The other bounds in the package are lower bounds, which load cannot break, or
generous hang deadlines. The `main` failure at `7e6309ed` was neither: a Docker
image pull died on the network inside
`TestSandboxCannotDialAnArbitraryExternalHostDirectly`.
