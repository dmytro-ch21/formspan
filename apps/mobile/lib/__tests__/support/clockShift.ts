/**
 * H43 (#1262) — the date-bomb detector, and the one thing it must not do.
 *
 * A mobile test with an absolute date fixture, no frozen clock, and a
 * dependency that reads the clock itself passes the day it is written and
 * fails months later with no commit anywhere near it. H42 (#1261) and H47
 * (#1281) each found one after it had already turned `main` red. The scan on
 * #1262 found 100 more candidates, and a candidate list cannot be triaged by
 * reading: a test may legitimately pass explicit dates to a pure function.
 *
 * The only question that separates the two is **does this suite's outcome
 * depend on what day it is run** — which is answerable by running it on a
 * different day. This shim is that different day.
 *
 * **Why it replaces the `Date` constructor and nothing else.** #1262 records a
 * failed attempt: installing jest fake timers globally in a `beforeEach` to
 * move the clock. Its `+0` control arm failed 9 files on its own, so the
 * harness was perturbing the suite rather than measuring it, and the shifted
 * arm could prove nothing. Faking timers changes `setTimeout`, `setInterval`,
 * `process.nextTick` and the microtask queue — behaviour that tests which
 * expect time to pass depend on. So this touches **none** of them: no
 * `useFakeTimers`, no timer patching, no `Date.prototype` surgery. One global
 * binding is swapped for a subclass that offsets the *current* instant.
 *
 * Three properties follow from that, and all three are what make the arm
 * readable:
 *
 * - **Explicit dates are untouched.** `new Date('2026-08-18T09:00:00Z')` and
 *   `new Date(1760000000000)` construct exactly what they always did. Only the
 *   zero-argument form — "now" — and `Date.now()` move. A test that passes
 *   explicit dates to a pure function is therefore *unaffected*, which is
 *   precisely the group the scan could not distinguish.
 * - **An already-frozen suite is immune.** `jest.setSystemTime(FROZEN_NOW)`
 *   sets an absolute instant, so a suite using the repo's freeze idiom reports
 *   the same answer at any shift. A suite that freezes the clock *without*
 *   setting a system time inherits the shift, which is the honest answer: it
 *   pinned the clock to whenever it ran.
 * - **The control arm is the real suite.** With `VOLA_CLOCK_SHIFT_DAYS` unset
 *   this module installs nothing at all — not an identity wrapper, nothing. A
 *   `0` shift installs the subclass with a zero offset, which is the control
 *   that proves the apparatus itself is inert. Both arms must be green before
 *   a shifted arm means anything; see `docs/decisions/history.md`'s H43 entry
 *   for the measurements.
 *
 * Shipped rather than kept as a throwaway because the class recurs by the
 * calendar: `pnpm run check:test-clock` re-asks the question on whatever day
 * somebody next wonders, and a throwaway harness would have to be rebuilt —
 * including its control arm, which is the part that gets skipped.
 */

/** The faked instant, in days, read once per worker from the environment. */
export const CLOCK_SHIFT_ENV = 'VOLA_CLOCK_SHIFT_DAYS';

const MS_PER_DAY = 86_400_000;

export type ClockShift = {
  /** The offset applied to "now", in milliseconds. `0` for the control arm. */
  readonly offsetMs: number;
  /** Put the real `Date` back. Only used by this module's own tests. */
  readonly restore: () => void;
};

/**
 * Build the shifted `Date`. Exported for `clockShift.test.ts`, which needs to
 * exercise it without mutating the global binding the rest of the suite is
 * running under.
 *
 * **A plain function, borrowing `Date.prototype` — not a `class`, and not a
 * `Proxy`.** Both of those were written and both were measured; this records
 * what each cost, because the third version is not an obvious shape.
 *
 * `class ShiftedDate extends base` was first. Review (`frontend-reviewer`)
 * found two gaps in it, neither of which any current test reaches:
 * `Date()` called WITHOUT `new` threw `Cannot call a class as a function`
 * rather than returning a string, and a date built by the NATIVE constructor
 * was not `instanceof ShiftedDate` — so the `+0` control arm was not fully
 * inert for an `instanceof` check, and that arm's inertness is what everything
 * here rests on.
 *
 * A `Proxy` fixes both and **broke 3 suites / 35 tests in the control arm**,
 * which is precisely the failure #1262's first attempt had. Measured, not
 * predicted: trapping `get` for `now` makes `jest.spyOn(Date, 'now')` return
 * the trap's function instead of the spy, so
 * `jest.spyOn(Date, 'now').mockReturnValue(...)` dies with "is not a function".
 * `useRestLockAlert.test.tsx`, `shareInbox.test.ts` and `shareBell.test.tsx`
 * all do exactly that — and a suite that pins `Date.now` itself is one of the
 * suites this audit most needs to leave alone.
 *
 * So: a function, with three deliberate pieces.
 *
 * - `prototype` is `Date.prototype` ITSELF, which makes `instanceof` true in
 *   both directions for every date however it was constructed.
 * - the function's own prototype is `base`, so `parse`, `UTC` and anything
 *   else static resolve through the chain unchanged.
 * - `now` is an OWN, writable property, which is what lets `jest.spyOn` replace
 *   it the way it always could.
 */
export function shiftedDateClass(offsetMs: number, base: DateConstructor): DateConstructor {
  const shiftedNow = () => base.now() + offsetMs;

  function ShiftedDate(this: unknown, ...args: unknown[]) {
    // `Date(...)` without `new` ignores its arguments and returns the current
    // time as a string, per spec.
    if (new.target === undefined) return new base(shiftedNow()).toString();
    // Only the zero-argument form is "now". Every explicit form — ISO string,
    // epoch number, component list, another Date — is forwarded untouched,
    // which is what makes a test that passes explicit dates into a pure
    // function unaffected by any shift.
    return Reflect.construct(base, args.length === 0 ? [shiftedNow()] : args, new.target);
  }

  ShiftedDate.prototype = base.prototype;
  Object.setPrototypeOf(ShiftedDate, base);
  // `base.now()` and never `Date.now()`: once this is installed as the global,
  // `Date` IS this function, and reading `now` off it here would compound the
  // offset on every call.
  ShiftedDate.now = shiftedNow;
  // So nothing that sniffs `Date.name` sees a different answer in a shifted arm
  // than in the control one.
  Object.defineProperty(ShiftedDate, 'name', { value: 'Date', configurable: true });

  return ShiftedDate as unknown as DateConstructor;
}

/**
 * Install the shift, if one was asked for. Returns `null` when the environment
 * variable is absent or empty, in which case **nothing is patched** — that is
 * what makes an ordinary `pnpm run test:mobile` byte-for-byte the suite it was
 * before this file existed.
 *
 * A non-numeric value throws rather than being ignored: a typo'd shift that
 * silently became a no-op would report every suite green and read as "no date
 * bombs", which is the absence-as-evidence failure this repo has a section
 * about.
 */
/**
 * `Record<string, string | undefined>` and not `NodeJS.ProcessEnv`: the latter
 * requires `NODE_ENV`, so every call site in `clockShift.test.ts` would have to
 * carry a `NODE_ENV` it does not care about. `process.env` is assignable to
 * this. Caught by `typecheck:mobile`, not by the suite — jest does not
 * typecheck, so all nine tests passed while tsc reported six errors.
 */
export function installClockShift(
  env: Record<string, string | undefined> = process.env,
): ClockShift | null {
  const raw = env[CLOCK_SHIFT_ENV];
  if (raw === undefined || raw.trim() === '') return null;

  const days = Number(raw);
  if (!Number.isFinite(days)) {
    throw new Error(
      `${CLOCK_SHIFT_ENV}=${JSON.stringify(raw)} is not a number. Use a day count, e.g. 400 or -400.`,
    );
  }

  const offsetMs = days * MS_PER_DAY;
  const real = globalThis.Date;
  globalThis.Date = shiftedDateClass(offsetMs, real);

  return {
    offsetMs,
    restore: () => {
      globalThis.Date = real;
    },
  };
}
