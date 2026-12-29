import { CLOCK_SHIFT_ENV, installClockShift, shiftedDateClass } from './support/clockShift';

/**
 * H43 (#1262) — the date-bomb detector's own apparatus.
 *
 * `scripts/check-test-clock.py` decides whether a mobile suite's answer depends
 * on the calendar by running it with the clock moved forward. Everything that
 * check concludes rests on this shim doing two things and no more: moving
 * "now", and leaving explicit dates alone. If it stopped moving "now" the check
 * would pass every suite forever — the vacuous-green failure this repo has a
 * whole section about — and if it moved explicit dates too, it would report a
 * finding against every test that merely mentions a date, which is 176 files.
 *
 * So both halves are pinned here, in the suite `verify` already runs. The
 * python self-test asserts the shim is still CALLED from `jest.setup.js`; this
 * asserts that what it calls is still correct. Neither alone is enough.
 *
 * Every test below passes an explicit `base`, so this file says the same thing
 * whether or not the run it is part of is itself shifted.
 */
describe('the clock shift moves "now" and nothing else', () => {
  const DAY = 86_400_000;

  it('moves the zero-argument constructor and Date.now by the offset', () => {
    const base = Date;
    const Shifted = shiftedDateClass(400 * DAY, base);

    // Compared as a span rather than an instant: the two reads are moments
    // apart, so an equality assertion here would be the flaky kind.
    const drift = new Shifted().getTime() - base.now();
    expect(drift).toBeGreaterThan(400 * DAY - 5_000);
    expect(drift).toBeLessThan(400 * DAY + 5_000);
    expect(Shifted.now() - base.now()).toBeGreaterThan(400 * DAY - 5_000);
  });

  it('moves it backwards too, so a negative shift is a real question', () => {
    const Shifted = shiftedDateClass(-400 * DAY, Date);
    expect(Shifted.now()).toBeLessThan(Date.now() - 399 * DAY);
  });

  /**
   * The load-bearing one. #1262's scan found 176 files with absolute date
   * literals; the audit's whole claim is that most of them are fine. That claim
   * is only true because an explicit date is not touched — so if this test ever
   * goes red, every "date-independent" verdict the audit has ever printed is
   * worthless.
   */
  it('leaves an explicitly-constructed date exactly alone', () => {
    const Shifted = shiftedDateClass(400 * DAY, Date);
    expect(new Shifted('2026-08-18T09:00:00.000Z').toISOString()).toBe('2026-08-18T09:00:00.000Z');
    expect(new Shifted(1_760_000_000_000).getTime()).toBe(1_760_000_000_000);
    expect(new Shifted(2026, 7, 18).getFullYear()).toBe(2026);
  });

  /**
   * The three properties that chose this shape over a `class` and over a
   * `Proxy`. The `Proxy` version broke 3 suites / 35 tests in the control arm
   * because trapping `now` defeats `jest.spyOn(Date, 'now')` — and the suites
   * it broke are ones that pin the clock themselves, which is the group this
   * audit most needs to leave alone. See `shiftedDateClass`'s comment.
   */
  it('can be spied on, called without new, and recognises a natively-built date', () => {
    const Shifted = shiftedDateClass(400 * DAY, Date) as DateConstructor & {
      now: () => number;
    };

    // `jest.spyOn(Date, 'now')` — the form `useRestLockAlert.test.tsx`,
    // `shareInbox.test.ts` and `shareBell.test.tsx` all use in a `beforeEach`.
    const spy = jest.spyOn(Shifted, 'now').mockReturnValue(123);
    expect(Shifted.now()).toBe(123);
    spy.mockRestore();
    expect(Shifted.now()).not.toBe(123);

    // Without `new`, `Date()` is a string, not a throw.
    expect(typeof (Shifted as unknown as () => unknown)()).toBe('string');

    // Both directions, so an `instanceof` check cannot tell the arms apart.
    expect(new Date('2026-08-18T09:00:00.000Z') instanceof Shifted).toBe(true);
    expect(new Shifted('2026-08-18T09:00:00.000Z') instanceof Date).toBe(true);
    expect(Shifted.name).toBe('Date');
  });

  it('keeps Date.parse, Date.UTC and the instance methods', () => {
    const Shifted = shiftedDateClass(400 * DAY, Date);
    expect(Shifted.parse('2026-08-18T09:00:00.000Z')).toBe(Date.parse('2026-08-18T09:00:00.000Z'));
    expect(Shifted.UTC(2026, 7, 18)).toBe(Date.UTC(2026, 7, 18));
    const d = new Shifted('2026-08-18T09:00:00.000Z');
    expect(d.getUTCMonth()).toBe(7);
    expect(d instanceof Date).toBe(true);
    expect(JSON.stringify({ d })).toBe('{"d":"2026-08-18T09:00:00.000Z"}');
  });

  /**
   * A shift the shim compounded per construction would read as an enormous
   * offset and flag the whole suite. `base.now()` inside the class body rather
   * than `Date.now()` is what prevents it, and that is not obvious from
   * reading: once installed, `Date` inside the body IS the patched global.
   */
  it('does not compound the offset when it is the installed global', () => {
    const base = Date;
    const Shifted = shiftedDateClass(400 * DAY, base);
    const previous = globalThis.Date;
    globalThis.Date = Shifted as unknown as DateConstructor;
    try {
      const drift = new Date().getTime() - base.now();
      expect(drift).toBeLessThan(401 * DAY);
    } finally {
      globalThis.Date = previous;
    }
  });
});

describe('installClockShift reads the environment', () => {
  it('installs NOTHING when the variable is absent or blank', () => {
    const before = globalThis.Date;
    expect(installClockShift({})).toBeNull();
    expect(installClockShift({ [CLOCK_SHIFT_ENV]: '' })).toBeNull();
    expect(installClockShift({ [CLOCK_SHIFT_ENV]: '   ' })).toBeNull();
    // The whole reason an ordinary `pnpm run test:mobile` is unchanged.
    expect(globalThis.Date).toBe(before);
  });

  it('installs a zero offset for the control arm, which is not the same as nothing', () => {
    const before = globalThis.Date;
    const shift = installClockShift({ [CLOCK_SHIFT_ENV]: '0' });
    try {
      expect(shift?.offsetMs).toBe(0);
      // The control arm has to exercise the real code path — the subclass IS
      // installed — while reporting the same instant. Anything less is not a
      // control: #1262's failed attempt is what happens when the apparatus
      // perturbs the run and nobody checks whether it did.
      expect(globalThis.Date).not.toBe(before);
      expect(Math.abs(globalThis.Date.now() - before.now())).toBeLessThan(5_000);
    } finally {
      shift?.restore();
    }
    expect(globalThis.Date).toBe(before);
  });

  it('restores the real Date, so one worker does not poison the next test', () => {
    const before = globalThis.Date;
    const shift = installClockShift({ [CLOCK_SHIFT_ENV]: '7' });
    expect(globalThis.Date).not.toBe(before);
    shift?.restore();
    expect(globalThis.Date).toBe(before);
  });

  /**
   * A typo'd shift that silently became a no-op would report every suite green
   * and read as "no date bombs" — absence as evidence, in the one place that
   * decides whether the audit means anything.
   */
  it('throws on a value that is not a number rather than ignoring it', () => {
    expect(() => installClockShift({ [CLOCK_SHIFT_ENV]: '400days' })).toThrow(/not a number/);
    expect(() => installClockShift({ [CLOCK_SHIFT_ENV]: 'yes' })).toThrow(CLOCK_SHIFT_ENV);
  });
});

/**
 * The canary. This is the test that makes the audit's coverage claim checkable,
 * and it is the only one here whose value depends on which arm is running.
 *
 * `jest.setup.js`'s shim patches `Date` inside the test realm. `@jest/fake-timers`
 * seeds its clock from `Date.now()` in the OUTER Node realm, which the shim
 * never sees — so before `jest.config.js` carried a matching `fakeTimers.now`,
 * a suite calling `jest.useFakeTimers()` without `jest.setSystemTime(...)` ran
 * at the REAL date inside a shifted arm. Review measured it: `2028-02-02`
 * before the call, `2026-12-29` inside it, `2028-02-02` after. Nine of the 28
 * suites that fake timers here never set a system time, so a date bomb in any
 * of them was invisible to the gate — a false negative, and the exact "a check
 * that measures nothing" shape CLAUDE.md names.
 *
 * Two files have to agree for the shift to be whole, and a `.js` config cannot
 * `require` the `.ts` that parses the variable, so nothing STRUCTURAL holds
 * them together. This does, behaviourally: at any non-zero shift it fails the
 * moment either half is dropped.
 */
describe('the shift survives a jest fake-timers install', () => {
  it('does not jump when fake timers are installed without a system time', () => {
    const before = Date.now();
    jest.useFakeTimers();
    try {
      // Ten minutes, not milliseconds: `fakeTimers.now` is pinned to the RUN's
      // start while `before` is read now, and a worker can reach this suite a
      // while into a 400-suite run. Any dropped shift is at least a day —
      // 1,440 minutes — so the tolerance cannot hide one.
      expect(Math.abs(Date.now() - before)).toBeLessThan(10 * 60 * 1000);
    } finally {
      jest.useRealTimers();
    }
  });
});
