#!/usr/bin/env python3
"""Re-ask govulncheck on a schedule, and land the answer where somebody reads it.

## The failure this prevents (H48, #1282)

`govulncheck` runs on `push` and `pull_request` only. **A green
`Backend (Go)` is a statement about the Go standard library as understood on
the day it ran, and it does not stay true.** Nothing re-asks it, so a quiet
`main` accumulates a failure whose date nobody can see.

Measured, and this is not hypothetical: `main`'s last CI run before
2026-12-22 was 2026-09-30, and `Backend (Go)` on it was green with both
govulncheck steps included. Eighty-three days later, on a clean checkout of
that same commit, the same command found **16 reachable stdlib
vulnerabilities in `backend/` and 15 in `engine/`**. Four Go stdlib advisory
batches had landed underneath it (fixed in go1.26.9, .10, .11 and .12) and no
run ever re-asked. The next push to `main` would have inherited that failure
and it would have read as that push's fault.

This is CLAUDE.md's *absence is not evidence* rule pointed at **time** rather
than at check counts.

## What this does

`.github/workflows/vuln-watch.yml` runs the two scans weekly against the
default branch and hands their output here. This script decides what the
result means and writes it to **one tracking issue**, because an issue is
what this repo already treats as the open list — a red tick in the Actions
tab is the same silence in a new costume.

Three states, and a different write for each:

- **findings** — the tracking issue is opened (or reopened), labelled
  `vuln-watch`, and its body rewritten with the dated finding set. A comment
  is posted only when the finding set CHANGES, so a weekly re-scan of a known
  problem does not grow a comment per week. **The run still concludes
  `success`**, with a `::warning::` annotation — the issue is the signal, and
  a red run here would break the freshness clock below.
- **clean, with the issue open** — a dated comment saying so, and the issue
  closes. That is the release gesture, and it is one the machinery performs
  itself (see "verify that it can PASS" below).
- **clean, with no issue** — nothing is written. The healthy path costs
  nobody an issue, a comment or a notification.

## Telling "did not fire" from "passed" (the third acceptance criterion)

A scheduled workflow that silently stops is indistinguishable from one that
keeps passing — both are an absence. Within GitHub Actions nothing can prove
its own schedule alive: if the cron does not fire, no step of it runs to say
so. So the detector is deliberately put somewhere that definitely runs — the
`Scripts (Python)` job, on every pull request and every push to `main`:

    python3 scripts/vuln-watch.py --freshness

It asks for this workflow's own run history and fails when the newest
**successful** run is older than STALE_AFTER_DAYS. A failure there names its
own cause ("the scheduled scan last succeeded N days ago"), which is the
opposite of the ambush this ticket is about: an unexplained govulncheck
failure attributed to whichever pull request happened to be next.

Three properties of that check are load-bearing, and each was arrived at by
asking how it could be vacuous:

1. **It counts `schedule` runs on the default branch that concluded
   `success`, and nothing else.** All three qualifiers were found by review,
   and the first version had none of them right:

   - *event and branch*: asking for every run meant **one hand
     `workflow_dispatch`, from any branch, made the watchdog report a dead
     cron alive.** A dispatch proves the machinery; it says nothing about
     whether the schedule fires.
   - *conclusion*: a workflow that fires weekly and fails every time is not
     fresh. That is also why a scan error (below) writes nothing to the
     issue — a red run plus a staleness clock is already the right signal,
     and a transient network blip should not file a ticket.
   - *and therefore findings may NOT make the run red*, which is the subtler
     half: see the exit-code note in `decide`. A scan that fired and
     correctly found an advisory would otherwise conclude `failure` and be
     reported here as a stopped schedule — on every pull request and on
     `main` — about a scan that had just worked.
2. **"Never run" is tolerated, but only briefly and only once.** Tolerating
   it unconditionally would be the hole this whole script is about — a cron
   with a typo never runs, so "no runs ever" would stay green forever.
   Refusing it outright is the opposite failure: the push-to-`main` run that
   follows this merge lands minutes later and the first weekly cron is up to
   seven days after that, so merging would immediately redden `main`. The
   resolution is a window of the SAME ten days, measured from when the
   workflow file last changed on the default branch, and granted only when
   the workflow has never run at all — a workflow that fires and fails every
   time gets none.
3. **It is checked against the workflow this repo actually declares.** The
   self-test reads `.github/workflows/vuln-watch.yml` and asserts the
   govulncheck pin matches `package.json`'s `check:govulncheck-api`, so a
   future bump of one cannot leave the scheduled scan quietly running an
   older tool against an older advisory database.

## The exit code govulncheck is invoked through is NOT 3

Measured 2026-12-22 on a deliberately aged `go 1.26.1` directive:
govulncheck's own exit status is 3 on findings, but it is invoked as
`go run golang.org/x/vuln/cmd/govulncheck@v1.7.0` — matching `ci.yml` and
`package.json` exactly — and `go run` prints `exit status 3` and itself
exits **1**. Anything keyed on 3 would therefore classify a real finding as a
tool error. This script keys on 0-vs-non-zero and then on whether finding ids
were parsed, which is true under both invocations.

## The parser carries its own positive control

A regex with no positive control reports zero silently, and zero findings is
exactly the answer this script exists to doubt. Two guards:

- `--self-test` parses a real recorded govulncheck transcript and asserts the
  exact ids come back, plus a real clean transcript and asserts none do.
- At runtime, `parse_findings` cross-checks its id count against
  govulncheck's own summary sentence ("Your code is affected by N
  vulnerabilities …"). Disagreement is reported as a parse error rather than
  as a smaller number, because an undercount here reads as good news.

## What it does not promise

- Stdlib-only, REST-only, Python 3.10+ (`X | None`), like its siblings. It
  spends no GraphQL: the fleet shares one budget (H27, #1099).
- It adds **no check run to any pull request.** `vuln-watch.yml` never
  triggers on `pull_request`, so `scripts/check-ci-checks.py`'s derived
  expected set and `EXPECTED_CHECK_RUNS` are unchanged — the self-test
  asserts that, so a later edit adding the trigger fails here rather than
  silently moving the bar.
- It does not scan anything itself. The workflow runs govulncheck; this reads
  what it wrote.
- It covers the Go scans only. `check:expo-compat` and the Trivy container
  scan decay the same way and are not wired in here — see H54 (#1293). The
  `--report` interface takes `name=transcript:exit` pairs precisely so adding
  one is a step and a `--result`, not a rewrite.
"""

import argparse
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW_PATH = ROOT / ".github/workflows/vuln-watch.yml"
WORKFLOW_FILE = ".github/workflows/vuln-watch.yml"
PKG = ROOT / "package.json"
POLICY = ROOT / ".vola-agent/policy.json"

# The one label this writes. Created on demand, like `conflict-label.py` does
# with `needs-rebase`, so the workflow needs no repository setup beyond its
# token.
LABEL = "vuln-watch"

# A weekly cron plus slack. Three days is enough for a queued run, a retried
# runner, or a cron that drifts off the hour, and short enough that a schedule
# which has genuinely stopped is named within one extra cycle rather than one
# extra month.
STALE_AFTER_DAYS = 10

# State lives in the issue body, not in a file: an HTML comment renders as
# nothing, so there is no external store to keep in step. Note the limit,
# which review caught the first wording overstating: the STATE survives a
# human's edit, but `render_body` rewrites the body in full, so a sentence
# somebody adds to it is erased by the next run that writes.
SENTINEL = "<!-- vola-vuln-watch:v1 "
SENTINEL_END = " -->"

ISSUE_TITLE = "Scheduled vulnerability scan: reachable advisories on the default branch"

# govulncheck prints exactly one section by default, `=== Symbol Results ===`,
# and it is the REACHABLE set — the gating threshold `ci.yml` documents at
# length. Not-called vulnerabilities are summarised in prose and never get a
# `Vulnerability #N:` heading, which is why this anchors on the heading rather
# than on any GO- id in the text (the "More info" URL repeats the same id, and
# a bare id scan would also pick up sections a future `-show` flag adds).
FINDING_RE = re.compile(r"^Vulnerability #\d+: (GO-\d{4}-\d+)", re.MULTILINE)
SUMMARY_RE = re.compile(r"affected by (\d+) vulnerabilit")
CLEAN_RE = re.compile(r"^No vulnerabilities found\.?$", re.MULTILINE)


# --------------------------------------------------------------------------
# Pure core: parsing and deciding. Everything below this line up to `main` is
# side-effect free, which is what makes the self-test worth anything.
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Scan:
    """One module's scan, as the workflow reported it."""

    name: str
    exit_code: int
    output: str


@dataclass(frozen=True)
class Parsed:
    """What a scan's transcript says. `error` means: do not trust the rest."""

    name: str
    findings: tuple[str, ...] = ()
    error: str | None = None


@dataclass
class Plan:
    """What to write, and what to exit with. No API call is implied by a
    field being set — `execute` is the only thing that writes."""

    state: str  # "clean" | "findings" | "error"
    summary: str
    create_issue: bool = False
    reopen_issue: bool = False
    close_issue: bool = False
    new_body: str | None = None
    comment: str | None = None
    exit_code: int = 0
    notes: list[str] = field(default_factory=list)


def parse_findings(name: str, exit_code: int, output: str) -> Parsed:
    """The reachable advisory ids in one govulncheck transcript.

    Cross-checks its own count against govulncheck's summary sentence: an
    undercount reads as good news, so it is reported as an error instead.
    """
    ids = tuple(sorted(set(FINDING_RE.findall(output))))
    claimed = SUMMARY_RE.search(output)

    if exit_code == 0:
        if ids:
            return Parsed(name, error=f"exit 0 but {len(ids)} finding(s) parsed — "
                                      "govulncheck's exit code and its output disagree")
        if not CLEAN_RE.search(output):
            return Parsed(name, error="exit 0 but the transcript does not say "
                                      "'No vulnerabilities found.' — output not "
                                      "recognised, so 'clean' is not trustworthy")
        return Parsed(name)

    # Non-zero. `go run` collapses govulncheck's 3 to 1 (see the module
    # docstring), so the exit code cannot classify this on its own — the
    # transcript does.
    if not ids:
        return Parsed(name, error=f"exit {exit_code} and no findings parsed — the "
                                  "scan itself failed (toolchain, network or "
                                  "module resolution), which is not a clean result")
    if claimed is None:
        return Parsed(name, error=f"{len(ids)} finding(s) parsed but no "
                                  "'affected by N vulnerabilities' summary to "
                                  "check them against")
    if int(claimed.group(1)) != len(ids):
        return Parsed(name, error=f"parsed {len(ids)} finding(s) but govulncheck "
                                  f"says {claimed.group(1)} — the parser and the "
                                  "tool disagree, so neither number is reported")
    return Parsed(name, findings=ids)


def read_state(body: str) -> dict:
    """The machine state embedded in the tracking issue's body, or {}."""
    start = body.find(SENTINEL)
    if start == -1:
        return {}
    end = body.find(SENTINEL_END, start)
    if end == -1:
        return {}
    try:
        state = json.loads(body[start + len(SENTINEL):end])
    except (ValueError, TypeError):
        return {}
    # `[]` and `1` are valid JSON and would sail past the except clause, then
    # raise AttributeError at the first `.get` — turning a mangled issue body
    # into a run that fails on every scan until a human repairs it. Found in
    # review.
    return state if isinstance(state, dict) else {}


def render_body(parsed: list[Parsed], scanned_at: str, run_url: str | None) -> str:
    """The tracking issue's body. Rewritten in full on every run that writes."""
    state = {
        "last_scan": scanned_at,
        "findings": {p.name: list(p.findings) for p in parsed},
    }
    lines = [
        f"**Last scan: {scanned_at}**",
        "",
        "Maintained by `.github/workflows/vuln-watch.yml` (H48, #1282). It "
        "re-asks `govulncheck` weekly, because a green `Backend (Go)` is a "
        "statement about the Go standard library on the day it ran and does "
        "not stay true.",
        "",
        "This issue is machine-maintained: it holds **no ticket id**, it is "
        "not on the board, and it closes itself when a later scan comes back "
        "clean. It is not free work to claim — the fix is a toolchain or "
        "dependency bump, filed as its own ticket if it needs one.",
        "",
    ]
    for p in parsed:
        if p.error:
            lines.append(f"- `{p.name}/` — **scan did not complete**: {p.error}")
        elif p.findings:
            lines.append(f"- `{p.name}/` — **{len(p.findings)} reachable**: "
                         + ", ".join(f"[{i}](https://pkg.go.dev/vuln/{i})"
                                     for i in p.findings))
        else:
            lines.append(f"- `{p.name}/` — clean")
    lines.append("")
    if run_url:
        lines.append(f"Full output: {run_url}")
        lines.append("")
    lines.append("Reproduce locally: `pnpm run check:govulncheck-api` and "
                 "`pnpm run check:govulncheck-engine`.")
    lines.append("")
    lines.append(SENTINEL + json.dumps(state, sort_keys=True) + SENTINEL_END)
    return "\n".join(lines)


def decide(parsed: list[Parsed], issue: dict | None, scanned_at: str,
           run_url: str | None = None) -> Plan:
    """What this run means, and what to write. Pure.

    `issue` is the tracking issue as REST returns it, or None if there has
    never been one.
    """
    errors = [p for p in parsed if p.error]
    found = [p for p in parsed if p.findings]
    open_now = bool(issue) and issue.get("state") == "open"

    if errors:
        # Deliberately writes nothing. A scan that cannot run is loud as a red
        # run, and `--freshness` turns a PERSISTENT failure into a dated one,
        # because it counts successful runs only. Filing an issue per transient
        # network blip would train everyone to ignore this label.
        detail = "; ".join(f"{p.name}: {p.error}" for p in errors)
        return Plan(
            state="error",
            summary=f"scan did not complete — {detail}",
            exit_code=1,
            notes=["no issue written: a run that failed to scan is reported by "
                   "its own red run, and by --freshness if it persists"],
        )

    if found:
        previous = read_state(issue.get("body") or "") if issue else {}
        now = {p.name: list(p.findings) for p in parsed}
        changed = previous.get("findings") != now
        total = sum(len(p.findings) for p in found)
        where = ", ".join(f"{p.name}/ {len(p.findings)}" for p in found)
        plan = Plan(
            state="findings",
            summary=f"{total} reachable advisor{'y' if total == 1 else 'ies'} ({where})",
            new_body=render_body(parsed, scanned_at, run_url),
            # EXIT 0, and this is the correction that mattered most in review.
            #
            # The first version exited 1 here, on the reasonable-sounding
            # ground that a finding should make the run red. It collides with
            # the freshness clock, which counts SUCCESSFUL runs: a schedule
            # firing perfectly and correctly finding an advisory would
            # conclude `failure`, so `--freshness` would start reporting "the
            # schedule has stopped" — on every pull request and on `main` —
            # about a scan that had just worked. The watchdog could not tell
            # its own liveness from its own findings, inside the ticket about
            # exactly that confusion.
            #
            # So the states are separated at the source: a run's conclusion
            # answers "did the scan run and report", and the tracking ISSUE
            # answers "what did it find". That is already what this workflow
            # says it is for — its header says nothing here can block a merge,
            # and a red tick nobody is subscribed to is the silence this
            # replaces. A `::warning::` annotation keeps the finding visible
            # on the run itself without lying to the clock.
            exit_code=0,
        )
        if issue is None:
            plan.create_issue = True
            plan.comment = None  # the body already says everything.
        else:
            plan.reopen_issue = not open_now
            if changed or not open_now:
                lines = [f"Scan at {scanned_at}: "
                         f"{total} reachable advisor{'y' if total == 1 else 'ies'}."]
                for p in parsed:
                    if p.findings:
                        lines.append(f"- `{p.name}/`: " + ", ".join(p.findings))
                    else:
                        lines.append(f"- `{p.name}/`: clean")
                if run_url:
                    lines.append("")
                    lines.append(f"Full output: {run_url}")
                plan.comment = "\n".join(lines)
            else:
                plan.notes.append("finding set unchanged since the last scan — "
                                  "body updated, no comment")
        return plan

    # Clean.
    if open_now:
        return Plan(
            state="clean",
            summary="clean — closing the tracking issue",
            new_body=render_body(parsed, scanned_at, run_url),
            comment=f"Scan at {scanned_at}: clean. Both modules report no "
                    "reachable advisories, so this closes. A later scan that "
                    "finds something reopens it.",
            close_issue=True,
        )
    return Plan(
        state="clean",
        summary="clean — nothing written",
        notes=["the healthy path writes nothing: no issue, no comment, no "
               "notification"],
    )


def writes_allowed(env_ref: str, git_branch: str, default_branch: str) -> bool:
    """Whether this invocation may write to the shared tracking issue. Pure.

    The shared issue is the one piece of state every run of this script
    contends for, and `execute` rewrites it in full and can close it. So the
    rule is positive, not negative: writing is allowed only from the default
    branch, established by Actions' own `GITHUB_REF_NAME` where there is one
    and by the checked-out branch otherwise.

    The first version asked the opposite question — "is the ref something
    other than the default" — which answered NO when the ref was simply
    unknown, so any local `--report` wrote to the real issue from whatever
    branch it was on. Found in review, along with the fact that nothing
    tested this guard at all.
    """
    ref = (env_ref or git_branch or "").strip()
    return ref == default_branch


def freshness_verdict(runs: list[dict], landed_at: datetime | None, now: datetime,
                      default_branch: str = "main",
                      stale_after_days: int = STALE_AFTER_DAYS) -> tuple[int, str]:
    """Whether the schedule is still firing. Pure. Returns (exit code, message).

    `runs` are this workflow's runs as REST returns them; only `success`
    counts, for the reason in the module docstring. `landed_at` is when the
    workflow file last changed on the default branch, or None if it is not
    there at all.

    The grace window exists because without it **merging this would turn
    `main` red**: the push-to-`main` CI run happens within a minute of the
    merge and the first weekly cron is up to seven days later, so "on the
    default branch with zero successful runs" would fail immediately. That is
    the "verify that it can PASS" rule — a gate whose first act is to break
    the branch it was added to protect gets reverted, and takes the problem
    with it.

    Two things keep the window from becoming the hole this script is about:
    it is the SAME ten days, so a cron that never fires is named one cycle
    later rather than never; and it applies only when the workflow has never
    run AT ALL. A workflow that fires and fails every time gets no grace.

    **Only `schedule` runs on the default branch count, and that was a real
    defect, not a precaution.** The first version asked for every run of the
    workflow, so **one `workflow_dispatch` — from any branch — made the
    watchdog report the cron alive while the cron was dead.** A hand dispatch
    proves the machinery works; it says nothing about whether the schedule
    fires, which is the entire question here. The filter is applied HERE as
    well as in the REST query, so the verdict is right about whatever it is
    handed rather than only about what this script happens to ask for.
    """
    relevant = [r for r in runs
                if r.get("event") == "schedule"
                and r.get("head_branch") in (None, default_branch)]

    successes = []
    for r in relevant:
        if r.get("conclusion") != "success":
            continue
        # `created_at`, NEVER `updated_at` — the third fail-open review found,
        # and it was verified against the live API rather than reasoned about:
        # re-running a workflow run advances `updated_at` and leaves
        # `created_at` alone (confirmed on a public repo, a run at
        # `run_attempt: 2`). So "Re-run jobs" on an old scheduled run would
        # otherwise reset this clock and make a dead cron read alive — for up
        # to ~40 days, since GitHub only allows re-runs for about 30. Worse,
        # a re-run scans the OLD commit, so the answer it writes to the
        # tracking issue is about code that is no longer `main`.
        stamp = r.get("created_at")
        if not stamp:
            continue
        try:
            successes.append(datetime.fromisoformat(stamp.replace("Z", "+00:00")))
        except ValueError:
            continue

    if not successes:
        if relevant:
            return 1, (
                f"{WORKFLOW_FILE} has fired on schedule {len(relevant)} time(s) and "
                "never completed successfully. It is firing and failing, which is "
                "not freshness: read the newest run."
            )
        if runs:
            return 1, (
                f"{WORKFLOW_FILE} has {len(runs)} run(s) but NONE of them is a "
                f"`schedule` run on {default_branch}. A hand dispatch proves the "
                "machinery, not the cron — the schedule is not firing."
            )
        if landed_at is None:
            return 0, (
                f"note: {WORKFLOW_FILE} is not on the default branch yet, so it "
                "has never run — correct for the pull request that adds it."
            )
        waited = (now - landed_at).total_seconds() / 86400
        if waited <= stale_after_days:
            return 0, (
                f"note: {WORKFLOW_FILE} landed on the default branch "
                f"{waited:.1f} days ago and has not fired yet. Within the "
                f"{stale_after_days}-day window a first run is allowed; after it, "
                "this fails."
            )
        return 1, (
            f"{WORKFLOW_FILE} has been on the default branch for {waited:.1f} days "
            "and has NEVER fired on schedule. Check its cron, and check whether "
            "GitHub disabled the schedule: `gh workflow enable vuln-watch.yml`. "
            "Note a hand dispatch will NOT clear this check — only a `schedule` "
            f"run on {default_branch} will, which is the point."
        )

    newest = max(successes)
    age = now - newest
    days = age.total_seconds() / 86400
    if age > timedelta(days=stale_after_days):
        return 1, (
            f"the scheduled vulnerability scan last succeeded {days:.1f} days ago "
            f"({newest.isoformat()}), over the {stale_after_days}-day threshold. "
            "A schedule that has stopped looks exactly like one that keeps "
            "passing — this is that difference. Check whether GitHub disabled "
            "the schedule (it does so after 60 days of repository inactivity): "
            "`gh workflow enable vuln-watch.yml`. A hand dispatch will not clear "
            f"this — only a `schedule` run on {default_branch} will, so if the "
            "newest scheduled run merely FAILED, re-running it (`gh run rerun "
            "<id>`) is the quick fix; a re-run keeps its original created_at, "
            "so it clears this only while that run is itself inside the window."
        )
    return 0, (
        f"the scheduled vulnerability scan last succeeded {days:.1f} days ago "
        f"({newest.isoformat()}), within the {stale_after_days}-day threshold."
    )


# --------------------------------------------------------------------------
# The outside world.
# --------------------------------------------------------------------------


def gh(path: str, method: str = "GET", fields: dict | None = None,
       allow_status: tuple[int, ...] = ()) -> object:
    """One REST call through `gh api`, and nothing else.

    A PATH, not arbitrary `gh` arguments, for the same reason
    `check-ci-checks.py` takes one: `gh issue`/`gh pr` are GraphQL underneath,
    and the fleet shares a single GraphQL budget (H27, #1099).
    """
    if path.lstrip("/").split("?", 1)[0].split("/", 1)[0] == "graphql":
        raise RuntimeError("vuln-watch is REST-only (H27, #1099): refusing a "
                           "GraphQL call.")
    cmd = ["gh", "api", "-X", method, path]
    for key, value in (fields or {}).items():
        if isinstance(value, list):
            for item in value:
                cmd += ["-f", f"{key}[]={item}"]
        else:
            cmd += ["-f", f"{key}={value}"]
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=str(ROOT))
    if proc.returncode != 0:
        for status in allow_status:
            if f"HTTP {status}" in proc.stderr:
                return None
        raise RuntimeError(f"`gh api -X {method} {path}` failed "
                           f"({proc.returncode}):\n{proc.stderr.strip()}")
    return json.loads(proc.stdout) if proc.stdout.strip() else None


def repo_slug() -> str:
    """Which repository to ask about, without `gh repo view` (GraphQL)."""
    env = os.environ.get("GITHUB_REPOSITORY", "").strip() or \
        os.environ.get("GH_REPO", "").strip()
    if env:
        return env
    proc = subprocess.run(["git", "config", "--get", "remote.origin.url"],
                          capture_output=True, text=True, cwd=str(ROOT))
    match = re.search(r"github\.com[:/]([^/\s]+)/([^/\s]+?)(?:\.git)?/?$",
                      proc.stdout.strip())
    if not match:
        raise RuntimeError("could not tell which GitHub repository this is: set "
                           "GITHUB_REPOSITORY=owner/repo.")
    return f"{match.group(1)}/{match.group(2)}"


def default_branch() -> str:
    """From `.vola-agent/policy.json` — the one place this repo records it."""
    return json.loads(POLICY.read_text())["base_branch"]


def current_branch() -> str:
    """The checked-out branch, for the write guard when there is no
    `GITHUB_REF_NAME` (a local run). Empty if git cannot say."""
    proc = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"],
                          capture_output=True, text=True, cwd=str(ROOT))
    return proc.stdout.strip() if proc.returncode == 0 else ""


def is_tracking_issue(item: dict) -> bool:
    """Whether this is OUR tracking issue, and nothing else's. Pure.

    Deliberately strict, because the cost of a false positive is not a
    duplicate — it is destruction. `execute` rewrites this issue's body in
    full and closes it on a clean scan, so adopting somebody's hand-written
    ticket because they happened to label it `vuln-watch` would overwrite it
    and close it as completed. Review probed exactly that against a ticket
    shaped like #1282 and watched it happen.

    The sentinel is the real identity (this script wrote it). The exact title
    is accepted too, for the one run between creating the issue and its body
    being read back. Anything else is somebody else's issue: the worst case
    then is a second tracking issue, which is noise rather than data loss.
    """
    if "pull_request" in item:
        return False
    if SENTINEL in (item.get("body") or ""):
        return True
    return (item.get("title") or "").strip() == ISSUE_TITLE


def find_issue(slug: str) -> dict | None:
    """The tracking issue, newest first, or None.

    The issues endpoint returns pull requests too; `is_tracking_issue` skips
    them, along with anything this script did not create.
    """
    items = gh(f"/repos/{slug}/issues?labels={LABEL}&state=all&per_page=100") or []
    for item in items:
        if is_tracking_issue(item):
            return item
    return None


def ensure_label(slug: str) -> None:
    gh(f"/repos/{slug}/labels", method="POST", allow_status=(422,), fields={
        "name": LABEL,
        "color": "B60205",
        "description": "Maintained by vuln-watch.yml — a scheduled scan found "
                       "reachable advisories",
    })


def execute(plan: Plan, slug: str, issue: dict | None) -> None:
    """Perform the plan's writes. The only function here that mutates GitHub."""
    if plan.create_issue:
        ensure_label(slug)
        created = gh(f"/repos/{slug}/issues", method="POST", fields={
            "title": ISSUE_TITLE,
            "body": plan.new_body or "",
            "labels": [LABEL],
        })
        print(f"opened #{created['number']}")
        return

    if issue is None:
        return

    number = issue["number"]
    if plan.new_body is not None or plan.reopen_issue or plan.close_issue:
        fields: dict = {}
        if plan.new_body is not None:
            fields["body"] = plan.new_body
        if plan.reopen_issue:
            fields["state"] = "open"
        if plan.close_issue:
            fields["state"] = "closed"
            fields["state_reason"] = "completed"
        gh(f"/repos/{slug}/issues/{number}", method="PATCH", fields=fields)
    if plan.comment:
        gh(f"/repos/{slug}/issues/{number}/comments", method="POST",
           fields={"body": plan.comment})
    print(f"updated #{number}"
          + (" (reopened)" if plan.reopen_issue else "")
          + (" (closed)" if plan.close_issue else ""))


def step_summary(text: str) -> None:
    """Write to the run's own job summary, so a run that fired says so even
    when it wrote nothing else."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(text + "\n")


# --------------------------------------------------------------------------
# Modes.
# --------------------------------------------------------------------------


def run_report(args: argparse.Namespace) -> int:
    scans: list[Scan] = []
    for spec in args.result:
        # name=path:exit
        name, _, rest = spec.partition("=")
        path, _, code = rest.rpartition(":")
        if not name or not path or not code.lstrip("-").isdigit():
            raise SystemExit(f"--result wants name=path:exit, got {spec!r}")
        scans.append(Scan(name=name, exit_code=int(code),
                          output=Path(path).read_text(errors="replace")))
    if not scans:
        raise SystemExit("--report needs at least one --result")

    parsed = [parse_findings(s.name, s.exit_code, s.output) for s in scans]
    scanned_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")
    slug = repo_slug()
    run_url = None
    if os.environ.get("GITHUB_RUN_ID"):
        run_url = (f"https://github.com/{slug}/actions/runs/"
                   f"{os.environ['GITHUB_RUN_ID']}")

    # Defence in depth on the Python side, independent of the YAML gate.
    # `workflow_dispatch` runs whatever ref it is given, with this job's
    # `issues: write` token — so a dispatch from a feature branch would write
    # (or CLOSE) the shared tracking issue using that branch's code and that
    # branch's scan. Dispatching needs repository write access, so this is not
    # a stranger's attack; it is a collaborator or an agent doing something
    # that looks harmless. The workflow gates the whole job to the default
    # branch, and this refuses to write even if that gate is ever removed.
    branch = default_branch()
    if not args.dry_run and not writes_allowed(
            os.environ.get("GITHUB_REF_NAME", ""), current_branch(), branch):
        print(f"not on {branch} (ref "
              f"{os.environ.get('GITHUB_REF_NAME') or current_branch() or '?'!r})"
              " — forcing --dry-run: a run off the default branch may scan, but "
              "may not write to the shared tracking issue")
        args.dry_run = True

    issue = find_issue(slug)
    plan = decide(parsed, issue, scanned_at, run_url)

    print(f"state: {plan.state}")
    print(f"summary: {plan.summary}")
    # Visible on the run itself without making the run red — see the exit-code
    # reasoning in `decide`. GitHub renders this in the job log and on the run
    # summary page.
    if plan.state == "findings":
        print(f"::warning title=Reachable advisories::{plan.summary} — see the "
              f"`{LABEL}` tracking issue")
    for note in plan.notes:
        print(f"note: {note}")
    step_summary(f"**govulncheck, {scanned_at}** — {plan.summary}")

    if args.dry_run:
        print("dry run: nothing written")
        if plan.new_body:
            print("--- issue body would become ---")
            print(plan.new_body)
        if plan.comment:
            print("--- comment would be ---")
            print(plan.comment)
    else:
        execute(plan, slug, issue)
    return plan.exit_code


def run_freshness(_args: argparse.Namespace) -> int:
    slug = repo_slug()
    branch = default_branch()
    # 404 here is not an error: GitHub resolves a workflow by filename only
    # once that file is on the default branch, so the pull request that ADDS
    # the workflow gets a 404 rather than an empty list. Both mean "no runs",
    # and `workflow_on_default` below is what decides whether that is allowed.
    # `event=schedule&branch=<default>`: a hand dispatch, and a run on somebody's
    # feature branch, are not evidence that the CRON fires — which is the only
    # question this mode asks. `freshness_verdict` re-applies both filters, so
    # neither this query nor that function is load-bearing alone.
    runs = (gh(f"/repos/{slug}/actions/workflows/"
               f"{WORKFLOW_FILE.rsplit('/', 1)[-1]}/runs"
               f"?event=schedule&branch={branch}&per_page=100",
               allow_status=(404,))
            or {}).get("workflow_runs", [])
    # When the workflow last changed on the default branch — None if it is not
    # there at all (the pull request that adds it). The NEWEST commit touching
    # the path, not the oldest: an edit is nearly always somebody fixing the
    # thing, so re-granting the window is the behaviour you want. Note what
    # that costs, which an earlier wording here understated: the window is NOT
    # bounded to ten days overall — any commit touching this file re-grants
    # it, Dependabot's weekly `github-actions` bumps included. It only applies
    # while there has never been a scheduled run AT ALL; once one exists the
    # clock above answers and ignores this entirely.
    commits = gh(f"/repos/{slug}/commits?path={WORKFLOW_FILE}&sha={branch}"
                 f"&per_page=1", allow_status=(404, 422)) or []
    landed_at = None
    if commits:
        stamp = (commits[0].get("commit", {}).get("committer", {}) or {}).get("date")
        if stamp:
            landed_at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))

    code, message = freshness_verdict(runs, landed_at, datetime.now(timezone.utc),
                                      default_branch=branch)
    print(message)
    return code


def self_test() -> int:
    """Offline. Proves the parser can see, the decision table decides, and the
    workflow still declares what the rest of this depends on."""
    failures: list[str] = []

    def check(label: str, condition: bool, detail: str = "") -> None:
        if not condition:
            failures.append(f"{label}{': ' + detail if detail else ''}")

    # --- the parser, positive control first -------------------------------
    # A real transcript, recorded 2026-12-22 by setting backend/go.mod's
    # directive back to `go 1.26.1` and running the exact pinned command.
    # Trimmed to three of its thirty-one blocks, with the summary count
    # adjusted to match the trim so the cross-check still holds.
    real = """=== Symbol Results ===

Vulnerability #1: GO-2026-7052
    Excessive CPU usage in ReverseProxy when forwarding many trailers in
    net/http/httputil
  More info: https://pkg.go.dev/vuln/GO-2026-7052
  Standard library
    Found in: net/http@go1.26.1
    Fixed in: net/http@go1.26.12
    Example traces found:
      #1: internal/modules/food/barcode.go:193:26: food.OpenFoodFacts.Resolve calls http.Client.Do

Vulnerability #2: GO-2026-7051
    Excessive CPU consumption in IDNA processing in net/http
  More info: https://pkg.go.dev/vuln/GO-2026-7051
  Standard library
    Found in: net/http@go1.26.1
    Fixed in: net/http@go1.26.12

Vulnerability #3: GO-2026-6218
    Stack exhaustion in Parse
  More info: https://pkg.go.dev/vuln/GO-2026-6218
  Standard library

Your code is affected by 3 vulnerabilities from the Go standard library.
This scan also found 8 vulnerabilities in packages you import and 9
vulnerabilities in modules you require, but your code doesn't appear to call
these vulnerabilities.
exit status 3
"""
    got = parse_findings("backend", 1, real)
    check("parser positive control", got.error is None, got.error or "")
    check("parser positive control ids",
          got.findings == ("GO-2026-6218", "GO-2026-7051", "GO-2026-7052"),
          repr(got.findings))
    # The same ids appear again on the `More info:` lines — if dedupe broke,
    # the count cross-check would catch it, which is the point of having both.
    check("parser dedupes repeated ids", len(got.findings) == 3,
          repr(got.findings))

    clean = "No vulnerabilities found.\n"
    check("parser negative control", parse_findings("engine", 0, clean) ==
          Parsed("engine"), repr(parse_findings("engine", 0, clean)))

    # A transcript whose summary disagrees with its blocks must NOT report the
    # smaller number: an undercount reads as good news.
    mismatch = real.replace("affected by 3 vulnerabilities",
                            "affected by 9 vulnerabilities")
    check("parser refuses a count it cannot corroborate",
          parse_findings("backend", 1, mismatch).error is not None)

    # Non-zero with nothing parseable is a failed scan, never a clean one.
    check("failed scan is not clean",
          parse_findings("backend", 2, "go: cannot load module\n").error is not None)
    # Exit 0 with an unrecognised transcript is not clean either.
    check("unrecognised transcript is not clean",
          parse_findings("backend", 0, "something else entirely\n").error is not None)
    # And the measured reality: `go run` reports 1, not 3, on findings.
    check("findings are recognised at exit 1 (go run collapses 3)",
          parse_findings("backend", 1, real).findings != ())

    # --- the decision table -----------------------------------------------
    at = "2026-12-22T06:00Z"
    ok = [Parsed("backend"), Parsed("engine")]
    bad = [Parsed("backend", findings=("GO-2026-7052",)), Parsed("engine")]

    p = decide(ok, None, at)
    check("clean with no issue writes nothing",
          not (p.create_issue or p.comment or p.close_issue) and p.exit_code == 0)

    issue_open = {"number": 1, "state": "open",
                  "body": render_body(bad, "2026-12-15T06:00Z", None)}
    p = decide(ok, issue_open, at)
    check("clean with an open issue closes it",
          p.close_issue and p.comment is not None and p.exit_code == 0)

    p = decide(bad, None, at)
    check("findings with no issue opens one",
          p.create_issue and p.new_body is not None and p.exit_code == 0)

    p = decide(bad, issue_open, at)
    check("an unchanged finding set does not comment again",
          p.comment is None and p.new_body is not None and p.exit_code == 0)

    worse = [Parsed("backend", findings=("GO-2026-7052", "GO-2026-7051")),
             Parsed("engine")]
    p = decide(worse, issue_open, at)
    check("a changed finding set comments", p.comment is not None)

    issue_closed = {"number": 1, "state": "closed",
                    "body": render_body(bad, "2026-12-15T06:00Z", None)}
    p = decide(bad, issue_closed, at)
    check("findings reopen a closed issue",
          p.reopen_issue and p.comment is not None)

    p = decide([Parsed("backend", error="toolchain exploded"), Parsed("engine")],
               None, at)
    check("a failed scan writes no issue but exits non-zero",
          not p.create_issue and p.comment is None and p.exit_code == 1)

    # State round-trips through the body, or "changed" is always true and the
    # no-repeat-comment rule silently stops holding.
    check("state round-trips through the issue body",
          read_state(render_body(bad, at, None))["findings"]
          == {"backend": ["GO-2026-7052"], "engine": []})
    check("a body a human edited still parses",
          read_state("Some note somebody added.\n\n"
                     + render_body(bad, at, None))["last_scan"] == at)

    # --- freshness --------------------------------------------------------
    now = datetime(2026, 12, 22, 12, 0, tzinfo=timezone.utc)

    def run(when: str, conclusion: str = "success", event: str = "schedule",
            branch: str = "main", updated: str | None = None) -> dict:
        # `when` is created_at — the field the clock reads. `updated` defaults
        # to it and is set separately only by the re-run case below.
        return {"conclusion": conclusion, "created_at": when,
                "updated_at": updated or when, "event": event,
                "head_branch": branch}

    fresh = [run("2026-12-20T06:00:00Z")]
    stale = [run("2026-11-01T06:00:00Z")]
    failing = [run("2026-12-21T06:00:00Z", conclusion="failure"),
               run("2026-11-01T06:00:00Z")]

    just_landed = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
    long_landed = datetime(2026, 10, 1, 12, 0, tzinfo=timezone.utc)

    check("a fresh success passes",
          freshness_verdict(fresh, long_landed, now)[0] == 0)
    check("a stale success fails",
          freshness_verdict(stale, long_landed, now)[0] == 1)
    check("recent FAILURES do not count as fresh",
          freshness_verdict(failing, long_landed, now)[0] == 1)
    check("never-run passes while the workflow is not on the default branch",
          freshness_verdict([], None, now)[0] == 0)
    check("never-run passes inside the window after it lands (or merging this "
          "would redden main)",
          freshness_verdict([], just_landed, now)[0] == 0)
    check("never-run FAILS once the window has passed",
          freshness_verdict([], long_landed, now)[0] == 1)
    check("a workflow that fires and always fails gets no grace window",
          freshness_verdict([run("2026-12-21T06:00:00Z", conclusion="failure")],
                            just_landed, now)[0] == 1)

    # THE DEFECT REVIEW CAUGHT. A hand dispatch, or a run on a feature branch,
    # proves the machinery and says nothing about the cron — the first version
    # counted both, so one manual run made the watchdog report a dead schedule
    # alive. The third case is the exact shape of the bug: schedule stale,
    # dispatch recent.
    check("a recent hand DISPATCH does not count as the schedule firing",
          freshness_verdict([run("2026-12-21T06:00:00Z", event="workflow_dispatch")],
                            long_landed, now)[0] == 1)
    check("a recent run on a FEATURE BRANCH does not count",
          freshness_verdict([run("2026-12-21T06:00:00Z", branch="some-feature")],
                            long_landed, now)[0] == 1)
    check("a stale schedule is RED even when a manual run is fresh",
          freshness_verdict([run("2026-12-21T06:00:00Z", event="workflow_dispatch"),
                             run("2026-11-01T06:00:00Z")],
                            long_landed, now)[0] == 1)
    check("and a genuine scheduled run on the default branch still passes",
          freshness_verdict([run("2026-12-21T06:00:00Z", event="workflow_dispatch"),
                             run("2026-12-20T06:00:00Z")],
                            long_landed, now)[0] == 0)

    # THE THIRD FAIL-OPEN, also found in review and verified against the live
    # API: re-running a run advances `updated_at` and leaves `created_at`
    # alone, so ageing by `updated_at` let somebody revive a dead cron by
    # pressing "Re-run jobs" on a month-old run.
    check("re-running an OLD scheduled run does not revive a dead cron",
          freshness_verdict([run("2026-11-23T06:00:00Z",
                                 updated="2026-12-21T06:00:00Z")],
                            long_landed, now)[0] == 1)
    check("a re-run of a RECENT scheduled run still counts",
          freshness_verdict([run("2026-12-20T06:00:00Z",
                                 updated="2026-12-21T06:00:00Z")],
                            long_landed, now)[0] == 0)
    check("the threshold is the boundary, not a vibe",
          freshness_verdict([run("2026-12-12T13:00:00Z")],
                            long_landed, now)[0] == 0
          and freshness_verdict([run("2026-12-12T11:00:00Z")],
                                long_landed, now)[0] == 1)

    # The OTHER half of the same defect, and the one that would have reddened
    # every PR in the repo: a scan that fires and correctly finds an advisory
    # must still conclude `success`, or the freshness clock above reads a
    # working scan as a dead schedule. The issue is the signal; the run's
    # conclusion answers only "did it scan".
    check("findings do NOT make the run red (the clock counts successes)",
          decide(bad, None, at).exit_code == 0
          and decide(bad, issue_open, at).exit_code == 0
          and decide(bad, issue_closed, at).exit_code == 0)
    check("a scan that could not run DOES make the run red",
          decide([Parsed("backend", error="toolchain exploded")], None,
                 at).exit_code == 1)

    # --- the write guard, which nothing tested until review said so ---------
    check("writes are allowed from the default branch",
          writes_allowed("main", "", "main")
          and writes_allowed("", "main", "main"))
    check("writes are refused from a feature branch",
          not writes_allowed("some-feature", "", "main")
          and not writes_allowed("", "h48-scheduled-vuln", "main"))
    check("an UNKNOWN ref refuses rather than assumes (it is a local run)",
          not writes_allowed("", "", "main"))
    check("the env ref wins over the checked-out branch",
          writes_allowed("main", "some-feature", "main")
          and not writes_allowed("some-feature", "main", "main"))

    # --- whose issue is it ------------------------------------------------
    ours_body = {"title": "something a human renamed it to",
                 "body": render_body(bad, at, None)}
    check("an issue carrying our sentinel is ours", is_tracking_issue(ours_body))
    check("an issue with our exact title is ours (the first run after create)",
          is_tracking_issue({"title": ISSUE_TITLE, "body": "not written yet"}))
    check("a human's ticket that merely carries the label is NOT ours",
          not is_tracking_issue({"title": "H99 — something else entirely",
                                 "body": "mentions vuln-watch in passing"}))
    check("a pull request is never adopted",
          not is_tracking_issue({"title": ISSUE_TITLE, "body": "x",
                                 "pull_request": {}}))

    # --- a mangled body must not wedge every future run -------------------
    check("valid JSON that is not an object reads as no state",
          read_state(f"{SENTINEL}[]{SENTINEL_END}") == {}
          and read_state(f"{SENTINEL}1{SENTINEL_END}") == {}
          and read_state(f"{SENTINEL}not json{SENTINEL_END}") == {})

    # --- the workflow this all depends on ---------------------------------
    if not WORKFLOW_PATH.exists():
        failures.append(f"{WORKFLOW_FILE} is missing")
    else:
        wf = WORKFLOW_PATH.read_text()
        uncommented = "\n".join(l for l in wf.splitlines()
                                if not l.lstrip().startswith("#"))
        # The whole EXPECTED_CHECK_RUNS argument rests on this one line.
        check("vuln-watch adds no pull_request check run",
              not re.search(r"^\s*pull_request:", uncommented, re.MULTILINE))
        check("vuln-watch is scheduled", "schedule:" in uncommented
              and "cron:" in uncommented)
        check("vuln-watch can be run by hand",
              "workflow_dispatch:" in uncommented)
        check("vuln-watch may write issues",
              re.search(r"^\s*issues:\s*write", uncommented, re.MULTILINE)
              is not None)
        check("vuln-watch may not write code",
              re.search(r"^\s*contents:\s*write", uncommented, re.MULTILINE)
              is None)
        check("vuln-watch is bounded", "timeout-minutes:" in uncommented)
        # The dispatch trust boundary: without this, a dispatch from any
        # branch runs that branch's code with `issues: write`.
        check("vuln-watch only runs on the default branch",
              re.search(r"^\s*if:\s*github\.ref == 'refs/heads/main'",
                        uncommented, re.MULTILINE) is not None)
        # Pin parity: a bump to one of these that misses the other leaves the
        # scheduled scan running an older tool against an older database, and
        # nothing else would notice.
        pins = set(re.findall(r"golang\.org/x/vuln/cmd/govulncheck@(v[\d.]+)", wf))
        pkg = json.loads(PKG.read_text())["scripts"]
        pkg_pins = set(re.findall(r"golang\.org/x/vuln/cmd/govulncheck@(v[\d.]+)",
                                  pkg.get("check:govulncheck-api", "")
                                  + " " + pkg.get("check:govulncheck-engine", "")))
        check("the scheduled scan is pinned", len(pins) == 1, repr(pins))
        check("its pin matches package.json's", pins == pkg_pins,
              f"workflow {pins} vs package.json {pkg_pins}")
        # Both modules, or half the question goes unasked.
        check("it scans backend/ and engine/",
              "backend" in uncommented and "engine" in uncommented)
        check("it runs this script's report mode", "--report" in uncommented)

        # `setup-go` is given ONE `go-version-file`, backend's — mirroring
        # `ci.yml`. The scanned stdlib is therefore backend's directive for
        # BOTH modules, so if engine's directive ever drifts above it, engine
        # is scanned against a toolchain it does not build with and the result
        # is about the wrong standard library. Review raised it; nothing
        # enforced it, and the whole ticket is about a check that answers a
        # question nobody re-asked.
        if "go-version-file: backend/go.mod" in uncommented:
            def go_directive(path: Path) -> str | None:
                if not path.exists():
                    return None
                found = re.search(r"^go (\d+\.\d+(?:\.\d+)?)\s*$",
                                  path.read_text(), re.MULTILINE)
                return found.group(1) if found else None

            api = go_directive(ROOT / "backend/go.mod")
            eng = go_directive(ROOT / "engine/go.mod")
            check("both go.mod directives were readable",
                  api is not None and eng is not None, f"backend {api}, engine {eng}")
            check("backend/ and engine/ declare the same Go toolchain, so one "
                  "`go-version-file` is honest for both", api == eng,
                  f"backend {api} vs engine {eng}")

    if failures:
        print("vuln-watch self-test FAILED:")
        for failure in failures:
            print(f"  - {failure}")
        return 1
    print("vuln-watch self-test: all checks passed")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--self-test", action="store_true",
                      help="offline: parser, decision table, workflow invariants")
    mode.add_argument("--report", action="store_true",
                      help="read scan transcripts and update the tracking issue")
    mode.add_argument("--freshness", action="store_true",
                      help="fail if the scheduled scan has stopped firing")
    parser.add_argument("--result", action="append", default=[],
                        metavar="NAME=PATH:EXIT",
                        help="one scan's transcript and exit code")
    parser.add_argument("--dry-run", action="store_true",
                        help="with --report: decide and print, write nothing")
    args = parser.parse_args()

    if args.self_test:
        return self_test()
    if args.report:
        return run_report(args)
    return run_freshness(args)


if __name__ == "__main__":
    sys.exit(main())
