/**
 * Tests for apps/mobile.
 *
 * **Why this exists at all.** Three history entries in a row noted that this
 * app had no test runner, so the only way to exercise its logic was a
 * throwaway Node harness compiled with `tsc` and thrown away again. That cost
 * real bugs: twice, a harness assertion passed *for the wrong reason* and was
 * only caught by deleting the code under test to see whether the test noticed.
 * Neither of those checks was repeatable, and neither ran in CI.
 *
 * `jest-expo` rather than a bare jest or vitest: it resolves React Native and
 * the `expo-*` native modules the way Metro does, so a test can import
 * `lib/session.ts` (expo-secure-store) or `lib/sync.ts` (react-native's
 * AppState) without the caller having to hand-stub the module graph — which is
 * exactly what made the harnesses fragile.
 *
 * The suite was deliberately **logic-first**, and mostly still is: what breaks
 * here is concurrency and state reconciliation — token refreshes racing
 * sign-out, sync runs interleaving, set transforms crossing a group boundary.
 *
 * **Component tests earned their place in the PR #80 review.** Two of its
 * blocking findings were defects that existed ONLY in the render path: a
 * screen adopting the server's copy of a workout over an unpushed local edit,
 * and a list rendering the raw network response instead of the reconciled
 * cache — so an offline-created workout vanished when a stale response
 * landed. Both were correct in SQLite and wrong on screen, which is precisely
 * the class a logic-only suite cannot see. `@testing-library/react-native`
 * covers those; it is not an invitation to snapshot every view.
 */
const config = {
  preset: 'jest-expo',
  /**
   * Above the 10s `asyncUtilTimeout` five component suites configure, because
   * jest's own default is 5000ms and it wins.
   *
   * Measured, not inferred: a `waitFor` configured at 10s dies at 5003ms with
   * jest's "Exceeded timeout of 5000 ms", and a bare 9s test dies at 5001ms.
   * So those files were asking for ten seconds of polling and getting five —
   * losing exactly the headroom they were given to survive a slow render under
   * load, which is the condition they were widened for.
   *
   * 15s rather than "off": a bound that a hung test hits in fifteen seconds is
   * worth keeping, and this is still two orders of magnitude under the ten
   * minutes the Go suite ran unbounded until F12. It raises the ceiling so the
   * configured budget is reachable; it does not remove one.
   *
   * It does not by itself fix the oversubscription flake — that is `maxWorkers`,
   * set below, and only for CI.
   */
  testTimeout: 15_000,
  /**
   * `**\/__tests__/**` alone would still match `app/__tests__/**` if that
   * directory ever came back — which is exactly the trap N104 (#477) fixed.
   * Expo Router's `require.context` pulls in everything under the app root
   * except `+api`/`+html`/`+middleware`, so a `*.test.tsx` file living under
   * `app/` resolves to a real route: reachable from `/_sitemap` in dev, and
   * fatal with no red box in a Release build if anyone ever navigates to one
   * (evaluating `test(...)`/`expect(...)` at module scope outside a test
   * runner throws during route-module evaluation). All app-route test suites
   * now live under `apps/mobile/__tests__/app/` instead, mirroring the route
   * tree one level outside it, alongside `lib/__tests__/` and
   * `components/__tests__/` — so `testMatch` no longer needs an `app/` case
   * at all, but the exclusion stays explicit rather than relying on nobody
   * re-adding one.
   */
  testMatch: ['**/__tests__/**/*.test.ts?(x)'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/app/__tests__/'],
  collectCoverageFrom: ['lib/**/*.ts', 'components/**/*.tsx', 'app/**/*.tsx'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
};

/**
 * CI only — and the number is measured on the machine it applies to, which is
 * the whole point of issue #409.
 *
 * jest sizes its worker pool as `os.availableParallelism() - 1`, falling back to
 * `os.cpus().length` — the two agree on both machines below. Measured from a real
 * `ubuntu-latest` step, not from GitHub's published spec: `nproc` = 4 and
 * `os.cpus().length` = 4, so jest picks **3**. But `lscpu` on that same runner
 * reports `Core(s) per socket: 2` and `Thread(s) per core: 2` — the four are
 * hyperthreads on **two physical cores**. Three workers plus the main process
 * is a four-way contest for two cores, and `/usr/bin/time` measured 311–330%
 * CPU against a 400% ceiling on exactly the runs that failed.
 *
 * The failure is never a wrong value, always a missing element — a `waitFor`
 * whose budget expires because the render it is waiting on never got scheduled.
 * Which suite loses is arbitrary; three different ones have been blamed.
 *
 * Measured on the full suite, 119 files, three arms on real runners:
 *   A  unset (3 workers)               6 failures / 35   311–330% CPU  28–31s
 *   C  3 workers + idle memory limit   3 failures / 10   (memory lever only)
 *   B  maxWorkers: 2                   0 failures / 30   240–251% CPU  24–32s
 * Fisher's exact, one-sided, pooling the two 3-worker arms against B: p = 0.007.
 * The cap costs no wall time, because the oversubscription was never buying
 * throughput — the same result the 10-core local measurement reached.
 *
 * **Arm C is why this is `maxWorkers` and not `workerIdleMemoryLimit`.** The
 * memory lever was the leading rival hypothesis, so it was run rather than
 * argued away: `workerIdleMemoryLimit: '512MB'` with workers left at the
 * default still failed 3 of 10, with the identical signature. That is what the
 * RSS measurement predicted — peak 785–910 MB against 15,989 MB of RAM, so
 * memory was never the scarce resource. Adopted on the strength of one green
 * run instead, it would have been believed.
 *
 * Guarded on CI because a developer machine is the opposite case — 10 real
 * cores, no SMT, where jest's default of 9 is right for a solo run. When
 * several sessions share that machine, pass `--maxWorkers=3` on the command
 * line; the CLI overrides this, so the two are answers to two different
 * questions rather than rivals.
 *
 * If CI ever moves to a runner with more physical cores, re-measure rather than
 * scaling this number by the published vCPU count — that inference is the
 * defect this comment exists to record.
 */
if (process.env.CI && process.env.CI !== 'false') {
  config.maxWorkers = 2;
}

/*
  H43 (#1262) — the HALF of the clock shift that cannot live in `jest.setup.js`.

  `lib/__tests__/support/clockShift.ts` replaces the `Date` constructor inside
  each test realm. That is enough for every suite that reads the clock
  directly, and for the 2026-09-01-style fixtures the audit was built to find.
  It is NOT enough for a suite that calls `jest.useFakeTimers()` without also
  calling `jest.setSystemTime(...)`.

  **Measured by review on this branch, not assumed.** At
  `VOLA_CLOCK_SHIFT_DAYS=400`, a test read `2028-02-02` before and after a
  `useFakeTimers()` call and `2026-12-29` — the real date — in between. Cause:
  `@jest/fake-timers` seeds its clock from `Date.now()` in the OUTER Node realm,
  which the setup-file shim never touches. A probe date bomb written in that
  shape passed the +400 arm, so it was a demonstrated false negative: 9 of the
  28 suites that fake timers here never set a system time.

  `fakeTimers.now` is the one lever that reaches it, and it is a CONFIG value —
  the CLI `--fakeTimers` flag was tried and did not apply.

  Two consequences worth stating, because both are costs:

  - This is a SECOND place the environment variable is parsed, and a config file
    cannot `require` the TypeScript module that parses it the first time. So the
    two could drift. `lib/__tests__/clockShift.test.ts`'s canary is what
    actually holds them together: it asserts, inside whatever arm is running,
    that `Date.now()` does not jump across a `useFakeTimers()` boundary. Drop
    this block and that test fails at any non-zero shift.
  - At a shift of 0 this pins a `useFakeTimers()` install to the RUN's start
    rather than to the install moment — seconds to a minute apart. That is a
    real perturbation of the control arm, which is exactly the mistake #1262's
    first attempt made, so it was measured rather than argued: the full suite at
    `VOLA_CLOCK_SHIFT_DAYS=0` is 402 suites / 6520 tests / 0 failures, identical
    to the suite with no variable set at all.
*/
const clockShiftRaw = process.env.VOLA_CLOCK_SHIFT_DAYS;
if (clockShiftRaw !== undefined && clockShiftRaw.trim() !== '') {
  const days = Number(clockShiftRaw);
  if (!Number.isFinite(days)) {
    // Loud rather than ignored: a typo that silently became a no-op would
    // report every suite green and read as "no date bombs".
    throw new Error(`VOLA_CLOCK_SHIFT_DAYS=${clockShiftRaw} is not a number.`);
  }
  config.fakeTimers = { now: Date.now() + days * 86_400_000 };
}

module.exports = config;
