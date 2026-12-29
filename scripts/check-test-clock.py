#!/usr/bin/env python3
"""H43 (#1262) — catch a mobile test whose answer depends on what day it is run.

## The class

A mobile test with an absolute date fixture, no frozen clock, and a dependency
that reads the clock itself passes the day it is written and fails months later
with no commit anywhere near it. Three have now been found that way, each after
it had already turned `main` red: `planSync` and `nutritionTrendScreen` (H42,
#1261) and `healthConnectSync` (H47, #1281). #1262's scan listed 100 more
candidates.

**The commit that breaks one of these does not exist**, which is why no gate in
this repo could see the class: review reads a diff, and there is no diff.

## What this does

It runs the mobile suite with the clock moved FORWARD and reports any suite that
fails there but passes today. That is the question — *does this suite's outcome
depend on the calendar* — asked directly, rather than inferred from the presence
of a date literal.

Forward only, and that is a decision rather than an economy: the calendar moves
in one direction. A suite that fails with the clock moved BACK has fixtures in
its own past and "now" in its future, a state time never reaches. Three such
suites were found while writing this (`planRefused`, `foodProvenance`,
`hrZonesScreen`); all three were frozen anyway as hygiene, and none of them was
ever going to bite. Pass `--shift` to ask a different question, including a
negative one.

## The control arm, and why it is per-suite

#1262 records a failed first attempt at this: the whole suite under a clock
pushed 400 days forward, with fake timers installed globally in a `beforeEach`.
Its `+0` control arm failed **9 files on its own**, so the harness was
perturbing the suite rather than measuring it, and the shifted arm could prove
nothing. The ticket's instruction to whoever retried was: keep the control arm.

So this keeps one, and spends almost nothing on it. The shifted arm runs once
over the whole suite; then **every suite that failed in it is re-run at `+0`**.
A suite failing in both arms is not a clock finding — it is a branch that does
not pass — and is reported as such, separately, with a distinct exit code. Only
"red at the shift, green at zero" counts.

That is a real control and it is cheap because the finding set is normally
empty. It also cannot be satisfied by an inert apparatus, which is the other
half of the problem: see `--self-test`'s wiring assertion below.

## How the clock is moved

`apps/mobile/lib/__tests__/support/clockShift.ts`, installed from
`jest.setup.js`, replaces the `Date` CONSTRUCTOR — the zero-argument form and
`Date.now()` — and touches no timer API at all. That is the fix for the failed
attempt above. With `VOLA_CLOCK_SHIFT_DAYS` unset it installs nothing, so an
ordinary `pnpm run test:mobile` is the suite exactly as it was.

**An inert shim would make this check permanently, silently green**, which is
the "verify that a check can fail" trap pointed at the check itself. So
`--self-test` asserts the `require` in `jest.setup.js` is still there and that
`clockShift.ts` still exports `installClockShift`; deleting either fails here
rather than quietly disarming the gate.

## Exemptions

`SHIM_BLIND_SUITES` below. One entry today, and the reason is structural rather
than a waiver: `lib/__tests__/stuckRows.test.ts` asserts that a `stuck_since`
stamp equals the device clock at the moment a row became stuck — and that stamp
is written by a SQLite trigger calling `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
(`lib/db.ts`). SQLite's clock lives inside the database engine; neither this
shim nor `jest.setSystemTime` can reach it. So under any shift the JS-side
bound moves and the SQL-side stamp does not, and the suite fails for a reason
that has nothing to do with the calendar. Freezing it would make it WORSE, not
better — the assertion would then compare a frozen 2026 bound against a stamp
written at the real now.

An entry needs a reason, and a reason that is never used is removed: a suite
listed here that passes the shifted arm fails this check with instructions to
delete the line. That is what keeps the list from becoming the place findings
go to be forgotten.

## Exit codes

- **0** — the shifted arm found nothing but exempted suites.
- **1** — a suite is clock-dependent (red shifted, green at zero), or an
  exemption has gone stale, or the wiring self-test failed.
- **2** — a suite failed in BOTH arms. The branch does not pass; this check
  cannot measure anything until it does. Distinct on purpose: it is not a
  finding about dates.
- **3** — jest could not be run at all (missing `node_modules`, bad config).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MOBILE = ROOT / "apps" / "mobile"

CLOCK_SHIFT_ENV = "VOLA_CLOCK_SHIFT_DAYS"

# 400 days: past every "last N days/months" window this app has — the longest
# are `targetHistory.ts`'s `MAX_WINDOW_DAYS` (365) and `biometricSync.ts`'s
# `SESSION_BACKFILL_FLOOR_DAYS` (180) — and under the ~11 years at which a
# fixture date of birth starts changing an athlete's age, which produces
# findings about arithmetic rather than about windows. `--shift` overrides it,
# and `--shift 4000` has been run against the whole suite without finding more.
DEFAULT_SHIFT_DAYS = 400

# Suites the shim cannot measure, with the structural reason. See the module
# doc comment. A reason is required and a stale entry is an error.
SHIM_BLIND_SUITES = {
    "lib/__tests__/stuckRows.test.ts": (
        "stuck_since is stamped by a SQLite trigger calling strftime(...,'now') "
        "(lib/db.ts), so the stamp comes from the database engine's own clock "
        "while the test's bound comes from JS Date.now(). No JS-side shim and no "
        "jest.setSystemTime can move both, and freezing would make the mismatch "
        "permanent rather than occasional. Not a date bomb: the assertion is "
        "'the stamp is the clock at the transition', which holds at any date."
    ),
}

MIN_REASON_CHARS = 60


def read_pinned_tz() -> str:
    """The TZ `apps/mobile`'s own `test` script pins, read rather than restated.

    This exists because of a measured mistake, not for tidiness. The first run
    of this audit invoked `jest` directly and 5 suites failed — the four tracker
    suites and `sessionBodyweight` — which read exactly like five date bombs
    that had already gone off. They were nothing of the sort: `apps/mobile`'s
    `test` script pins `TZ=America/Los_Angeles`, those suites assert local clock
    times, and dropping the pin is what failed them. A harness that restates the
    zone as a literal would drift away from that script the day somebody changes
    it, and the failure would look like findings again.
    """
    pkg = json.loads((MOBILE / "package.json").read_text())
    script = pkg.get("scripts", {}).get("test", "")
    match = re.search(r"\bTZ=([A-Za-z0-9_+\-/]+)", script)
    if not match:
        raise SystemExit(
            "check-test-clock: apps/mobile/package.json's `test` script no longer "
            f"pins a TZ (it reads {script!r}). This check reads the zone from "
            "there so the two cannot drift; decide which is right and fix one."
        )
    return match.group(1)


def run_arm(shift_days: int, suites: list[str] | None, tz: str) -> dict[str, list[str]]:
    """Run jest at `shift_days` and return {suite: [failing test names]}.

    `suites` is a list of paths relative to `apps/mobile` to restrict the run
    to; `None` runs everything.
    """
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "jest.json"
        argv = ["npx", "jest", "--json", f"--outputFile={out}"]
        if suites:
            # `--runTestsByPath` takes exact paths, so a suite name that happens
            # to be a substring of another cannot pull in the wrong file.
            argv += ["--runTestsByPath", *suites]
        env = {**os.environ, "TZ": tz}
        if shift_days == 0:
            env.pop(CLOCK_SHIFT_ENV, None)
            env[CLOCK_SHIFT_ENV] = "0"
        else:
            env[CLOCK_SHIFT_ENV] = str(shift_days)
        proc = subprocess.run(argv, cwd=MOBILE, env=env, capture_output=True, text=True)
        if not out.exists():
            raise SystemExit(
                "check-test-clock: jest produced no result file. Is "
                "`pnpm install` done?\n"
                + (proc.stderr or proc.stdout)[-2000:]
            )
        report = json.loads(out.read_text())

    failures: dict[str, list[str]] = {}
    for suite in report["testResults"]:
        rel = str(Path(suite["name"]).resolve().relative_to(MOBILE.resolve()))
        failed = [t["fullName"] for t in suite["assertionResults"] if t["status"] == "failed"]
        if suite.get("status") == "failed":
            failures[rel] = failed or ["<the suite itself failed to run>"]
    return failures


def check_wiring(mobile: Path = MOBILE) -> list[str]:
    """The shim is still installed. An inert shim makes this check vacuous.

    `mobile` is a parameter only so `--self-test` can point it at a tree where
    the call is missing and show that this can fail. Everything else uses the
    default.
    """
    problems: list[str] = []
    setup = mobile / "jest.setup.js"
    shim = mobile / "lib" / "__tests__" / "support" / "clockShift.ts"
    if not shim.exists():
        problems.append(f"{shim.name} is gone — nothing can move the clock.")
    elif "export function installClockShift" not in shim.read_text():
        problems.append(
            f"{shim.name} no longer exports installClockShift — "
            "jest.setup.js's require would throw, or worse, do nothing."
        )
    if not setup.exists():
        problems.append("apps/mobile/jest.setup.js is gone.")
    else:
        # Comment-stripped, because a commented-out call passed the first
        # version — measured by review on this branch. `// require(...)` left
        # the gate reading as wired while the shift was doing nothing.
        text = "\n".join(
            line for line in setup.read_text().splitlines() if not line.lstrip().startswith("//")
        )
        if "support/clockShift" not in text or "installClockShift()" not in text:
            problems.append(
                "apps/mobile/jest.setup.js no longer calls installClockShift(). "
                "Without it VOLA_CLOCK_SHIFT_DAYS does nothing, every arm is "
                "identical, and this check is permanently and silently green."
            )
    return problems


def check_exemptions_well_formed() -> list[str]:
    problems: list[str] = []
    for suite, reason in SHIM_BLIND_SUITES.items():
        if not (MOBILE / suite).exists():
            problems.append(
                f"SHIM_BLIND_SUITES names {suite}, which does not exist. Delete the entry."
            )
        if len(reason.strip()) < MIN_REASON_CHARS:
            problems.append(
                f"SHIM_BLIND_SUITES[{suite!r}] needs a reason, not a placeholder "
                f"(got {len(reason.strip())} characters, need {MIN_REASON_CHARS})."
            )
    return problems


def classify(
    shifted: dict[str, list[str]], control: dict[str, list[str]]
) -> tuple[list[str], list[str], list[str]]:
    """Split the shifted arm's failures three ways.

    Returns (clock_dependent, broken_in_both, exempted).
    """
    clock_dependent: list[str] = []
    broken_in_both: list[str] = []
    exempted: list[str] = []
    for suite in sorted(shifted):
        if suite in control:
            broken_in_both.append(suite)
        elif suite in SHIM_BLIND_SUITES:
            exempted.append(suite)
        else:
            clock_dependent.append(suite)
    return clock_dependent, broken_in_both, exempted


def stale_exemptions(shifted: dict[str, list[str]]) -> list[str]:
    return [s for s in sorted(SHIM_BLIND_SUITES) if s not in shifted]


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--shift", type=int, default=DEFAULT_SHIFT_DAYS, help="days to move the clock")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)

    if args.self_test:
        return self_test()

    problems = check_wiring() + check_exemptions_well_formed()
    if problems:
        print("check-test-clock: FAIL — the apparatus itself is wrong:")
        for p in problems:
            print(f"  - {p}")
        return 1

    tz = read_pinned_tz()
    print(f"check-test-clock: mobile suite with the clock {args.shift:+d} days, TZ={tz}")
    shifted = run_arm(args.shift, None, tz)

    control: dict[str, list[str]] = {}
    if shifted:
        # The failing set is re-run TWICE: once shifted again, once at +0.
        #
        # The second shifted run is not redundant. The first arm runs all 402
        # suites under `maxWorkers`, and this repo has a measured
        # oversubscription flake there (`jest.config.js`'s own comment, issue
        # #409) — a `waitFor` whose budget expires because the render it waits on
        # was never scheduled. The `+0` re-run is a handful of files with no
        # contention, so a suite that flaked once in the big run and passes in
        # the small one would be reported as "depends on the calendar". Review
        # caught that. Re-running the same small set at the same shift removes
        # the contention difference, so only a suite red in BOTH shifted runs is
        # a candidate finding.
        print(f"  {len(shifted)} suite(s) failed shifted; re-running that set shifted, then at +0")
        confirmed = run_arm(args.shift, sorted(shifted), tz)
        flaked = sorted(set(shifted) - set(confirmed))
        for s in flaked:
            print(f"  not reproducible: {s} passed the shifted re-run — reading it as load, not dates")
        shifted = {k: v for k, v in shifted.items() if k in confirmed}
        if shifted:
            control = run_arm(0, sorted(shifted), tz)

    clock_dependent, broken_in_both, exempted = classify(shifted, control)
    stale = stale_exemptions(shifted)

    if broken_in_both:
        print("check-test-clock: CANNOT MEASURE — these failed at +0 as well:")
        for s in broken_in_both:
            print(f"  - {s}")
        print("  Fix the branch first; a clock finding needs a green control arm.")
        return 2

    for s in exempted:
        print(f"  exempt: {s}")
        print(f"    {SHIM_BLIND_SUITES[s]}")

    if stale:
        print("check-test-clock: FAIL — exemption(s) no longer needed:")
        for s in stale:
            print(f"  - {s} passes the shifted arm. Delete its SHIM_BLIND_SUITES entry.")
        return 1

    if clock_dependent:
        print(f"check-test-clock: FAIL — {len(clock_dependent)} suite(s) depend on the calendar:")
        for s in clock_dependent:
            print(f"  - {s}")
            for name in shifted[s][:4]:
                print(f"      {name}")
            if len(shifted[s]) > 4:
                print(f"      ... and {len(shifted[s]) - 4} more")
        print(
            "\n  Each passes today and fails with the clock "
            f"{args.shift:+d} days, so it will fail on its own one day with no "
            "commit near it.\n"
            "  Freeze the clock, using the idiom in "
            "apps/mobile/lib/__tests__/healthConnectSync.test.ts:\n"
            "    const FROZEN_NOW = new Date('....');\n"
            "    beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', "
            "'queueMicrotask'] }); jest.setSystemTime(FROZEN_NOW); });\n"
            "  A fixture computed in a `describe` body must derive from "
            "FROZEN_NOW too — that runs at collection time, before any "
            "beforeEach.\n"
            "  A component test that uses `waitFor` must fake Date ONLY; see "
            "__tests__/app/hrZonesScreen.test.tsx."
        )
        return 1

    print("check-test-clock: OK — no suite's answer depends on what day it is run.")
    return 0


# --------------------------------------------------------------------------
# Self-test


def self_test() -> int:
    """Exercise the decision logic, and assert the apparatus is still wired in.

    Runs no jest: the arms are synthetic. What it checks is the part that
    decides, plus the two ways this check could go vacuously green — an
    uninstalled shim, and an exemption list nobody prunes.
    """
    failures: list[str] = []

    def expect(label: str, got, want):
        if got != want:
            failures.append(f"  {label}: got {got!r}, want {want!r}")

    exempt = next(iter(SHIM_BLIND_SUITES))

    # A suite red shifted and green at zero is the finding this exists for.
    expect(
        "clock-dependent suite is reported",
        classify({"lib/__tests__/x.test.ts": ["t"]}, {}),
        (["lib/__tests__/x.test.ts"], [], []),
    )
    # The same suite red in BOTH arms is a broken branch, never a date finding.
    # This is the case #1262's failed attempt could not distinguish.
    expect(
        "red in both arms is not a clock finding",
        classify({"lib/__tests__/x.test.ts": ["t"]}, {"lib/__tests__/x.test.ts": ["t"]}),
        ([], ["lib/__tests__/x.test.ts"], []),
    )
    # An exempted suite is reported but does not fail the check.
    expect("exempted suite is separated", classify({exempt: ["t"]}, {}), ([], [], [exempt]))
    # An exemption whose suite passed is stale and must be removed.
    expect("stale exemption is caught", stale_exemptions({}), [exempt])
    expect("live exemption is not stale", stale_exemptions({exempt: ["t"]}), [])

    # The two vacuity traps.
    expect("wiring is intact", check_wiring(), [])
    expect("exemptions are well formed", check_exemptions_well_formed(), [])

    # A positive control for the wiring assertion: it must be able to fail. The
    # check reads files, so the only honest way to show that is to point it at
    # a tree where the call is absent.
    import shutil

    with tempfile.TemporaryDirectory() as tmp:
        fake_mobile = Path(tmp) / "apps" / "mobile"
        (fake_mobile / "lib" / "__tests__" / "support").mkdir(parents=True)
        shutil.copy(
            MOBILE / "lib" / "__tests__" / "support" / "clockShift.ts",
            fake_mobile / "lib" / "__tests__" / "support" / "clockShift.ts",
        )
        (fake_mobile / "jest.setup.js").write_text("// a setup file that forgot the shim\n")
        disarmed = check_wiring(fake_mobile)
        if not any("installClockShift()" in p for p in disarmed):
            failures.append(
                "  wiring check CANNOT FAIL: a jest.setup.js with no "
                f"installClockShift() call was accepted (reported {disarmed!r})"
            )
        # The form that actually got past the first version: the call is still
        # there, in full, behind `//`. Found by review, so it is pinned here.
        (fake_mobile / "jest.setup.js").write_text(
            "// require('./lib/__tests__/support/clockShift').installClockShift();\n"
        )
        commented = check_wiring(fake_mobile)
        if not any("installClockShift()" in p for p in commented):
            failures.append(
                "  wiring check CANNOT FAIL: a COMMENTED-OUT installClockShift() "
                f"call was accepted (reported {commented!r})"
            )

    # The TZ is read from package.json, not restated here. If that read breaks,
    # the audit silently runs in the wrong zone — which already produced five
    # false findings once.
    try:
        tz = read_pinned_tz()
    except SystemExit as exc:  # pragma: no cover - the message is the point
        failures.append(f"  TZ read failed: {exc}")
        tz = None
    if tz is not None and "/" not in tz:
        failures.append(f"  TZ read looks wrong: {tz!r}")

    if failures:
        print("check-test-clock --self-test: FAIL")
        print("\n".join(failures))
        return 1
    print("check-test-clock --self-test: OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
