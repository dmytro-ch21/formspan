#!/usr/bin/env python3
"""Fail if a pull request has not actually been checked — count the runs, never the failures.

## The failure this prevents

**Zero CI check runs and five green ones are the same picture** in every place a
session normally looks. `gh pr view` reports no failing checks, because there
are none — there is nothing. `statusCheckRollup` is an empty list, which reads
as "nothing wrong". `mergeStateStatus` does not distinguish them either. So the
one question that decides whether code ships — *was this verified?* — is
answered by an absence, and absence is not evidence.

That is not hypothetical. N65 (#368) records a branch that took four
`synchronize` pushes and a `reopened` event and received **zero** runs for each,
while three sibling branches and `main` ran normally in the same minutes. The
only run it ever had was on its empty claim commit. Every commit carrying real
work went unchecked, and nothing anywhere said so.

So this script asserts the **positive**: the checks CI declares actually exist
on the commit GitHub thinks is the head of the pull request.

## The cause, which is now known — see the N65 entry in docs/decisions/history.md

A `pull_request` workflow does not run on your branch. It runs on
`refs/pull/N/merge`, the commit GitHub makes by merging your head into the base.
**When the pull request conflicts with its base, that merge commit cannot exist,
so no NEW workflow run is created** — silently, with no failure, no annotation
and no check.

**"No new run", not "no runs".** The distinction is load-bearing and was got
wrong here first: runs already created are never withdrawn, so a pull request
can carry a full set of green checks *and* be conflicting. See `diagnose`, which
measures that case and is why `EXIT_STALE` exists.

Measured on the branch in #368: it merged cleanly at 22:09Z and got its run; six
minutes later `main` moved and the branch began conflicting in `docs/TASKS.md`
and `docs/testing/functional-scenarios.md`; from there every push and the
close/reopen produced nothing; the force-push that rebased it onto current
`main` produced a full five within four seconds. Confirmed prospectively on a
deliberately conflicting throwaway pull request (#393), which received zero runs
while `mergeable` read `CONFLICTING` — and again unprompted on this script's own
pull request (#390) while it was under review.

Hence the remedy this script prints when it finds zero:
`git fetch origin && git rebase origin/main && git push --force-with-lease`.

## What it asserts

1. Every check CI declares for a pull request is **present by name** on the head
   commit, and the raw run count is reported alongside — the count is the number
   #368's acceptance criteria name, the name set is the strictly stronger test
   (four of five present is a count of 4, but it is also a *named* absence).
2. It reads the pull request's **`headRefOid`** (REST's `head.sha`, the same
   field — see "It spends no GraphQL" below), never the newest run on the
   branch. `gh run list --branch` will happily hand you a green run for a commit
   two pushes ago, which is the same absence-reads-as-answer failure wearing a
   green tick.
3. Nothing has failed, nothing was SKIPPED, and nothing is still running. Each
   gets its own exit code, because "not finished", "did not run" and "went red"
   are three different answers: `1` nothing ran / a check missing / a check
   skipped, `2` something failed, `3` still pending, `4` could not ask GitHub.
4. The green, if green, is about the PRESENT. A full set of passing checks on a
   pull request that is now CONFLICTING describes a merge commit that no longer
   exists — `5`, `EXIT_STALE`. Nothing else in any GitHub surface flags that
   state, and every one of them calls it ready to merge.
5. It was actually ASKED something. A bad invocation makes no claim about CI at
   all, so it exits `64` (`EXIT_USAGE`, BSD's `EX_USAGE`) and not argparse's
   default `2` — which this script publishes as "a check went red" (T12, #1382).

Expected checks are derived from the workflow files rather than hardcoded, and
cross-checked against `EXPECTED_CHECK_RUNS`, a literal somebody measured: if the
two disagree the script **refuses to run** rather than trusting either. So a new
CI job does not raise the bar by itself — it turns `check:ci-detector` red until
the constant is bumped in the same commit, which is the intended cost. A parser
that silently found one job would otherwise make this whole check vacuous.

## It spends no GraphQL (H27, #1099)

Every session in this fleet authenticates as ONE GitHub account, so they share
ONE GraphQL budget of 5,000 points an hour. On 2026-09-11 it ran out twice
within an hour, and while it is out, `gh pr create`, `gh pr merge`, closing-
reference checks and the old version of this script fail for every session at
once. This script is the call every session repeats, so it reads everything
over REST, which is a separate quota:

- the pull request from `GET /repos/{o}/{r}/pulls/{n}`, whose `head.sha` is the
  `headRefOid` above and whose `mergeable`/`mergeable_state` feed `diagnose`;
- a branch's pull request from the list endpoint, filtered by `head`;
- the repository from `GITHUB_REPOSITORY`, or `origin`'s URL, never
  `gh repo view`;
- the check runs, as it always did.

`gh_rest` refuses a GraphQL path, and `--self-test` reads this file to make sure
nothing calls `gh` around it. The REST→GraphQL mapping was measured, not
assumed — see `facts_from_rest`.

**`gh api rate_limit` misreports that budget.** It said 5000 remaining while a
real query was refused with 0. Read the true figure from a request's own
headers: `gh api graphql -i -f query='{viewer{login}}' | grep -i x-ratelimit`.

**REST's `mergeable: null` window (H29, #1113).** GitHub recomputes mergeability
when the base moves — exactly when a green set goes stale — and REST reads `null`
until it has finished. Seconds after a merge to `main` on 2026-09-11, REST read
`null` for a pull request GraphQL still, correctly, called CONFLICTING: the old
script exited 5, a single REST read exits 0. So `resolve_pull` re-reads an open
pull request after 2s, 3s and 5s before `null` is allowed to become UNKNOWN.
Still REST, still through `gh_rest`, and a closed pull request is never waited on.

## What it does not promise

- **It cannot tell you a check was meaningful**, only that it ran and concluded.
  A job whose steps were all deleted still reports `success`.
- **It is not a gate in `verify`.** `verify` runs before a pull request exists
  and must work offline; this needs the network and an authenticated `gh`. Its
  `--self-test` mode is the part that runs in `verify`, and that mode proves the
  decision logic still rejects the zero-run case rather than proving anything
  about any pull request.
- **It cannot see a check the local tree does not declare.** The expected set is
  parsed from *your* working copy while the runs come from the remote head, so
  pointing `--pr` at somebody else's branch compares their runs to your
  `ci.yml`. A run they have and you do not is reported as a `note:`, never a
  failure.
- **A new CI job does not raise the bar silently — it stops the script.** The
  derivation and `EXPECTED_CHECK_RUNS` disagree, which is a loud refusal by
  design; bump the constant in the same commit.
- It reads `mergeable` for the diagnosis, and GitHub computes that lazily — an
  `UNKNOWN` immediately after a push means "ask again in a moment", not "fine".
- **It needs Python 3.10+** for its `X | None` annotations, as several of its
  siblings in `scripts/` already do. `check:python` cannot catch that: 3.9's
  `ast.parse` accepts PEP 604 as *syntax* and the failure is at import.
"""

import argparse
import contextlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS = ROOT / ".github/workflows"

# Measured 2026-08-20 against a green run on `main` (11c230d): five check runs,
# one per CI job. Cross-checked below against the jobs actually declared in the
# workflow files — this literal exists so a parser that silently finds nothing
# cannot make the whole check vacuous, which is the way a detector most often
# dies. If CI genuinely gains or loses a job, change this in the same commit.
#
# 6 -> 8 on N166 (#543): `.github/workflows/dependency-review.yml` and
# `.github/workflows/gitleaks.yml` each added one `pull_request`-triggered
# job ("Dependency review", "Secret scan (Gitleaks)"). `codeql.yml`, added in
# the same PR, deliberately does NOT trigger on `pull_request` (see that
# workflow's header) and so contributes nothing here.
EXPECTED_CHECK_RUNS = 8

# A check run that actually did the work. ONLY `success`.
#
# This set held `skipped` and `neutral` for one draft, on the reasoning that
# neither means "failed" — and review measured what that bought: five jobs
# concluding `skipped` made this script print "all declared checks ran and
# passed" and exit 0. That is this script's own central claim being false in
# precisely the shape it exists to catch, and it is reachable in one edit (a
# job-level `if:` on the five jobs still derives all five names, so the count
# cross-check does not fire either). A skipped check did not run.
#
# `skipped` is therefore NOT-CHECKED, not FAILED, because it is the same
# category as a missing run: nothing verified anything. Everything else
# non-success is reported with its conclusion named, so a `neutral` reads as
# `neutral` rather than being silently forgiven.
GOOD_CONCLUSIONS = {"success"}
DID_NOT_RUN_CONCLUSIONS = {"skipped"}

EXIT_OK = 0
EXIT_NOT_CHECKED = 1  # zero runs, a declared check missing, or skipped — the N65 case
EXIT_FAILED = 2  # the checks ran and something is red
EXIT_PENDING = 3  # the checks ran and have not finished
EXIT_ERROR = 4  # we could not ask GitHub at all — deliberately NOT 1
# Every declared check is present and green, and the pull request is
# CONFLICTING. Its own code, because it is the one state a human reads as
# "ready to merge" while it is not: see `diagnose`.
EXIT_STALE = 5

# I was called wrong — nothing was checked, and no claim is made about CI.
#
# 64 is BSD's `EX_USAGE` (`sysexits.h`), chosen because it collides with none
# of 0-5 above. It has to be stated as a constant and asserted, because the
# default is a COLLISION: `argparse.ArgumentParser.error` exits **2**, which
# this script publishes as EXIT_FAILED, "the checks ran and something is red"
# (T12, #1382).
#
# Measured 2026-09-11 while merging #1115, and again on 2026-12-31:
#
#     $ pnpm run ci:checks -- --pr 1115
#     check-ci-checks.py: error: unrecognized arguments: -- --pr 1115
#     $ echo $?
#     2
#
# pnpm forwards the `--` separator literally to this script, so that typo is
# the one a caller reaches for out of habit. Two readings, both wrong, and the
# second is the worse: a caller that branches on 2 goes and hunts a red check
# that never existed, and a wrapper treating only 0 as pass records the run as
# checked-and-not-green when NOTHING WAS EVER CHECKED. That is this file's own
# subject — absence read as an answer — arriving in its exit code.
#
# Same reasoning as EXIT_ERROR's comment in `main`, one step further out: "I
# could not ask GitHub" and "GitHub says nothing ran" must not share a code,
# and neither may "you did not ask me anything I understand".
EXIT_USAGE = 64

# Every exit code this script can produce, and what each means to a caller
# that branches on it. `self_test` scans this module for every `EXIT_*` name
# and asserts their VALUES are distinct and that each appears here — so a
# future code cannot be added on top of an existing one, which is the bug
# T12 is, in general form.
#
# The first draft asserted `len(set(EXIT_MEANINGS)) != len(EXIT_MEANINGS)`,
# which can never be true: dict keys are unique by construction, so the guard
# validated something Python had just guaranteed. Caught by `ac-verifier` on
# this change's own pre-merge gate, which added `EXIT_NEW = 2` with its own
# entry here and watched the self-test stay green — CLAUDE.md's "two
# check-digit guards validating arithmetic the code had just performed itself,
# so they were true by construction", arriving in the fix for a collision.
EXIT_MEANINGS = {
    EXIT_OK: "every declared check ran and passed",
    EXIT_NOT_CHECKED: "nothing ran, a declared check is missing, or one was skipped",
    EXIT_FAILED: "the checks ran and something is red",
    EXIT_PENDING: "the checks ran and have not finished",
    EXIT_ERROR: "could not ask GitHub at all",
    EXIT_STALE: "green, but the pull request is CONFLICTING",
    EXIT_USAGE: "bad arguments — nothing was checked and nothing is claimed",
}


class UsageExitParser(argparse.ArgumentParser):
    """An `ArgumentParser` whose usage errors do not land on EXIT_FAILED.

    `error()` is argparse's single funnel for every usage failure — an
    unrecognized argument, a missing value, a mutually-exclusive pair — and
    stock argparse ends it with `self.exit(2, ...)`. See EXIT_USAGE above for
    what 2 means here.
    """

    def error(self, message: str):  # noqa: D102 — argparse's own contract
        # Usage first, then the message, both on stderr, exactly as argparse
        # does it: the point is to change the CODE, not to take away the
        # diagnosis somebody needs in order to fix the call.
        self.print_usage(sys.stderr)
        self.exit(EXIT_USAGE, f"{self.prog}: error: {message}\n")

    def exit(self, status: int = 0, message: str | None = None):  # noqa: D102
        # Defense in depth, for a path `error()` does not funnel. No such path
        # exists in CPython's argparse today — every usage failure routes
        # through `error()`, which is why the override above is the fix — but a
        # future argparse calling `self.exit(2, ...)` directly would restore
        # the exact collision this class exists to remove, silently and with a
        # green self-test. `--help` and `--version` exit 0 and are untouched.
        if status == EXIT_FAILED:
            status = EXIT_USAGE
        super().exit(status, message)


def build_parser() -> argparse.ArgumentParser:
    """The parser `main` uses — a function so `self_test` exercises THAT one.

    A vector that built its own `UsageExitParser` would prove the class and
    nothing about this script. Same wiring lesson as the `pr_facts`/
    `resolve_pull` check in `self_test` (H29), which was added for exactly
    that reason.

    **The factory alone is not enough, and saying so was this change's own
    first mistake.** It catches a change inside itself; it cannot catch `main`
    ceasing to call it, which `ac-verifier` measured on the pre-merge gate by
    inlining a plain `ArgumentParser` in `main` and watching every vector stay
    green. `self_test` therefore drives `main` itself as well.
    """
    parser = UsageExitParser(
        description="Assert a pull request's head commit really was checked."
    )
    # Mutually exclusive: with both, `--sha` used to win silently and answer a
    # question nobody asked — and it skips the conflict diagnosis, so the answer
    # was quieter as well as wrong. Found in review.
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--pr", help="pull request number (default: the current branch's)")
    target.add_argument(
        "--sha",
        help="check a raw commit instead of a pull request — no headRefOid "
        "resolution and no conflict diagnosis",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="exercise the decision logic offline; this is what `verify` runs",
    )
    return parser


# --------------------------------------------------------------------------
# H18's revisit trigger, counted rather than remembered (L17, #1091)
# --------------------------------------------------------------------------
#
# H18 (#983) accepted that `docs/decisions/history.md` conflicts server-side,
# and wrote down when to stop accepting it: "if a single PR needs four or more
# rebase cycles again". Nothing counted, so the trigger could only fire if
# somebody reread CLAUDE.md at the right moment — the same shape as N456's latch
# that nobody could release.
#
# So every time this script sees a pull request CONFLICTING, it records the
# (pull request, head commit) pair, once. A conflict forces a rebase, a rebase
# makes a new head, and the next conflict is seen at that new head — so the
# number of DISTINCT heads a pull request has been seen conflicting at is its
# rebase-cycle count. Re-running on the same head adds nothing.
#
# The log lives in git's COMMON directory, which every worktree of this clone
# shares and which is never versioned: no credential, no repo setting, no
# server state, and one count across all worktrees. It is advisory: it never
# changes the exit code, because a counter that can fail a merge gate would be
# a gate nobody agreed to.
#
# Not counted: H18's other half, "a week's PRs average more than one". That
# needs every session's observations of every PR, which a local log cannot
# see, and is still honour-system. Said so here so nobody believes otherwise.
#
# And two limits on what it DOES count, found in review:
#   - OBSERVATION-based. A conflicting head counts only if this script runs
#     while it is conflicting. A session that sees DIRTY in `gh pr view` and
#     rebases straight away leaves no record, so the count is a floor.
#   - CAUSE-agnostic. It cannot tell a history.md append conflict from any
#     other, so the trigger can fire for a pull request whose conflicts H18
#     never discussed. In this repo the append conflicts dominate, which is why
#     the count is still the right signal, but read the conflicting files
#     before acting on the trigger.
REBASE_CYCLE_THRESHOLD = 4
CONFLICT_LOG_NAME = "vola-conflict-cycles.log"

REMEDY = (
    "  git fetch origin && git rebase origin/main && git push --force-with-lease"
)


# --------------------------------------------------------------------------
# What CI declares
# --------------------------------------------------------------------------


def strip_comments(text: str) -> str:
    """Drop whole-line YAML comments.

    Same reason as `check-verify-chain.py`: a commented-out job must not count
    as a job CI runs.

    **It changes nothing about today's `ci.yml`** — measured, `pull_request`
    appears there exactly once and not in a comment, and the file has no
    column-0 comments at all, so replacing this with the identity function
    leaves the parse byte-identical. An earlier version of this docstring
    claimed the opposite; review measured it. It is kept because a column-0
    comment inside the `on:` block would otherwise trip
    `triggers_on_pull_request`'s "left the block" test and silently drop the
    whole workflow — and `self_test` has a fixture for exactly that, so the
    guard is not resting on this paragraph.
    """
    return "\n".join(l for l in text.splitlines() if not l.lstrip().startswith("#"))


def triggers_on_pull_request(text: str) -> bool:
    """Whether this workflow's `on:` block includes `pull_request`.

    Handles both the block form used by `ci.yml` and the inline list form. The
    match is confined to the `on:` block on purpose: a job step that mentions
    `pull_request` (or a `github.event_name` comparison) must not enrol an
    unrelated workflow into the expected set.
    """
    lines = text.splitlines()
    inside = False
    for line in lines:
        if re.match(r"^on:\s*(\[.*\])?\s*$", line):
            inline = re.match(r"^on:\s*\[(.*)\]\s*$", line)
            if inline:
                return "pull_request" in [t.strip() for t in inline.group(1).split(",")]
            inside = True
            continue
        if inside:
            if line.strip() == "":
                continue
            if not line.startswith(" "):  # left the `on:` block
                return False
            if re.match(r"^  pull_request:\s*$", line):
                return True
    return False


def job_names(text: str) -> list[str]:
    """The `name:` of every top-level job, in declaration order.

    Indentation does the disambiguating: a job key is exactly two spaces deep
    and its `name:` exactly four, while a step's `name:` is deeper and preceded
    by a `-`. That is narrow enough to be wrong if the file is ever reformatted,
    which is why the caller cross-checks the total against a measured literal
    instead of trusting this alone.
    """
    lines = text.splitlines()
    try:
        start = next(i for i, l in enumerate(lines) if l.rstrip() == "jobs:")
    except StopIteration:
        return []

    names: list[str] = []
    current: str | None = None
    for line in lines[start + 1 :]:
        if line.strip() == "":
            continue
        if not line.startswith(" "):  # a new top-level key ended `jobs:`
            break
        key = re.match(r"^  ([A-Za-z0-9_-]+):\s*$", line)
        if key:
            current = key.group(1)
            names.append(current)  # replaced by `name:` below if one is given
            continue
        named = re.match(r"^    name:\s*(.+?)\s*$", line)
        if named and current is not None and names:
            names[-1] = named.group(1).strip("\"'")
    return names


def expected_check_names() -> tuple[list[str], list[str]]:
    """(names, problems) — the checks a pull request should receive."""
    problems: list[str] = []
    if not WORKFLOWS.is_dir():
        return [], [f"{WORKFLOWS} does not exist; cannot tell what CI declares."]

    names: list[str] = []
    for path in sorted(WORKFLOWS.glob("*.yml")) + sorted(WORKFLOWS.glob("*.yaml")):
        text = strip_comments(path.read_text())
        if not triggers_on_pull_request(text):
            continue
        # No `$` anchor: `matrix: {node: [20, 22]}` on one line is still a
        # matrix, and the anchored form missed it. Review measured that gap —
        # the outcome was safe (the runs come back named `Mobile (Expo) (20)`,
        # so they read as MISSING) but the message was wrong, printing N65's
        # rebase remedy for what is really a parser limitation.
        if re.search(r"^\s+matrix:", text, re.MULTILINE):
            # A matrix fans one job out into several check runs with generated
            # names, so counting job keys would under-report and the name set
            # would be wrong. Refuse rather than report a number that is quietly
            # too low, which is exactly the failure this script exists to catch.
            problems.append(
                f"{path.name} uses a job matrix, which this parser cannot expand.\n"
                "Teach it, or the expected check set is silently too small."
            )
        names.extend(job_names(text))

    if not names and not problems:
        problems.append(
            "no pull_request-triggered jobs found in .github/workflows.\n"
            "That is never right here, and it would make this check pass on "
            "any pull request at all."
        )
    if names and len(names) != EXPECTED_CHECK_RUNS:
        problems.append(
            f"the workflows declare {len(names)} pull_request check(s) "
            f"{names}, but EXPECTED_CHECK_RUNS is {EXPECTED_CHECK_RUNS}.\n"
            "One of the two is stale. If CI genuinely gained or lost a job, "
            "update the constant in the same commit; otherwise the parser in "
            "this script has stopped reading the workflow correctly."
        )
    return names, problems


# --------------------------------------------------------------------------
# The decision, kept pure so `--self-test` can exercise it offline
# --------------------------------------------------------------------------


def evaluate(expected: list[str], runs: list[dict]) -> tuple[int, list[str]]:
    """Decide whether a commit has really been checked.

    `runs` is the `check_runs` array from
    `GET /repos/{owner}/{repo}/commits/{sha}/check-runs`, so each element has
    `name`, `status` and `conclusion`.
    """
    out: list[str] = []

    if not expected:
        return EXIT_NOT_CHECKED, [
            "no expected checks were derived, so there is nothing to compare "
            "against and this check would pass on anything."
        ]

    out.append(f"check runs on this commit: {len(runs)} (expected {len(expected)})")

    if not runs:
        out += [
            "",
            "ZERO CHECK RUNS. This commit has not been checked at all.",
            "",
            "This is not 'no failures'. It is 'nothing ran', and the two are "
            "indistinguishable in `gh pr view`, in `statusCheckRollup` (empty) "
            "and in `mergeStateStatus`.",
            "",
            "The usual cause is that the pull request CONFLICTS with its base: a "
            "`pull_request` workflow runs on `refs/pull/N/merge`, which GitHub "
            "cannot create for a conflicting pull request, so no run is made and "
            "nothing reports the omission. Remedy:",
            "",
            REMEDY,
            "",
            "The usual cause of THAT used to be `docs/decisions/history.md`, which "
            "every ticket appended to. H58 (#1306) froze that file on 2026-12-29 and "
            "moved new entries to one file each under `docs/decisions/entries/`, so "
            "two branches writing entries now write two different paths and there is "
            "nothing for the server-side merge to refuse. H61 did the same for "
            "functional scenarios (`docs/testing/scenarios/`). A branch cut before "
            "a freeze can still conflict on the old file, and so can any file two "
            "branches happen to touch. "
            "`.gitattributes` routes the append-only documents through "
            "`scripts/append-only-merge.py`, which resolves the same-anchor case "
            "cleanly — but the driver is DEFINED in `.git/config`, which is not "
            "versioned and never reaches GitHub, so the server-side merge cannot run "
            "it and falls back to the built-in one. Your rebase will say "
            "`append-only merge: ... kept both` and succeed; GitHub had no such "
            "option. Nothing is wrong with the branch. Rebase and push, and "
            "expect to repeat it once per concurrent merge that touches a file "
            "your branch also touches.",
            "",
            "See CLAUDE.md's \"CI can run ZERO checks\" and \"Keep the history log "
            "current\" sections, the H58 entry in docs/decisions/entries/, and "
            "issues #368, #983 and #1306.",
        ]
        return EXIT_NOT_CHECKED, out

    present = [r.get("name", "") for r in runs]
    missing = [n for n in expected if n not in present]
    extra = sorted({n for n in present if n not in expected})

    if extra:
        out.append(f"note: run(s) not declared by the workflows: {', '.join(extra)}")

    if missing:
        out += [
            "",
            f"MISSING CHECK(S): {', '.join(missing)}",
            "",
            "Some checks ran and these did not, so the pull request shows no "
            "failures while part of CI never executed.",
            "",
            REMEDY,
        ]
        return EXIT_NOT_CHECKED, out

    pending = [r for r in runs if r.get("status") != "completed"]
    if pending:
        out += [
            "",
            "STILL RUNNING: "
            + ", ".join(f"{r.get('name')} ({r.get('status')})" for r in pending),
            "",
            "Not finished is not passing.",
        ]
        return EXIT_PENDING, out

    # Skipped before failed, because a skipped check is an ABSENCE and this
    # script is about absences. Reporting it as "FAILED" would be true enough to
    # act on but wrong about what happened, and the remedy differs: a red check
    # is a bug in the branch, a skipped one is a bug in the workflow's `if:`.
    skipped = [r for r in runs if r.get("conclusion") in DID_NOT_RUN_CONCLUSIONS]
    if skipped:
        out += [
            "",
            "SKIPPED, so NOT CHECKED: "
            + ", ".join(f"{r.get('name')}" for r in skipped),
            "",
            "A skipped check produced a green tick and verified nothing. Find "
            "the `if:` on that job — the check run exists, which is why the "
            "count and the name set both look right.",
        ]
        return EXIT_NOT_CHECKED, out

    bad = [r for r in runs if r.get("conclusion") not in GOOD_CONCLUSIONS]
    if bad:
        out += [
            "",
            "FAILED: "
            + ", ".join(f"{r.get('name')} ({r.get('conclusion')})" for r in bad),
        ]
        return EXIT_FAILED, out

    out.append("all declared checks ran and passed: " + ", ".join(expected))
    return EXIT_OK, out


def diagnose(code: int, facts: dict) -> tuple[int, str]:
    """Reconcile the run verdict with the pull request's mergeability.

    Returns a possibly-REVISED exit code plus the note explaining it. It revises
    rather than merely annotates because of the refinement below: there is a
    state where every check is green and the pull request is still not what a
    green set says it is.

    ## The precise claim is about run CREATION, not run existence

    The first version of this file said "a conflicting pull request receives
    zero check runs". Measured 2026-08-20, that is not quite right, and #395
    looks at first like a counterexample to the whole mechanism:

        PR #400  0 runs  CONFLICTING / DIRTY
        PR #395  6 runs  CONFLICTING / DIRTY   <- all six green
        PR #390  5 runs  MERGEABLE   / CLEAN

    The timestamps settle it. #395's six runs started at `14:40:33Z`; the merge
    that created its conflict, #404 into `main`, landed at `14:40:52Z`.
    **Nineteen seconds.** The runs were created while the pull request still
    merged cleanly, `main` then moved underneath it, and **existing check runs
    are never withdrawn.**

    So the claim is: *a pull request that conflicts with its base receives no
    NEW check runs.* That is exactly what `refs/pull/N/merge` failing to exist
    predicts, so the refinement strengthens the mechanism rather than qualifying
    it — a run already created is the record of a merge commit that once did.

    ## Which produces the state this function exists to catch

    A full set of green checks on a CONFLICTING pull request is the most
    dangerous reading in this whole area, and nothing else flags it. Every
    surface says green. The checks are real and they passed. But they describe a
    merge commit that **no longer exists**, GitHub will refuse the merge, and
    rebasing re-runs all of them — so the green says nothing about the code that
    would actually land. It is the stale-`headRefOid` trap with a perfectly
    valid `headRefOid`.

    Hence `EXIT_STALE`: green, but not about the present.
    """
    mergeable = facts.get("mergeable")
    state = facts.get("mergeStateStatus")

    if code == EXIT_OK and mergeable == "CONFLICTING":
        return EXIT_STALE, (
            "GREEN, BUT STALE: every declared check passed AND this pull "
            "request is CONFLICTING.\n\n"
            "Those runs were created while it still merged cleanly; the base "
            "has moved since, and existing runs are never withdrawn. They "
            "describe a merge commit that no longer exists, GitHub will refuse "
            "the merge, and a rebase re-runs all of them — so this green says "
            "nothing about the code that would actually land.\n\n" + REMEDY
        )

    if code == EXIT_OK and mergeable == "UNKNOWN":
        # Deliberately still 0. GitHub computes `mergeable` lazily and UNKNOWN
        # is the normal state for a few seconds after every push, so failing
        # here would cry wolf on healthy pull requests — and a check that cries
        # wolf is one somebody eventually silences, which costs more than this
        # case is worth. Saying so out loud is the middle course.
        return EXIT_OK, (
            "note: `mergeable` is UNKNOWN, which GitHub computes lazily. If it "
            "resolves to CONFLICTING this green is stale — re-run to be sure."
        )

    if code == EXIT_OK:
        return EXIT_OK, ""

    if code == EXIT_NOT_CHECKED and mergeable == "CONFLICTING":
        return code, (
            "CONFIRMED CAUSE: `mergeable` is CONFLICTING. GitHub cannot build "
            "this pull request's merge ref, so no NEW workflow run is created. "
            "Rebase (above) and the checks appear within seconds."
        )

    if code == EXIT_NOT_CHECKED and mergeable == "UNKNOWN":
        return code, (
            "`mergeable` is UNKNOWN — GitHub computes it lazily. Re-run this in "
            "a few seconds before concluding anything; UNKNOWN is not the same "
            "as MERGEABLE."
        )

    return code, f"mergeable={mergeable} mergeStateStatus={state}"


def record_conflict(log: Path, pr: str, sha: str, when: str) -> int:
    """Record that `pr` was seen CONFLICTING at head `sha`; return its cycle count.

    Idempotent per (pr, sha): the count is the number of distinct heads.
    """
    seen: dict[str, set[str]] = {}
    if log.exists():
        for line in log.read_text().splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                seen.setdefault(parts[0], set()).add(parts[1])
    heads = seen.setdefault(str(pr), set())
    if sha not in heads:
        log.parent.mkdir(parents=True, exist_ok=True)
        with log.open("a") as fh:
            fh.write(f"{pr}\t{sha}\t{when}\n")
        heads.add(sha)
    return len(heads)


def cycle_note(pr: str, cycles: int, log: Path) -> str:
    if cycles >= REBASE_CYCLE_THRESHOLD:
        return (
            f"H18 REVISIT TRIGGER REACHED: PR #{pr} has now gone CONFLICTING at "
            f"{cycles} distinct heads, i.e. {cycles} rebase cycles, against a "
            f"threshold of {REBASE_CYCLE_THRESHOLD}. H18 (#983) recorded that at "
            f"this point the conflict cost is no longer accepted. For "
            f"`history.md` that has already happened: H58 (#1306) froze it and "
            f"moved new entries to `docs/decisions/entries/`, and H61 did the same "
            f"for functional scenarios. If this count is climbing on something "
            f"else, the same option may be available for it. See "
            f"CLAUDE.md, \"The append conflict, and why the directory ended it\". "
            f"Say so on the ticket; do not just rebase again. (Counted in {log}.)"
        )
    return (
        f"conflict cycle {cycles} for PR #{pr} (H18's revisit threshold is "
        f"{REBASE_CYCLE_THRESHOLD}; counted in {log})."
    )


def conflict_log_path() -> Path | None:
    try:
        out = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return Path(out) / CONFLICT_LOG_NAME if out else None


def conflict_followup(facts: dict, log: Path | None, when: str) -> str:
    """The note `main` adds for a CONFLICTING pull request. Empty otherwise."""
    if facts.get("mergeable") != "CONFLICTING" or not facts.get("headRefOid"):
        return ""
    if log is None:
        return "(could not locate git's common directory, so this conflict cycle was not counted)"
    try:
        cycles = record_conflict(log, str(facts.get("number")), facts["headRefOid"], when)
    except OSError as err:
        return f"(could not record this conflict cycle: {err})"
    return cycle_note(str(facts.get("number")), cycles, log)


# --------------------------------------------------------------------------
# Talking to GitHub
# --------------------------------------------------------------------------


def gh_rest(path: str):
    """GET one REST path through `gh api`, and nothing else (H27, #1099).

    The only way this script talks to GitHub. It takes a PATH rather than
    arbitrary `gh` arguments on purpose: `gh pr view` and `gh repo view` are
    GraphQL underneath, and a generic wrapper is how they got in. A GraphQL path
    is refused outright, before anything is spent.
    """
    if path.lstrip("/").split("?", 1)[0].split("/", 1)[0] == "graphql":
        raise RuntimeError(
            "check-ci-checks is REST-only (H27, #1099): refusing a GraphQL call. "
            "The fleet shares one GraphQL budget, and this script is polled by "
            "every session."
        )
    proc = subprocess.run(
        ["gh", "api", path], capture_output=True, text=True, cwd=str(ROOT)
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"`gh api {path}` failed ({proc.returncode}):\n{proc.stderr.strip()}"
        )
    return json.loads(proc.stdout)


_SLUG = re.compile(
    r"^(?:[a-z+]+://)?(?:[^@/\s]+@)?github\.com[:/]([^/\s]+)/([^/\s]+?)(?:\.git)?/?$"
)


def parse_github_slug(url: str) -> str | None:
    """`owner/repo` from a github.com remote URL — https, ssh or scp-style, with
    or without credentials and `.git` — or None for anything else."""
    m = _SLUG.match(url.strip())
    return f"{m.group(1)}/{m.group(2)}" if m else None


def repo_slug() -> str:
    """Which repository to ask about, without `gh repo view` (GraphQL).

    `GITHUB_REPOSITORY` first: Actions sets it, and it is the override N174
    (#551) asks repo scripts to honour. Otherwise `origin`'s URL.
    """
    env = os.environ.get("GITHUB_REPOSITORY", "").strip()
    if env:
        return env
    proc = subprocess.run(
        ["git", "config", "--get", "remote.origin.url"],
        capture_output=True, text=True, cwd=str(ROOT),
    )
    slug = parse_github_slug(proc.stdout) if proc.returncode == 0 else None
    if not slug:
        raise RuntimeError(
            "could not tell which GitHub repository this is: set "
            "GITHUB_REPOSITORY=owner/repo, or give `origin` a github.com URL."
        )
    return slug


def current_branch() -> str:
    proc = subprocess.run(
        ["git", "rev-parse", "--abbrev-ref", "HEAD"],
        capture_output=True, text=True, cwd=str(ROOT),
    )
    name = proc.stdout.strip()
    if proc.returncode != 0 or not name or name == "HEAD":
        raise RuntimeError(
            "not on a branch (detached HEAD), so there is no pull request to "
            "find: pass --pr <n>."
        )
    return name


def pick_open_pr(pulls: list[dict], branch: str) -> dict:
    """The one open pull request whose head is `branch`, or a refusal.

    Zero is "there is no pull request", which is not "nothing ran" — it is
    EXIT_ERROR territory, not a verdict. More than one would be a guess.
    """
    if not pulls:
        raise RuntimeError(
            f"no open pull request has `{branch}` as its head; pass --pr <n>."
        )
    if len(pulls) > 1:
        numbers = ", ".join(f"#{p.get('number')}" for p in pulls)
        raise RuntimeError(
            f"{len(pulls)} open pull requests have `{branch}` as their head "
            f"({numbers}); pass --pr <n>."
        )
    return pulls[0]


_MERGEABLE = {True: "MERGEABLE", False: "CONFLICTING", None: "UNKNOWN"}


def facts_from_rest(pull: dict) -> dict:
    """`GET /repos/{o}/{r}/pulls/{n}`, in the vocabulary `diagnose` speaks.

    REST's `mergeable` is a boolean or null where GraphQL's is an enum, and
    `mergeable_state` is GraphQL's `mergeStateStatus` in lower case. Measured
    2026-09-11 on nine open pull requests, both APIs read in the same minute:

        REST mergeable / mergeable_state   GraphQL mergeable / mergeStateStatus
        null  / unknown        (4 PRs)     UNKNOWN     / UNKNOWN
        false / dirty          (4 PRs)     CONFLICTING / DIRTY
        true  / unstable       (1 PR)      MERGEABLE   / UNSTABLE

    The four nulls were GitHub computing lazily, in BOTH APIs: a REST re-read
    seconds later had answers (true/unstable, true/clean, false/dirty). So
    `null` is `UNKNOWN` and keeps `diagnose`'s tolerance for it.

    Anything that is not exactly true/false/null reads as UNKNOWN rather than
    being coerced. The `isinstance` check is load-bearing: `1 == True`, so a
    bare lookup in `_MERGEABLE` would read an integer 1 as MERGEABLE.
    """
    head = pull.get("head") or {}
    mergeable = pull.get("mergeable")
    state = pull.get("mergeable_state")
    return {
        "number": pull.get("number"),
        "headRefOid": head.get("sha"),
        "headRefName": head.get("ref"),
        "url": pull.get("html_url"),
        "mergeable": _MERGEABLE.get(mergeable, "UNKNOWN")
        if mergeable is None or isinstance(mergeable, bool)
        else "UNKNOWN",
        "mergeStateStatus": state.upper() if isinstance(state, str) and state else "UNKNOWN",
    }


# REST answers `mergeable: null` while GitHub recomputes mergeability, and it
# recomputes when the base moves — exactly when a green set goes stale. Measured
# 2026-09-11: H26 (#1103) merged into `main` at 18:22:09Z, and seconds later REST
# read `null` for #1100 while GraphQL still, correctly, reported CONFLICTING. The
# GraphQL-era script exited 5; a single REST read exits 0. Minutes later REST read
# `false/dirty` on ten polls over 38 seconds. The window is real and short, so an
# open pull request is re-read before its `null` may become UNKNOWN (H29, #1113).
#
# Deliberately no GraphQL fallback for a window longer than this: it would break
# the REST-only invariant above. Past the last delay a stale green still reads
# UNKNOWN, which `diagnose` tolerates and tells the reader to re-run.
MERGEABLE_RETRY_DELAYS = (2, 3, 5)


def resolve_pull(fetch, sleep, delays=MERGEABLE_RETRY_DELAYS) -> dict:
    """A pull request's REST payload, re-read while it is open and `mergeable` is `null`.

    Takes its two effects as arguments so the self-test can drive every path
    offline, counting reads and sleeps. Stops the moment REST answers, so a
    healthy run pays nothing. A closed or merged pull request is `null` for good
    — both APIs say UNKNOWN for #1095 — so it is read once and never waited on.
    """
    pull = fetch()
    if pull.get("state") != "open":
        return pull
    for delay in delays:
        if pull.get("mergeable") is not None:
            break
        sleep(delay)
        pull = fetch()
    return pull


def pr_facts(slug: str, pr: str | None) -> dict:
    if pr is not None:
        if not re.fullmatch(r"\d+", pr):
            raise RuntimeError(f"--pr takes a pull request number, got {pr!r}.")
        number = pr
    else:
        branch = current_branch()
        owner = slug.split("/", 1)[0]
        pulls = gh_rest(
            f"repos/{slug}/pulls?state=open&per_page=100"
            f"&head={owner}:{quote(branch, safe='/')}"
        )
        number = pick_open_pr(pulls, branch)["number"]
    # Always the single-PR endpoint: the list endpoint does not carry
    # `mergeable` at all, and a missing field would read as UNKNOWN — the one
    # value `diagnose` deliberately lets through.
    # Re-read while REST is still computing mergeability — see `resolve_pull`.
    facts = facts_from_rest(
        resolve_pull(lambda: gh_rest(f"repos/{slug}/pulls/{number}"), time.sleep)
    )
    if not facts["headRefOid"]:
        raise RuntimeError(f"pull request #{number} came back without a head commit.")
    return facts


def check_runs_for(slug: str, sha: str) -> list[dict]:
    """The check runs on one commit, one per check name.

    `filter=latest` is the endpoint's DEFAULT and is pinned here anyway, because
    the behaviour is load-bearing and invisible when implicit. Measured
    2026-08-20 against a commit with five workflow attempts (`ee91313`):

        ?per_page=100              -> total_count 5,  array 5
        ?per_page=100&filter=all   -> total_count 25, array 25

    So a re-run does NOT add a duplicate name through this call — an earlier
    draft of this file claimed it did, and built a self-test vector on the
    claim, which is the "a stub built from an assumption cannot falsify it"
    rule arriving as a docstring instead of a stub. Review measured it.

    Do not switch to `filter=all` without also making duplicate handling
    explicitly latest-wins: with every attempt returned, a check that went
    red then green on a re-run reports FAILED, because the stale `failure`
    is still in the list.
    """
    payload = gh_rest(f"repos/{slug}/commits/{sha}/check-runs?per_page=100&filter=latest")
    runs = payload.get("check_runs", [])
    total = payload.get("total_count")
    if total is not None and total != len(runs):
        # Only possible past 100 runs here, but a silently truncated list would
        # under-report and read as the very failure this script detects.
        raise RuntimeError(
            f"GitHub reports total_count={total} but returned {len(runs)} runs; "
            "the list is truncated and the count cannot be trusted."
        )
    return runs


# --------------------------------------------------------------------------
# Self-test: the part that runs in `verify`
# --------------------------------------------------------------------------


def _run(name: str, status: str = "completed", conclusion: str = "success") -> dict:
    return {"name": name, "status": status, "conclusion": conclusion}


# Named FIVE when there were five. It is the full declared set, whatever the
# count — renaming it on every addition would churn ~20 call sites below for
# no gain, and the count that matters is EXPECTED_CHECK_RUNS, which the
# self-test cross-checks against the workflows themselves.
#
# Grew to eight on N166 (#543) — see EXPECTED_CHECK_RUNS's comment above.
FIVE = ["Backend (Go)", "Web (Next.js)", "Admin (Next.js)", "Scripts (Python)",
        "Mobile (Expo)", "Ready PRs contain work",
        "Dependency review", "Secret scan (Gitleaks)"]


def self_test() -> int:
    """Prove the decision logic still rejects what it exists to reject.

    Every vector below is a case somebody could break by "simplifying"
    `evaluate`, and each asserts an exit CODE, not merely non-zero — a version
    that returned 1 for everything would pass a non-zero assertion while being
    useless. Mutation-tested 2026-08-20: making `evaluate` return `EXIT_OK`
    unconditionally turns six of these red.
    """
    vectors: list[tuple[str, list[str], list[dict], int, str]] = [
        ("five green", FIVE, [_run(n) for n in FIVE], EXIT_OK, "passed"),
        # The N65 case itself, and the reason this file exists.
        ("zero runs", FIVE, [], EXIT_NOT_CHECKED, "ZERO CHECK RUNS"),
        # H18 (#983): the zero-run message must NAME the cause that actually
        # produces this in this repo — a concurrent append to history.md, whose
        # merge driver GitHub cannot run because `.git/config` is not versioned.
        #
        # The needles are phrases that occur ONLY in that diagnosis, which the
        # first draft of these two vectors got wrong: they matched on
        # "history.md" and on ".git/config", both of which also appear in the
        # message's closing "See docs/decisions/history.md (N65, H18)" line and
        # in the remedy above it. Deleting the entire diagnosis therefore left
        # them green — measured, not supposed. A vector whose needle survives
        # the deletion it exists to detect is not a vector.
        ("zero runs explains the driver", FIVE, [], EXIT_NOT_CHECKED,
         "the server-side merge cannot run"),
        ("zero runs states the recurrence", FIVE, [], EXIT_NOT_CHECKED,
         "once per concurrent merge"),
        # H58 (#1306) froze `history.md`; the zero-runs message named it as the
        # standing cause and would otherwise have gone on saying so. Asserted
        # here so the message and the repo cannot drift apart silently — the
        # same floor `EXPECTED_CHECK_RUNS` puts on the check count.
        ("zero runs names the entries directory, not an append to history.md",
         FIVE, [], EXIT_NOT_CHECKED, "docs/decisions/entries/"),
        ("four of five", FIVE, [_run(n) for n in FIVE[:-1]], EXIT_NOT_CHECKED, "MISSING"),
        (
            "one failed",
            FIVE,
            [_run(n) for n in FIVE[:-1]] + [_run(FIVE[-1], conclusion="failure")],
            EXIT_FAILED,
            "FAILED",
        ),
        (
            "one still running",
            FIVE,
            [_run(n) for n in FIVE[:-1]] + [_run(FIVE[-1], status="in_progress", conclusion=None)],
            EXIT_PENDING,
            "STILL RUNNING",
        ),
        # The two conclusions that used to be quietly forgiven. `skipped` is the
        # dangerous one: five skipped jobs are five check runs with the right
        # names, so the count and the name set both look perfect. Review found
        # this reporting "all declared checks ran and passed", exit 0.
        (
            "all skipped",
            FIVE,
            [_run(n, conclusion="skipped") for n in FIVE],
            EXIT_NOT_CHECKED,
            "SKIPPED, so NOT CHECKED",
        ),
        (
            "one skipped",
            FIVE,
            [_run(n) for n in FIVE[:-1]] + [_run(FIVE[-1], conclusion="skipped")],
            EXIT_NOT_CHECKED,
            "SKIPPED, so NOT CHECKED",
        ),
        # Not forgiven either, but it is a different thing and says so.
        (
            "one neutral",
            FIVE,
            [_run(n) for n in FIVE[:-1]] + [_run(FIVE[-1], conclusion="neutral")],
            EXIT_FAILED,
            "neutral",
        ),
        # NO duplicate-name vector. The endpoint defaults to `filter=latest` and
        # this script pins it, so a re-run cannot produce one — measured, see
        # `check_runs_for`. A vector for input the code cannot receive is the
        # one vector guaranteed never to catch anything.
        # An empty expectation must never pass vacuously — otherwise a parser
        # that stops reading the workflows turns this whole script green.
        ("nothing expected", [], [_run(n) for n in FIVE], EXIT_NOT_CHECKED, "nothing to compare"),
        # A run named something else does not satisfy a declared check.
        (
            "five runs, wrong names",
            FIVE,
            [_run("Lint") for _ in FIVE],
            EXIT_NOT_CHECKED,
            "MISSING",
        ),
    ]

    failures: list[str] = []
    for label, expected, runs, want_code, want_text in vectors:
        code, lines = evaluate(expected, runs)
        text = "\n".join(lines)
        if code != want_code:
            failures.append(f"  {label}: exit {code}, expected {want_code}")
        elif want_text not in text:
            failures.append(f"  {label}: output does not mention {want_text!r}")

    # The mergeability reconciliation. Two of these have a redundant *effect* —
    # the exit code already says the PR is unchecked — so nothing would go red
    # if the message were deleted, which is exactly why the message is asserted:
    # it is the sentence that tells whoever is staring at a zero what N65 found.
    # The `green but conflicting` pair is not redundant at all; it CHANGES the
    # verdict, and it is the case a human is most likely to misread.
    diagnoses: list[tuple[str, int, dict, int, str]] = [
        (
            "conflicting",
            EXIT_NOT_CHECKED,
            {"mergeable": "CONFLICTING"},
            EXIT_NOT_CHECKED,
            "CONFIRMED CAUSE",
        ),
        (
            "mergeable unknown",
            EXIT_NOT_CHECKED,
            {"mergeable": "UNKNOWN"},
            EXIT_NOT_CHECKED,
            "UNKNOWN is not the same",
        ),
        # Zero runs on a perfectly mergeable PR is the case the diagnosis must
        # NOT claim: something else is wrong and saying "CONFIRMED CAUSE" would
        # send the reader down the wrong path.
        (
            "clean but unchecked",
            EXIT_NOT_CHECKED,
            {"mergeable": "MERGEABLE", "mergeStateStatus": "BLOCKED"},
            EXIT_NOT_CHECKED,
            "mergeable=MERGEABLE",
        ),
        ("green and clean says nothing", EXIT_OK, {"mergeable": "MERGEABLE"}, EXIT_OK, ""),
        # THE REFINEMENT (measured 2026-08-20 on #395, see `diagnose`). Every
        # check green AND conflicting: the runs were created before the base
        # moved and are never withdrawn, so they describe a merge commit that no
        # longer exists. Every other surface calls this ready to merge.
        (
            "green but conflicting",
            EXIT_OK,
            {"mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY"},
            EXIT_STALE,
            "GREEN, BUT STALE",
        ),
        # UNKNOWN with a green set stays 0 on purpose — it is the normal state
        # for seconds after any push, and failing here would cry wolf. It still
        # has to SAY so, or the tolerance is indistinguishable from not looking.
        (
            "green but mergeability not yet computed",
            EXIT_OK,
            {"mergeable": "UNKNOWN"},
            EXIT_OK,
            "UNKNOWN",
        ),
    ]
    for label, code_in, facts, want_code, want in diagnoses:
        got_code, note = diagnose(code_in, facts)
        if got_code != want_code:
            failures.append(
                f"  diagnose/{label}: exit {got_code}, expected {want_code}"
            )
        elif want == "":
            if note != "":
                failures.append(f"  diagnose/{label}: expected silence, got {note!r}")
        elif want not in note:
            failures.append(f"  diagnose/{label}: {note!r} does not mention {want!r}")
    if "CONFIRMED CAUSE" in diagnose(EXIT_NOT_CHECKED, {"mergeable": "MERGEABLE"})[1]:
        failures.append("  diagnose: claims the conflict cause on a mergeable PR")
    # A green set on a conflicting PR must never exit 0 — the single most
    # misreadable state in this whole area.
    if diagnose(EXIT_OK, {"mergeable": "CONFLICTING"})[0] == EXIT_OK:
        failures.append("  diagnose: a green set on a CONFLICTING pull request exits 0")

    # H27 (#1099): the REST plumbing. The mapping vectors are the measured table
    # in `facts_from_rest`; the stale-green pair runs them through the REAL
    # decision, because a mapping that is right in isolation and wrong where
    # `diagnose` reads it would be the exit-5 case silently passing again.
    # Counted into the summary line, so `verify`'s output shows these ran — the
    # line used to name only the decision and diagnosis vectors, which made a
    # self-test that silently skipped all of this look identical to one that
    # ran it. Noted by pre-merge-checker.
    rest_checks = 0
    for url, want in [
        ("https://github.com/dmytro-ch21/formspan.git", "dmytro-ch21/formspan"),
        ("https://github.com/o/r", "o/r"),
        ("git@github.com:o/r.git", "o/r"),
        ("ssh://git@github.com/o/r.git", "o/r"),
        ("https://x-access-token:secret@github.com/o/r.git\n", "o/r"),
        ("https://gitlab.com/o/r.git", None),
        ("", None),
    ]:
        rest_checks += 1
        got = parse_github_slug(url)
        if got != want:
            failures.append(f"  parse_github_slug({url.strip()!r}): {got!r}, expected {want!r}")

    for label, pull, want_m, want_s in [
        ("conflicting", {"mergeable": False, "mergeable_state": "dirty"}, "CONFLICTING", "DIRTY"),
        ("not yet computed", {"mergeable": None, "mergeable_state": "unknown"}, "UNKNOWN", "UNKNOWN"),
        ("clean", {"mergeable": True, "mergeable_state": "clean"}, "MERGEABLE", "CLEAN"),
        ("mergeable, unstable", {"mergeable": True, "mergeable_state": "unstable"}, "MERGEABLE", "UNSTABLE"),
        ("fields absent", {}, "UNKNOWN", "UNKNOWN"),
        # `1 == True` in Python, so a bare dict lookup would read an integer 1 as
        # MERGEABLE (and 0 as CONFLICTING). A string would not reach that bug —
        # the first version of this vector used "true" and the guard it covers
        # survived deleting it.
        ("an integer is not a boolean", {"mergeable": 1}, "UNKNOWN", "UNKNOWN"),
        ("a zero is not a boolean", {"mergeable": 0}, "UNKNOWN", "UNKNOWN"),
    ]:
        rest_checks += 1
        got = facts_from_rest({"number": 1, "head": {"sha": "abc", "ref": "b"}, **pull})
        if (got["mergeable"], got["mergeStateStatus"], got["headRefOid"]) != (want_m, want_s, "abc"):
            failures.append(
                f"  facts_from_rest/{label}: {got['mergeable']}/{got['mergeStateStatus']}"
                f"/{got['headRefOid']}, expected {want_m}/{want_s}/abc"
            )

    rest_checks += 2
    green, _ = evaluate(FIVE, [_run(n) for n in FIVE])
    stale = diagnose(green, facts_from_rest({"mergeable": False, "mergeable_state": "dirty"}))
    if stale[0] != EXIT_STALE:
        failures.append("  REST stale-green: mergeable false + dirty on a green set does not exit 5")
    lazy = diagnose(green, facts_from_rest({"mergeable": None, "mergeable_state": "unknown"}))
    if lazy[0] != EXIT_OK or "UNKNOWN" not in lazy[1]:
        failures.append("  REST lazy mergeable: null on a green set must stay 0 AND say UNKNOWN")

    for pulls, want in [([], "no open pull request"), ([{"number": 1}, {"number": 2}], "#1, #2")]:
        rest_checks += 1
        try:
            pick_open_pr(pulls, "b")
            failures.append(f"  pick_open_pr: {len(pulls)} pull requests did not refuse")
        except RuntimeError as err:
            if want not in str(err):
                failures.append(f"  pick_open_pr: {str(err)!r} does not mention {want!r}")
        except Exception as err:  # noqa: BLE001 — a crash here must be a reported failure, not a traceback
            failures.append(f"  pick_open_pr: {len(pulls)} pull requests raised {type(err).__name__}, not a refusal")
    rest_checks += 1
    if pick_open_pr([{"number": 7}], "b") != {"number": 7}:
        failures.append("  pick_open_pr: one pull request was not returned")

    for path in ("graphql", "/graphql", "graphql?query=x"):
        rest_checks += 1
        try:
            gh_rest(path)
            failures.append(f"  gh_rest: GraphQL path {path!r} was not refused")
        except RuntimeError as err:
            if "REST-only" not in str(err):
                failures.append(f"  gh_rest: {path!r} refused for the wrong reason: {err}")

    # And that nothing calls `gh` AROUND `gh_rest`: exactly one `gh`
    # subprocess in this file, and it is `gh api`. The needle is assembled so
    # this line does not count itself.
    rest_checks += 1
    own = Path(__file__).read_text(encoding="utf-8")
    gh_calls = re.findall(re.escape('["' + 'gh"') + r"[^\]]*\]", own)
    if gh_calls != ['["' + 'gh", "api", path]']:
        failures.append(
            f"  REST-only: expected exactly one `gh` subprocess, `gh api <path>`; found {gh_calls}"
        )

    # H29 (#1113): REST's `mergeable: null` window. Each vector counts the REST
    # reads and the delays slept as well as the verdict, because the two ways to
    # get this wrong are opposite: settling on UNKNOWN too early (a stale green
    # exits 0 again) and waiting on a merged pull request that will never answer.
    null_window_checks = 0

    def _payload(mergeable, state: str = "open") -> dict:
        return {"number": 1, "state": state, "head": {"sha": "abc", "ref": "b"},
                "mergeable": mergeable,
                "mergeable_state": {True: "clean", False: "dirty", None: "unknown"}[mergeable]}

    delays = MERGEABLE_RETRY_DELAYS
    for label, answers, want_reads, want_slept, want_exit, want_note in [
        ("answered first time", [_payload(False)], 1, [], EXIT_STALE, "GREEN, BUT STALE"),
        # THE MEASURED CASE: REST still computing, then it answers.
        ("null, null, then false", [_payload(None), _payload(None), _payload(False)],
         3, list(delays[:2]), EXIT_STALE, "GREEN, BUT STALE"),
        ("null throughout", [_payload(None)], 1 + len(delays), list(delays), EXIT_OK, "UNKNOWN"),
        ("merged pull request", [_payload(None, state="closed")], 1, [], EXIT_OK, "UNKNOWN"),
    ]:
        null_window_checks += 1
        reads: list[int] = [0]
        slept: list[int] = []

        def fetch(answers=answers, reads=reads):
            answer = answers[min(reads[0], len(answers) - 1)]
            reads[0] += 1
            return answer

        try:
            got_exit, note = diagnose(green, facts_from_rest(resolve_pull(fetch, slept.append)))
        except Exception as err:  # noqa: BLE001 — a crash here must be a reported failure, not a traceback
            failures.append(f"  resolve_pull/{label}: raised {type(err).__name__}: {err}")
            continue
        if reads[0] != want_reads:
            failures.append(f"  resolve_pull/{label}: {reads[0]} REST reads, expected {want_reads}")
        if slept != want_slept:
            failures.append(f"  resolve_pull/{label}: slept {slept}, expected {want_slept}")
        if got_exit != want_exit:
            failures.append(f"  resolve_pull/{label}: green set exits {got_exit}, expected {want_exit}")
        elif want_note not in note:
            failures.append(f"  resolve_pull/{label}: {note!r} does not mention {want_note!r}")

    # And the WIRING: `pr_facts` has to go through `resolve_pull`. The vectors
    # above prove the function; nothing above calls `pr_facts`, so a `pr_facts`
    # that went back to a single read left every one of them green — measured,
    # by mutation, before this check existed. Swap the module's `gh_rest` and
    # `time` for fakes, restore both whatever happens.
    null_window_checks += 1
    reads_by_path: list[str] = []
    fake_slept: list[int] = []
    answers_by_read = [_payload(None), _payload(False)]

    def fake_gh_rest(path: str):
        reads_by_path.append(path)
        return answers_by_read[min(len(reads_by_path) - 1, len(answers_by_read) - 1)]

    real_gh_rest, real_time = globals()["gh_rest"], globals()["time"]
    globals()["gh_rest"] = fake_gh_rest
    globals()["time"] = type("FakeTime", (), {"sleep": staticmethod(fake_slept.append)})
    try:
        wired = pr_facts("o/r", "7")
        if (wired["mergeable"], reads_by_path, fake_slept) != (
            "CONFLICTING", ["repos/o/r/pulls/7", "repos/o/r/pulls/7"], [MERGEABLE_RETRY_DELAYS[0]]
        ):
            failures.append(
                f"  pr_facts wiring: mergeable={wired['mergeable']}, reads={reads_by_path}, "
                f"slept={fake_slept} — it must re-read a null through resolve_pull"
            )
    except Exception as err:  # noqa: BLE001 — a crash here must be a reported failure, not a traceback
        failures.append(f"  pr_facts wiring: raised {type(err).__name__}: {err}")
    finally:
        globals()["gh_rest"], globals()["time"] = real_gh_rest, real_time

    # And the workflow parser, against the real files rather than a fixture —
    # the constant it cross-checks is the thing that stops a broken parser
    # silently lowering the bar.
    names, problems = expected_check_names()
    for problem in problems:
        failures.append("  workflow parsing: " + problem.splitlines()[0])

    # Pin the NAMES, not only the count. Review found a case the count misses:
    # a trailing comment on a job key (`  mobile:  # expo`) stops that line
    # matching the job-key pattern, so the following `name:` OVERWRITES the
    # previous job's — `Scripts (Python)` silently became `Mobile (Expo)`. That
    # happened to move the count too, which is the only reason it was visible.
    # A corruption that preserves the count would otherwise sail through.
    if names and sorted(names) != sorted(FIVE):
        failures.append(
            f"  workflow parsing: derived {names}, expected the five in FIVE.\n"
            "  If CI's job names genuinely changed, update FIVE and "
            "EXPECTED_CHECK_RUNS together."
        )

    # Two parser fixtures, for guards whose effect on the CURRENT ci.yml is nil
    # and which would therefore read as dead code to the next person.
    on_block_with_comment = (
        "name: CI\n"
        "\n"
        "on:\n"
        "# a column-0 comment, which is what `strip_comments` is for\n"
        "  pull_request:\n"
        "\n"
        "jobs:\n"
        "  only:\n"
        "    name: Only\n"
    )
    if not triggers_on_pull_request(strip_comments(on_block_with_comment)):
        failures.append(
            "  strip_comments: a column-0 comment inside `on:` hides the "
            "pull_request trigger, dropping the whole workflow silently"
        )
    if triggers_on_pull_request(on_block_with_comment):
        failures.append(
            "  fixture is inert: it passes without strip_comments, so it "
            "proves nothing about the guard it covers"
        )

    # L17: the rebase-cycle counter, both sides of its threshold, and the
    # idempotency that makes "distinct heads" mean rebase cycles.
    cycle_checks = 0
    with tempfile.TemporaryDirectory() as tmp:
        log = Path(tmp) / CONFLICT_LOG_NAME
        conflicting = lambda sha: {"number": 42, "headRefOid": sha, "mergeable": "CONFLICTING"}
        for i, sha in enumerate(["a1", "b2", "c3"], start=1):
            note = conflict_followup(conflicting(sha), log, "t")
            cycle_checks += 1
            if f"conflict cycle {i} for PR #42" not in note or "REVISIT" in note:
                failures.append(f"  cycles: head {i} of 3 should count {i} with no trigger, got {note!r}")
        again = conflict_followup(conflicting("c3"), log, "t")
        cycle_checks += 1
        if "conflict cycle 3 for PR #42" not in again:
            failures.append(f"  cycles: re-running on the same head must not count again, got {again!r}")
        fourth = conflict_followup(conflicting("d4"), log, "t")
        cycle_checks += 1
        if "H18 REVISIT TRIGGER REACHED" not in fourth or "4 distinct heads" not in fourth:
            failures.append(f"  cycles: the fourth distinct head must reach the trigger, got {fourth!r}")
        other = conflict_followup({"number": 43, "headRefOid": "a1", "mergeable": "CONFLICTING"}, log, "t")
        cycle_checks += 1
        if "conflict cycle 1 for PR #43" not in other:
            failures.append(f"  cycles: another pull request's count must start at 1, got {other!r}")
        clean = conflict_followup({"number": 42, "headRefOid": "e5", "mergeable": "MERGEABLE"}, log, "t")
        cycle_checks += 1
        if clean:
            failures.append(f"  cycles: a MERGEABLE pull request must record nothing, got {clean!r}")
        if log.read_text().count("\n") != 5:
            failures.append(f"  cycles: expected 5 recorded lines, found {log.read_text().count(chr(10))}")

    # T12 (#1382): a usage error must not land on EXIT_FAILED.
    #
    # argparse exits 2 on every usage failure and this script publishes 2 as
    # "a check went red", so `pnpm run ci:checks -- --pr 1115` reported a red
    # CI run for a typo. These vectors drive the REAL parser — `build_parser`,
    # the one `main` calls — through its `error()` path in-process and read the
    # code off the `SystemExit` it raises.
    #
    # Mutation-tested 2026-12-31 and transcribed in this change's history
    # entry: with `UsageExitParser` reverted to `argparse.ArgumentParser`, the
    # four argv vectors below fail by name ("exits 2 (EXIT_FAILED) ...") rather
    # than crashing, and the whole self-test exits 1.
    usage_checks = 0

    def _parse(argv: list[str]) -> tuple[int | None, str, object]:
        """Parse `argv` offline; return (exit code or None, stderr, namespace)."""
        err = io.StringIO()
        try:
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                parsed = build_parser().parse_args(argv)
        except SystemExit as exc:
            return (exc.code if isinstance(exc.code, int) else 1), err.getvalue(), None
        return None, err.getvalue(), parsed

    for label, argv in [
        # The measured case: pnpm forwards `--` literally.
        ("pnpm's `--` separator", ["--", "--pr", "1115"]),
        ("an unknown flag", ["--prr", "1115"]),
        ("--pr with no value", ["--pr"]),
        # argparse funnels this through the same `error()`, so the fix covers
        # it — but only a vector says so.
        ("--pr and --sha together", ["--pr", "1", "--sha", "abc"]),
    ]:
        usage_checks += 1
        try:
            code, err, _ = _parse(argv)
        except Exception as exc:  # noqa: BLE001 — a crash here must be a reported failure, not a traceback
            failures.append(f"  usage/{label}: raised {type(exc).__name__}: {exc}")
            continue
        if code == EXIT_FAILED:
            failures.append(
                f"  usage/{label}: exits {EXIT_FAILED} (EXIT_FAILED, "
                f"{EXIT_MEANINGS[EXIT_FAILED]!r}) — argparse's default, which is "
                f"the T12 collision; expected {EXIT_USAGE} (EXIT_USAGE)"
            )
        elif code != EXIT_USAGE:
            failures.append(f"  usage/{label}: exits {code!r}, expected {EXIT_USAGE} (EXIT_USAGE)")
        elif "usage:" not in err:
            # Changing the code must not cost the diagnosis: a bare exit leaves
            # the caller a number and no way to fix the call.
            failures.append(f"  usage/{label}: printed no usage line, only {err!r}")

    # Positive control. Without it every vector above is satisfied by a parser
    # that refuses EVERYTHING, which is the apparatus trap this repo keeps
    # finding: the vectors would be green and the script unusable.
    usage_checks += 1
    try:
        code, err, parsed = _parse(["--pr", "1115"])
    except Exception as exc:  # noqa: BLE001
        failures.append(f"  usage/valid parse: raised {type(exc).__name__}: {exc}")
    else:
        if code is not None or getattr(parsed, "pr", None) != "1115":
            failures.append(
                f"  usage/valid parse: `--pr 1115` must parse, got exit {code!r} / {parsed!r} "
                "— the usage vectors above prove nothing against a parser that refuses everything"
            )

    # `--help` is not an error. argparse exits 0 for it through `parser.exit`,
    # which `UsageExitParser` also overrides, so this is the vector that would
    # catch an over-broad remap there.
    usage_checks += 1
    help_code, _, _ = _parse(["--help"])
    if help_code != EXIT_OK:
        failures.append(f"  usage/--help: exits {help_code!r}, expected {EXIT_OK}")

    # And that no two codes share a number. EXIT_USAGE exists only because 2
    # was taken; a second constant landing on a first is the same bug again.
    #
    # Scanned off the MODULE, not off `EXIT_MEANINGS`'s keys: a dict cannot
    # hold a duplicate key, so asserting its keys are unique asserts nothing.
    # See the comment above `EXIT_MEANINGS`. This version refuses a new
    # `EXIT_NEW = 2`, which is the mutation that proved the old one vacuous.
    usage_checks += 1
    codes = {name: value for name, value in globals().items()
             if name.startswith("EXIT_") and isinstance(value, int)}
    by_value: dict[int, list[str]] = {}
    for name, value in sorted(codes.items()):
        by_value.setdefault(value, []).append(name)
    clashes = {value: names for value, names in by_value.items() if len(names) > 1}
    if clashes:
        failures.append(f"  usage: exit codes collide: {clashes}")
    if len(codes) < 7:
        # Positive control on the SCAN: if it ever finds fewer constants than
        # this file is known to define, it is reporting an empty world rather
        # than a clean one — the failure mode a parser dies of most often.
        failures.append(f"  usage: the EXIT_* scan found only {len(codes)} constants: {sorted(codes)}")
    undocumented = sorted(set(codes.values()) - set(EXIT_MEANINGS))
    if undocumented:
        failures.append(
            f"  usage: {undocumented} has no EXIT_MEANINGS entry — a caller that "
            "branches on it has nothing to read"
        )

    # Gap A, found by `ac-verifier` on this change's own pre-merge gate: the
    # `build_parser` factory catches a change INSIDE the factory, and nothing
    # caught `main` ceasing to call it. Measured — `main` rebuilt with an
    # inline `argparse.ArgumentParser` left every vector above green, which is
    # exactly the outcome the factory was introduced to prevent. So drive
    # `main` ITSELF. It stays offline because the parse fails before any
    # network call, and a `main` that RETURNS instead of raising is a failure
    # too: that would mean it accepted the junk argv.
    usage_checks += 1
    real_argv = sys.argv
    try:
        sys.argv = ["check-ci-checks.py", "--", "--pr", "1115"]
        with contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            returned = main()
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else 1
        if code != EXIT_USAGE:
            failures.append(
                f"  usage/main(): exits {code}"
                + (f" (EXIT_FAILED, {EXIT_MEANINGS[EXIT_FAILED]!r}) — the T12 collision"
                   if code == EXIT_FAILED else "")
                + f", expected {EXIT_USAGE}; `main` must parse through `build_parser`"
            )
    except Exception as exc:  # noqa: BLE001 — a crash here must be a reported failure, not a traceback
        failures.append(f"  usage/main(): raised {type(exc).__name__}: {exc}")
    else:
        failures.append(
            f"  usage/main(): returned {returned!r} instead of refusing a junk argv — "
            "it parsed `-- --pr 1115` as valid"
        )
    finally:
        sys.argv = real_argv

    # And the `exit()` coercion, which has no other witness. A guard whose
    # outcome is redundant still needs a test (CLAUDE.md): without this, the
    # coercion reads as dead code and "the tests still pass without it" is a
    # persuasive argument for deleting it. Measured: removing it left the
    # self-test green.
    usage_checks += 1
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            build_parser().exit(EXIT_FAILED)
    except SystemExit as exc:
        if exc.code != EXIT_USAGE:
            failures.append(
                f"  usage/exit() coercion: `parser.exit({EXIT_FAILED})` gave {exc.code!r}, "
                f"expected {EXIT_USAGE} — an argparse that exits 2 outside `error()` "
                "would restore the collision"
            )
    except Exception as exc:  # noqa: BLE001
        failures.append(f"  usage/exit() coercion: raised {type(exc).__name__}: {exc}")
    else:
        failures.append("  usage/exit() coercion: `parser.exit` did not exit at all")

    if failures:
        print("check-ci-checks self-test FAILED:", file=sys.stderr)
        print("\n".join(failures), file=sys.stderr)
        return 1

    print(
        f"ci-check detector ok — {len(vectors)} decision vectors, "
        f"{len(diagnoses)} diagnosis vectors, "
        f"{rest_checks} REST-only checks (H27), "
        f"{null_window_checks} null-window checks (H29), "
        f"{cycle_checks} rebase-cycle checks (L17), "
        f"{usage_checks} usage-exit checks (T12), "
        f"{len(names)} check(s) declared by the workflows ({', '.join(names)})"
    )
    return EXIT_OK


# --------------------------------------------------------------------------


def main() -> int:
    # Usage errors exit EXIT_USAGE (64), not argparse's 2 — see `build_parser`
    # and EXIT_USAGE above.
    args = build_parser().parse_args()

    if args.self_test:
        return self_test()

    expected, problems = expected_check_names()
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        return EXIT_ERROR

    try:
        slug = repo_slug()
        if args.sha:
            sha, facts = args.sha, None
            print(f"commit {sha} in {slug}")
        else:
            facts = pr_facts(slug, args.pr)
            sha = facts["headRefOid"]
            print(
                f"PR #{facts['number']} ({facts['headRefName']}) in {slug}\n"
                f"head commit (headRefOid): {sha}"
            )
        runs = check_runs_for(slug, sha)
    except (RuntimeError, OSError) as err:
        # EXIT_ERROR, not EXIT_NOT_CHECKED. "I could not ask GitHub" and
        # "GitHub says nothing ran" are different answers with different
        # remedies, and giving them one exit code would blur the single signal
        # this script exists to produce. `OSError` covers `gh` missing from
        # PATH, which otherwise exits 1 with a traceback.
        print(str(err) or repr(err), file=sys.stderr)
        return EXIT_ERROR

    code, lines = evaluate(expected, runs)

    note = ""
    if facts is not None:
        # `diagnose` may REVISE the code: a green set on a CONFLICTING pull
        # request is EXIT_STALE, not EXIT_OK. So it has to run before the
        # stream is chosen, or the one state a human misreads would be printed
        # to stdout looking like a pass.
        code, note = diagnose(code, facts)
        # Advisory only: it adds a line, never changes `code`.
        cycles = conflict_followup(
            facts, conflict_log_path(), time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        )
        if cycles:
            note = f"{note}\n\n{cycles}" if note else cycles

    stream = sys.stdout if code == EXIT_OK else sys.stderr
    print("\n".join(lines), file=stream)
    if note:
        print("\n" + note, file=stream)

    return code


if __name__ == "__main__":
    sys.exit(main())
