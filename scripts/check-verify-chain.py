#!/usr/bin/env python3
"""Fail if a gate exists that neither `verify` nor CI runs.

## The failure this prevents

`verify` is one ~1,300-character line in `package.json` that every task appends
to. Two branches touching it always conflict — and always in a way where taking
one side looks like a correct resolution while silently deleting the other's
link.

**A dropped link is not a broken build. It is a gate that stops running while
`verify` still exits 0.** Nothing goes red. Nothing is missing from the tree.
The script is still there, still passing when invoked by hand. The next person
to find out is whoever ships the bug it existed to catch.

That is worse than the `README.md` merge trap it resembles: that one loses a
sentence, this one loses a guarantee. It happened for real on N50, where `main`
had added `check:tasks` at the front of the chain and the branch had added
`check:telemetry-parity` in the middle — either side taken wholesale drops the
other.

## What it asserts

Every **gate** — a script whose name starts with one of `GATE_PREFIXES` — must
be reachable from `verify`, unless it is named in `ALLOWED_OUTSIDE` with a
reason. Each allowed-outside gate must additionally be run **by CI**, so an
exclusion cannot quietly become a gate that runs nowhere at all.

"Reachable from `verify`" is TRANSITIVE: `typecheck:mobile` runs
`routes:mobile`, so a gate invoked inside another gate counts without being its
own link. Checking only the top-level chain would cry wolf on a correct setup,
and a checker that cries wolf is one somebody eventually silences.

### The version of this that did not work, because it is the obvious one

The first draft asserted "reachable from `verify` **or** from CI". It passed
every one of its own motivating cases: deleting `check:telemetry-parity` from
the chain, deleting `check:tasks`, deleting `lint:web` — all green, because **CI
independently runs each of them**, and CI mirrors `verify` almost exactly. The
`or CI` clause swallowed precisely the failure this script exists to detect.

It was caught by running the check in the failing direction rather than by
reading it, which is the only reason it is not in the repo. Recorded because the
reasoning that produced it is seductive: `build:web` really is deliberately
outside `verify`, so "or CI" looks like the tolerant, correct generalisation.
It is the escape hatch that makes the check unable to fail.

The exclusion list is the right shape instead: three names, each with a reason
somebody had to write, and each still required to run in CI.

## What it does not promise

Stdlib-only and syntactic, matching its siblings. **It reads names, not
behaviour**, and that limit is wider than it first looks:

- A link present but neutered — `|| true` appended — passes.
- A gate's BODY replaced with `true` passes. `"lint:web": "true"` is green
  here, and that form is likelier than the one above because it is shorter.
- It cannot know a gate is *meaningful*, only that something invokes it.

What it now does catch, after review found each of these defeating the first
version: a `#` truncating the chain, a commented-out CI step counting as CI
coverage, a bare `node …` link that is in the chain but is not a script and so
was protected by nothing, a renamed gate silently leaving the gate set, and a
generator prerequisite (`routes:mobile`) being dropped from inside another gate.
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "package.json"
CI = ROOT / ".github/workflows/ci.yml"
NIGHTLY = CI.parent / "full-suite.yml"

# What counts as a gate. Deliberately broad: the finding was about ANY gate
# silently disappearing, and `lint:web` vanishing is exactly as bad as
# `check:python` vanishing. `dev:*` and one-off tools are not gates.
GATE_PREFIXES = (
    "check:", "lint:", "typecheck:", "test:", "fmt:", "vet:", "build:",
    # `routes:` is a GENERATOR, not a check — and it is load-bearing anyway.
    # `typecheck:mobile` runs it first, and without it Expo Router's typed
    # routes are never generated, so route literals type-check against a loose
    # `Href` and everything passes (N32 shipped a button pointing at a route
    # that never existed, exactly this way). Deleting that prerequisite leaves
    # `typecheck:mobile` present, green and silently weaker. Found in review.
    "routes:",
)

# The gate count may not silently fall. Renaming a gate out of GATE_PREFIXES —
# `check:python` to `python:syntax`, say — and dropping its link retires it
# with nothing objecting, because the check only ever sees the gates that are
# still named like gates. Same floor `check-tasks-integrity.py` puts on ids.
# Raise this deliberately when a gate is genuinely retired.
WORKFLOWS = ROOT / ".github/workflows"

# Jobs that produce a check run on a pull request and have NO `package.json`
# equivalent, each with the reason it cannot have one. H46 (#1276): this file
# read `ci.yml` and nothing else, so three real PR gates were invisible to it —
# and a green local `verify` therefore meant less than it read. That hid a HIGH
# npm advisory on #1275 until somebody looked at CI by hand.
#
# A job here is NOT excused from mattering; it is excused from being runnable
# locally. The point of the manifest is that adding a fourth one is a decision
# somebody writes down, rather than a hole that opens quietly.
CI_ONLY_JOBS: dict[str, str] = {
    "Dependency review": (
        "actions/dependency-review-action compares the PR's base against its head "
        "and reports only NEWLY introduced advisories. It needs GitHub's own diff "
        "of the dependency graph, which does not exist locally. The closest local "
        "equivalent is check:new-advisories, which is why that gate exists — but "
        "it is an approximation, not this job."
    ),
    "Secret scan (Gitleaks)": (
        "Scans the pull request's full commit range, including history a local "
        "working tree may have rewritten. A local run would scan a different set "
        "of commits and could pass while CI fails."
    ),
    "Ready PRs contain work": (
        "Asserts a non-draft PR's three-dot diff against its base is non-empty. "
        "There is no PR and no base to compare against before one is opened, so "
        "the question is unanswerable locally by construction."
    ),
}

# The parser below is line-based because this repo's Python checks are
# deliberately stdlib-only (see CLAUDE.md: `verify` needs no Python toolchain
# and the CI job needs no setup-python). A hand-rolled YAML reader is fragile,
# so it is given a positive control: these jobs MUST be found, or the parse is
# reported as broken rather than as an empty world. Without that, a reader that
# silently matched nothing would make this whole section vacuous — the exact
# absence-reads-as-answer failure CLAUDE.md's "Verify that a check can fail"
# section is about, relocated into the check written to close another one.
PARSER_CONTROL = ("Backend (Go)", "Dependency review", "Secret scan (Gitleaks)")

MIN_GATES = 28

# A CI command shorter than this substring-matches by accident.
MIN_CI_COMMAND_LEN = 12

# Gates that legitimately run in neither place need a REASON, not just an
# entry. An exclusion list you can append to silently is the same hole this
# script exists to close, one level up — so every entry is a sentence somebody
# had to write, and there are none today.
ALLOWED_OUTSIDE: dict[str, str] = {
    "test:api:unit": "needs TEST_DATABASE_URL for its Postgres-backed tests, which "
                     "skip silently without it — that is deliberate for this one "
                     "(a human running `go test` locally without Postgres set up "
                     "must not be forced to provision one), so it would pass "
                     "vacuously in `verify`. CI provisions Postgres and runs the "
                     "same suite via `test:api:all` (see SUBSUMED_BY below).",
    "test:api:integration": "needs a real Postgres and FAILS (rather than skips) "
                     "without one — see #546 — which is exactly what must not "
                     "happen inside `verify` for a contributor with no local "
                     "Postgres. CI runs `test:api:all`, the superset that also "
                     "covers this (see SUBSUMED_BY below).",
    "test:api:all": "same reason as `test:api:integration` (superset of it: also "
                     "fails on any unexpected skip, see #546). CI runs it directly.",
    "build:web": "slow, and CI runs it. `verify` is the fast local gate.",
    "build:admin": "slow, and CI runs it. `verify` is the fast local gate.",
}

# Some ALLOWED_OUTSIDE gates run the exact same underlying `go test` invocation
# as another gate this dict ALSO lists — CI runs the superset once rather than
# the same backend suite twice for no new information. Checking each gate's
# OWN command text against CI would therefore report both as orphaned, which
# is wrong: the work genuinely happens in CI, just under a different name.
# Mapped explicitly, gate -> the gate whose CI coverage vouches for it, so
# this stays honest about *which* command was actually found — an inferred or
# fuzzy relationship here would be exactly the kind of check that cries wolf
# on a correct setup, or worse, stops crying wolf on a real one.
SUBSUMED_BY: dict[str, str] = {
    "test:api:unit": "test:api:all",
    "test:api:integration": "test:api:all",
}


def script_deps(body: str) -> set[str]:
    """Script names a body invokes, so coverage can be transitive."""
    return set(re.findall(r"pnpm run ([\w:.-]+)", body))


def reachable_from(entry: str, scripts: dict[str, str]) -> set[str]:
    """Every script `entry` runs, directly or through another script."""
    seen: set[str] = set()
    stack = [entry]
    while stack:
        name = stack.pop()
        for dep in script_deps(scripts.get(name, "")):
            if dep not in seen:
                seen.add(dep)
                stack.append(dep)
    return seen


def strip_comments(text: str) -> str:
    """Drop whole-line YAML comments before matching.

    The first version substring-matched the RAW workflow, so a step commented
    out still counted as CI running it — meaning `build:web` could be removed
    from CI entirely and this check would stay green, because the words were
    still on the page. That is failing OPEN, and the docstring claimed it
    failed safe. Both are fixed. Found in review.
    """
    return "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("#"))


def gate_runs_in_ci(gate: str, body: str, ci_text: str) -> bool:
    """Whether CI runs this gate — by alias OR by the command behind it.

    CI mostly says `pnpm run <gate>`, but not always: the backend job's Test
    step runs `python3 scripts/check-api-tests.py --mode all` directly (#546),
    which IS `test:api:all` — it just never names it via `pnpm run`. Matching
    only the alias reports that as an orphan, and a checker that cries wolf on
    a correct setup is one somebody eventually silences. Found on this
    script's very first run, against the backend job's previous bare
    `go test -p 1 -timeout 3m ./...`.

    The command comparison strips a leading `cd <dir> &&`, since CI sets a
    working directory instead. It is a heuristic and it fails SAFE: a command
    it cannot match produces a loud orphan report rather than a silent pass.
    """
    if f"pnpm run {gate}" in ci_text:
        return True
    command = re.sub(r"^\s*cd\s+\S+\s*&&\s*", "", body).strip()
    # A short body substring-matches too easily — `true`, `go vet ./...` and
    # `go build ./...` all appear in this workflow already, so a future
    # placeholder-length exclusion would match for free.
    return len(command) >= MIN_CI_COMMAND_LEN and command in ci_text


def pr_triggered_jobs() -> dict[str, str]:
    """Every job that produces a check run on a pull request: name -> workflow file.

    Line-based, stdlib-only, and therefore fragile — which is why `main` runs
    PARSER_CONTROL against the result rather than trusting it. Two things it
    must get right, both of which a naive reader gets wrong:

    - YAML 1.1 parses a bare `on:` as the boolean true, so a real YAML loader
      would need `doc.get(True)`. Reading the text sidesteps that, but means
      finding the `on:` block's extent by indentation.
    - A job's check-run name is its `name:` if it has one, else its key. Only
      the top level of `jobs:` counts; a `name:` nested under `steps:` is a
      step name and is not a check run.
    """
    found: dict[str, str] = {}
    if not WORKFLOWS.is_dir():
        return found

    for wf in sorted(WORKFLOWS.glob("*.yml")):
        lines = wf.read_text().splitlines()

        # --- does it trigger on pull_request? ---
        on_pr = False
        in_on = False
        for line in lines:
            if line.startswith("on:"):
                in_on = True
                # The inline forms: `on: pull_request` and `on: [push, pull_request]`
                if "pull_request" in line:
                    on_pr = True
                continue
            if in_on:
                stripped = line.strip()
                # The block ends at the next column-0 key.
                if line and not line[0].isspace() and stripped and not stripped.startswith("#"):
                    break
                if stripped.startswith("pull_request:") or stripped in ("pull_request", "- pull_request"):
                    on_pr = True
        if not on_pr:
            continue

        # --- top-level job names ---
        in_jobs = False
        key = None
        for line in lines:
            if line.startswith("jobs:"):
                in_jobs = True
                continue
            if not in_jobs:
                continue
            if line and not line[0].isspace() and line.strip() and not line.strip().startswith("#"):
                break  # a column-0 key after `jobs:` ends the section
            indent = len(line) - len(line.lstrip())
            stripped = line.strip()
            if indent == 2 and stripped.endswith(":") and not stripped.startswith("#"):
                if key is not None:
                    found.setdefault(key, wf.name)   # previous job had no `name:`
                key = stripped[:-1]
            elif indent == 4 and stripped.startswith("name:") and key is not None:
                found[stripped[len("name:"):].strip().strip("'\"")] = wf.name
                key = None
        if key is not None:
            found.setdefault(key, wf.name)

    return found


def main() -> int:
    scripts: dict[str, str] = json.loads(PKG.read_text())["scripts"]
    if "verify" not in scripts:
        print("package.json has no `verify` script — see this script's docstring.", file=sys.stderr)
        return 1

    covered = reachable_from("verify", scripts)
    ci_text = strip_comments(CI.read_text()) if CI.exists() else ""
    # Pull requests run the slim suite, so the full backend run lives in the
    # nightly workflow; a gate run there still runs.
    if ci_text and NIGHTLY.exists():
        ci_text += strip_comments(NIGHTLY.read_text())
    if not ci_text:
        print(f"{CI} is missing or empty; cannot check CI coverage.", file=sys.stderr)
        return 1

    # A `#` makes the rest of a shell line a comment, so the chain stops there
    # and exits 0 — while `script_deps` regexes over the raw string and still
    # reports every name after it as covered. One inserted character turns
    # twenty-six gates into five with nothing red anywhere, and it is the most
    # plausible artifact of a hand-edit on a 1,300-character line. Categorically
    # worse than the `|| true` case, which neuters one link rather than all of
    # them. Found in review.
    commented = sorted(n for n in covered | {"verify"} if "#" in scripts.get(n, ""))
    if commented:
        print("these scripts contain a `#`, which silently truncates the rest "
              "of the command:\n", file=sys.stderr)
        for name in commented:
            print(f"  {name}  ->  {scripts[name][:70]}", file=sys.stderr)
        print("\nEverything after it stops running while the script still exits 0.",
              file=sys.stderr)
        return 1

    gates = sorted(n for n in scripts if n.startswith(GATE_PREFIXES))
    if len(gates) < MIN_GATES:
        print(
            f"only {len(gates)} gates found, expected at least {MIN_GATES}.\n"
            "A gate renamed out of GATE_PREFIXES is retired silently — the check "
            "stops seeing it rather than reporting it.\nIf a gate was deliberately "
            "removed, lower MIN_GATES in the same commit.",
            file=sys.stderr,
        )
        return 1

    if not gates:
        # Never correct, and it would otherwise pass vacuously — the same
        # empty-comparison hole the telemetry parity check closes.
        print("no gates found in package.json, which is never right.", file=sys.stderr)
        return 1

    missing: list[str] = []
    unrun: list[str] = []
    for gate in gates:
        if gate in covered:
            continue
        if gate not in ALLOWED_OUTSIDE:
            missing.append(gate)
            continue
        # A gate whose CI coverage is vouched for by another gate's command
        # (see SUBSUMED_BY) is checked against THAT gate's body instead of its
        # own — CI genuinely runs the work, just once, under the other name.
        vouching_gate = SUBSUMED_BY.get(gate, gate)
        if vouching_gate not in scripts:
            unrun.append(gate)
        elif not gate_runs_in_ci(vouching_gate, scripts[vouching_gate], ci_text):
            # Excluded from `verify` AND absent from CI: the exclusion has
            # become the hole. This is what stops ALLOWED_OUTSIDE turning into
            # the place inconvenient gates go to die.
            unrun.append(gate)

    stale = sorted(g for g in ALLOWED_OUTSIDE if g not in scripts)
    # A SUBSUMED_BY entry pointing at a gate that no longer exists (or that
    # ALLOWED_OUTSIDE no longer excludes) is the same silent weakening as a
    # stale ALLOWED_OUTSIDE entry, one level removed: the vouching-for
    # relationship would quietly stop meaning anything.
    stale += sorted(
        f"{gate} -> {target} (target missing or not itself excluded)"
        for gate, target in SUBSUMED_BY.items()
        if target not in ALLOWED_OUTSIDE or target not in scripts
    )

    if missing or unrun or stale:
        if missing:
            print("these gates are NOT in the `verify` chain:\n", file=sys.stderr)
            for gate in missing:
                print(f"  {gate}  ->  {scripts[gate][:70]}", file=sys.stderr)
            print(
                "\nA gate missing from the chain is not a failing build — it is a "
                "check that silently stopped running, while `verify` still exits 0."
                "\nAdd it to `verify`, or add it to ALLOWED_OUTSIDE with a reason "
                "(and make sure CI runs it).",
                file=sys.stderr,
            )
        if unrun:
            print("\nthese gates are excluded from `verify` but CI does not run them "
                  "either:\n", file=sys.stderr)
            for gate in unrun:
                print(f"  {gate}  ({ALLOWED_OUTSIDE[gate]})", file=sys.stderr)
        if stale:
            # An entry for a script nobody has is a silent weakening: it looks
            # like a considered exclusion and guards nothing.
            print("\nALLOWED_OUTSIDE names scripts that do not exist:\n", file=sys.stderr)
            for gate in stale:
                print(f"  {gate}", file=sys.stderr)
        return 1

    # ---- H46 (#1276): the workflow-only gates this check could not see ----
    jobs = pr_triggered_jobs()

    # A fragile parser needs a positive control: zero matches must read as
    # "the reader is broken", never as "there are no PR gates".
    unseen = [j for j in PARSER_CONTROL if j not in jobs]
    if unseen:
        print(
            "the workflow reader did not find these known PR jobs:\n\n  "
            + "\n  ".join(unseen)
            + "\n\nThat means the reader is broken, not that the jobs are gone. "
            "It is line-based by design (stdlib only), so a formatting change in "
            ".github/workflows/ can break it — fix the reader rather than the "
            "control, which exists precisely so this fails loudly.",
            file=sys.stderr,
        )
        return 1

    # The two checks must agree about how many check runs a PR gets. They
    # derive it from different places — this one parses the workflows, and
    # check-ci-checks.py carries a measured literal — so a disagreement means
    # one of them has gone stale, and neither can be trusted until it is
    # resolved. Cross-checking them is the only thing that notices.
    detector = ROOT / "scripts/check-ci-checks.py"
    if detector.exists():
        m = re.search(r"^EXPECTED_CHECK_RUNS\s*=\s*(\d+)", detector.read_text(), re.M)
        if m and int(m.group(1)) != len(jobs):
            print(
                f"this script parses {len(jobs)} PR-triggered job(s) from "
                f".github/workflows/, but check-ci-checks.py's "
                f"EXPECTED_CHECK_RUNS says {m.group(1)}.\n"
                "One of the two is stale. Adding a PR-triggered job means "
                "updating that constant in the same commit; removing one means "
                "lowering it.",
                file=sys.stderr,
            )
            return 1

    # Every PR job either runs work `verify` also runs (the ci.yml jobs, each of
    # which shells out to a package.json gate) or is declared CI-only with a
    # reason. A new workflow that does neither is the H46 hole reopening.
    undeclared = sorted(
        name for name, wf in jobs.items()
        if wf != "ci.yml" and name not in CI_ONLY_JOBS
    )
    if undeclared:
        print(
            "these jobs produce a check run on every PR, are not part of ci.yml, "
            "and are not declared CI-only:\n\n  "
            + "\n  ".join(f"{n}  <- {jobs[n]}" for n in undeclared)
            + "\n\nA green local `verify` does not cover them, and nothing says so. "
            "Either give the gate a package.json equivalent in the `verify` chain, "
            "or add it to CI_ONLY_JOBS with the reason it cannot have one.",
            file=sys.stderr,
        )
        return 1

    # A manifest entry for a job nobody runs any more looks like a considered
    # exclusion and guards nothing — the same staleness ALLOWED_OUTSIDE checks
    # for one level up.
    phantom = sorted(n for n in CI_ONLY_JOBS if n not in jobs)
    if phantom:
        print(
            "CI_ONLY_JOBS names jobs that no PR-triggered workflow declares:\n\n  "
            + "\n  ".join(phantom)
            + "\n\nEither the job was renamed (update the entry) or removed "
            "(delete it). A stale entry excuses a gate that does not exist.",
            file=sys.stderr,
        )
        return 1

    outside = sorted(g for g in gates if g not in covered)
    print(
        f"verify chain ok — {len(gates)} gates, {len(gates) - len(outside)} in the chain, "
        f"{len(outside)} excluded and run by CI"
        + (f" ({', '.join(outside)})" if outside else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
