#!/usr/bin/env python3
"""Fail if the runtime image's Alpine branch is end-of-life, or nearly.

Reads the OS **Trivy reports for the image that was actually built**, and
compares its branch against a vendored snapshot of Alpine's own EOL dates.

## The failure this prevents

`backend/Dockerfile`'s runtime stage sat on `alpine:3.20` for eight months
after that branch went end-of-life (2026-04-01), and **nothing noticed** --
not CI, not the Trivy step, not a human. H49 (#1286) moved it to `alpine:3.24`
and established why it stayed invisible:

**An EOL Alpine branch goes QUIET, not loud.** Alpine's secdb records FIXES
only, so a vulnerability never fixed on a branch is absent from the feed
entirely. The scan keeps printing zero while the packages age underneath it.
Measured in H49: upgraded `alpine:3.20` still carried busybox 1.36.1-r31 while
upgraded 3.24 got 1.37.0-r35 -- 3.20's secdb had simply stopped listing
busybox fixes. The zero was partly "nothing is published for this branch any
more". That is this repo's own *absence reads as answer* failure, relocated
into the supply chain.

So the guard cannot be a vulnerability count. It has to ask which branch the
image is on, and whether that branch is still supported today.

## Why not Trivy's own `--exit-on-eol` (H51, #1288)

It is wired to a table that does not know about our base, and an unknown
version is read as SUPPORTED. Measured live 2026-12-22 against
`aquasec/trivy:0.70.0`, the exact version `aquasecurity/trivy-action@v0.36.0`
pins (its `version` input defaults to `v0.70.0`):

    alpine:3.20  ->  ERROR Detected EOL OS                          exit 1
    alpine:3.21  ->  (EOL)                                          exit 1
    alpine:3.23  ->  (supported)                                    exit 0
    alpine:3.24  ->  WARN This OS version is not on the EOL list     exit 0

Trivy v0.70.0's `eolDates` map in `pkg/detector/ospkg/alpine/alpine.go` ends at
`"3.23"` (plus `edge`); 3.24 is absent, and `pkg/detector/ospkg/version`'s
`Supported()` returns `true` for any version missing from the map, commented
`// can be the latest version`. So against the tag this repo ships, that flag
is INERT: it exits 0 for a reason unrelated to the base being supported.

**This check therefore uses Trivy's FACTS and its own DATES.** Trivy is very
good at saying which OS an image is; it is its hardcoded EOL table that is
behind. Alpine's `releases.json` knows about 3.24 and 3.25.

## Why it reads the SCAN and not the Dockerfile

The first four versions of this check parsed `backend/Dockerfile` to find
`FROM alpine:<tag>`. **Four review rounds found NINE ways that parser diverged
from Docker's own lexer**: comment-backslash swallowing, comments and blank
lines inside continuations, aliases resolving forwards, trailing-backslash
parity, `str.splitlines()` breaking on separators Docker ignores,
universal-newline translation, Unicode whitespace after a continuation, a
U+FEFF BOM desynchronising the validator from the parser, and `syntax=`
directives.

That last one is not a bug, it is a proof. **A `syntax=` directive tells
BuildKit to use a different frontend, with parsing rules this script cannot
know, now or ever.** No amount of parser work handles it. Nine divergences in
four rounds was never nine bugs -- it was one design choice, *reimplementing
another program's lexer*, generating them at a steady rate, with no round at
which you could know you had found the last one.

Reading the scan deletes the entire class rather than handling it: the input is
a JSON field instead of a language this script has to lex in competition with
the builder. There is no round five.

**And it asks the finished artefact what it is, instead of deriving it.** Note
this is narrower than it first looks: the branch is what decides EOL, and
`3.24.4` reduces to `3.24`, so for a pinned minor tag a parser would reach the
same verdict. What the scan additionally gets right is a tag carrying no branch
at all (`alpine`, `alpine:latest`), a base substituted through an `ARG`, a base
swapped to another distro, and any stage arrangement whatsoever -- plus it needs
no parser, which is the whole of the paragraph above.

## What it refuses

Loudly, because an unknown state that reads as a pass is this ticket's own bug
turned on its own fix:

  * `Metadata.OS` absent, or carrying no usable version -- "I could not
    determine the base" is red, never a silent success;
  * a family that is not `alpine` -- the base was swapped and this check no
    longer knows how to age it;
  * an artefact that is not a container image -- a filesystem scan answers a
    different question, and answering it confidently would be the wrong answer;
  * a branch that is NOT IN the vendored table -- exactly the Trivy behaviour
    above, refused rather than repeated. Unknown is loud here.

Plus, of course: past EOL, or within `WINDOW_DAYS` of it.

**Scope, stated so it is not mistaken for coverage**: this judges the FINAL
image, which is the one that ships and the one Trivy scanned. It says nothing
about build stages (`golang:...-alpine`), because nothing from them reaches
production unless it is copied into the runtime stage.

`WINDOW_DAYS` is 60, and it FAILS rather than warns. Quiet is the exact failure
mode this check exists to end, and a warning in a CI log is quiet. Sixty days is a real deadline against a fix that is one line of
Dockerfile, so there is no window in which suppressing it is cheaper than doing
it -- which is what keeps a gate from being ripped out (CLAUDE.md, *And verify
that it can PASS*).

The EOL table is vendored (`scripts/alpine-eol.json`) so `--self-test` needs no
network. Staleness is safe in ONE direction only: a branch the table has never
heard of fails loudly, but if Alpine moves an EXISTING branch's EOL date
EARLIER, the vendored date keeps it green until someone runs `--refresh`.
(Checked 2026-12-22: the snapshot matches the live `releases.json` exactly.)

Stdlib-only.

Usage:
    python3 scripts/check-base-image-eol.py --self-test            # logic, offline
    python3 scripts/check-base-image-eol.py --from-scan out.json   # the real gate
    python3 scripts/check-base-image-eol.py --refresh              # re-fetch the table
"""

import argparse
import datetime as dt
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLE_PATH = ROOT / "scripts" / "alpine-eol.json"
RELEASES_URL = "https://alpinelinux.org/releases.json"

# Fail this far ahead of the EOL date. See the module docstring.
WINDOW_DAYS = 60

# `re.ASCII` deliberately: a bare `\d` also matches Unicode digits, and an
# Arabic-Indic version string would otherwise parse as a branch.
VERSION_RE = re.compile(r"^(\d+)\.(\d+)(?:\.\d+)?$", re.ASCII)


def base_from_scan(report: dict) -> tuple[str, str, str]:
    """Pull (family, branch, error) out of a Trivy JSON report.

    `error` is non-empty when the report does not say what the image is on, and
    the caller must then FAIL. Measured shape, `aquasec/trivy:0.70.0`,
    `trivy image --format json alpine:3.24`:

        "ArtifactType": "container_image",
        "Metadata": {"OS": {"Family": "alpine", "Name": "3.24.4"}, ...}

    Note `Name` carries the PATCH level of what shipped (`3.24.4`), not the tag
    that was requested (`3.24`). That is the point of reading the scan.
    """
    artifact = str(report.get("ArtifactType") or "")
    if artifact != "container_image":
        return "", "", (
            f"the report is for a {artifact or 'missing'} artefact, not a container image "
            f"-- a filesystem scan answers a different question and this check must not "
            f"answer it confidently"
        )
    metadata = report.get("Metadata")
    os_block = metadata.get("OS") if isinstance(metadata, dict) else None
    if not isinstance(os_block, dict):
        os_block = {}
    family = str(os_block.get("Family") or "").lower()
    name = str(os_block.get("Name") or "")
    if not family or not name:
        return family, "", (
            "the report carries no `Metadata.OS` family/version, so the base could not be "
            "determined. That is refused rather than passed: an unknown base reading as "
            "supported is the exact failure this check exists to prevent"
        )
    if family != "alpine":
        return family, "", (
            f"the image's OS is `{family} {name}`, not Alpine, so this check no longer "
            f"knows how to age it. Teach it that distro's EOL source, or record why the "
            f"base no longer needs one"
        )
    m = VERSION_RE.match(name)
    if not m:
        return family, "", (
            f"the reported Alpine version `{name}` is not a branch version "
            f"(expected `<major>.<minor>[.<patch>]`)"
        )
    return family, f"{m.group(1)}.{m.group(2)}", ""


def judge(branch: str, table: dict[str, str], today: dt.date,
          window_days: int = WINDOW_DAYS) -> tuple[str, str]:
    """Judge one Alpine branch. Returns (problem, note); exactly one is set."""
    eol_raw = table.get(branch)
    if eol_raw is None:
        return (
            f"the image is on Alpine {branch}, which is NOT IN scripts/alpine-eol.json, so "
            f"its support status is unknown. Unknown is refused here rather than read as "
            f"supported -- that is exactly the Trivy behaviour this check replaces. Run "
            f"`python3 scripts/check-base-image-eol.py --refresh`.", "")
    try:
        eol = dt.date.fromisoformat(eol_raw)
    except ValueError:
        return f"scripts/alpine-eol.json has a non-ISO eol_date {eol_raw!r} for {branch}.", ""
    days = (eol - today).days
    if days < 0:
        return (
            f"the image is on Alpine {branch}, which reached END OF LIFE on "
            f"{eol.isoformat()} ({-days} days ago). Its secdb stops publishing fixes, so "
            f"the vulnerability scan goes quiet rather than red -- bump the base.", "")
    if days <= window_days:
        return (
            f"the image is on Alpine {branch}, which reaches end of life on "
            f"{eol.isoformat()}, in {days} days (inside the {window_days}-day window). "
            f"Bump the base now, while the scan still tells the truth.", "")
    return "", f"image base: Alpine {branch}, supported until {eol.isoformat()} ({days} days)."


def evaluate(report: dict, table: dict[str, str], today: dt.date,
             window_days: int = WINDOW_DAYS) -> tuple[list[str], list[str]]:
    """Return (problems, notes). Empty `problems` means the gate passes."""
    _family, branch, error = base_from_scan(report)
    if error:
        return [error], []
    problem, note = judge(branch, table, today, window_days)
    return ([problem], []) if problem else ([], [note])


def load_table(path: Path = TABLE_PATH) -> dict[str, str]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SystemExit(f"{path} is missing -- run `--refresh` to rebuild it.") from None
    except json.JSONDecodeError as exc:
        raise SystemExit(f"{path} is not valid JSON ({exc}) -- run `--refresh`.") from None
    branches = data.get("branches")
    if not isinstance(branches, dict) or not branches:
        raise SystemExit(f"{path} has no `branches` object -- run `--refresh`.")
    return branches


def load_report(path: Path) -> dict:
    try:
        report = json.loads(path.read_bytes().decode("utf-8"))
    except FileNotFoundError:
        raise SystemExit(
            f"{path} does not exist. It is Trivy's JSON report for the built image; produce "
            f"it with `trivy image --format json --output {path} <image>`."
        ) from None
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise SystemExit(f"{path} is not valid Trivy JSON ({exc}).") from None
    if not isinstance(report, dict):
        raise SystemExit(f"{path} is not a Trivy report object.")
    return report


def _branches_from(payload: dict, origin: str) -> dict[str, str]:
    branches: dict[str, str] = {}
    for entry in payload["release_branches"]:
        rel = str(entry.get("rel_branch") or "")
        eol = entry.get("eol_date")
        if not rel.startswith("v") or not eol:
            continue
        branches[rel[1:]] = str(eol)
    if not branches:
        raise SystemExit(
            f"{origin} returned no branch with both rel_branch and eol_date -- the shape "
            f"changed. Re-read it before trusting this table."
        )
    return branches


def fetch_branches(url: str = RELEASES_URL, from_file: Path | None = None) -> dict[str, str]:
    """Alpine's own release metadata, reduced to {branch: eol_date}.

    Verified live 2026-12-22: HTTP 200, 43,381 bytes, `release_branches` a list
    of objects carrying `rel_branch` (`"v3.24"`) and `eol_date`
    (`"2028-06-01"`). `edge` carries no `eol_date` and is skipped.
    """
    if from_file is not None:
        return _branches_from(json.loads(from_file.read_text(encoding="utf-8")), str(from_file))
    try:
        with urllib.request.urlopen(url, timeout=30) as resp:  # noqa: S310 - fixed https URL
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        # Legible rather than a traceback: on a python.org framework build no CA
        # bundle is installed until `Install Certificates.command` is run, so
        # every https fetch fails CERTIFICATE_VERIFY_FAILED (measured here
        # 2026-12-22). `--refresh` is maintenance, never a gate, so the escape
        # hatch is to fetch with another client -- which also makes an
        # air-gapped refresh possible at all.
        raise SystemExit(
            f"could not fetch {url}: {exc}\n"
            f"  - on a python.org framework build, run Install Certificates.command, or\n"
            f"  - fetch it with another client and pass it in:\n"
            f"      curl -sS {url} -o /tmp/alpine-releases.json\n"
            f"      python3 scripts/check-base-image-eol.py --refresh --from-file /tmp/alpine-releases.json"
        ) from exc
    return _branches_from(payload, url)


def refresh(path: Path = TABLE_PATH, url: str = RELEASES_URL, from_file: Path | None = None) -> int:
    branches = fetch_branches(url, from_file)
    old = {}
    if path.exists():
        old = json.loads(path.read_text(encoding="utf-8")).get("branches", {})
    document = {
        "source": str(from_file) if from_file is not None else url,
        "fetched": dt.date.today().isoformat(),
        "note": (
            "Vendored so the self-test needs no network. Refresh with "
            "`python3 scripts/check-base-image-eol.py --refresh`. A branch missing "
            "from here FAILS the check rather than passing as unknown."
        ),
        "branches": dict(sorted(branches.items(), key=lambda kv: [int(p) for p in kv[0].split(".")])),
    }
    path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    added = sorted(set(branches) - set(old))
    removed = sorted(set(old) - set(branches))
    changed = sorted(b for b in set(branches) & set(old) if branches[b] != old[b])
    print(f"wrote {path.relative_to(ROOT)}: {len(branches)} branches")
    if added:
        print(f"  added:   {', '.join(added)}")
    if removed:
        # A truncated response would drop branches silently, and anything
        # dropped goes from judged to unknown. Unknown is red at the gate, so
        # this cannot fail open -- but it must still be said out loud.
        print(f"  REMOVED: {', '.join(removed)} -- these now fail as unknown at the gate")
    for b in changed:
        print(f"  changed: {b}: {old[b]} -> {branches[b]}")
    if not added and not removed and not changed and old:
        print("  no change")
    return 0


# --- self-test ---------------------------------------------------------------

TODAY = dt.date(2026, 12, 22)
TABLE = {"3.20": "2026-04-01", "3.23": "2027-11-01", "3.24": "2028-06-01"}


def _report(family="alpine", name="3.24.4", artifact="container_image", os_block=True):
    """A Trivy report of the measured shape. Only the fields this check reads."""
    md: dict = {}
    if os_block:
        md["OS"] = {k: v for k, v in (("Family", family), ("Name", name)) if v is not None}
    return {"ArtifactType": artifact, "Metadata": md}


def self_test() -> int:
    failures: list[str] = []

    def case(name, report, expect_fail, expect_in=""):
        problems, _ = evaluate(report, TABLE, TODAY)
        if bool(problems) != expect_fail:
            failures.append(
                f"FAIL {name}: expected {'a problem' if expect_fail else 'no problem'}, "
                f"got {problems or 'none'}")
            return
        joined = " | ".join(problems)
        if expect_in and expect_in not in joined:
            failures.append(f"FAIL {name}: expected {expect_in!r} in {joined!r}")

    # Passing direction. A gate red on everything is ripped out within a week:
    # CLAUDE.md, "And verify that it can PASS".
    case("current base passes", _report(name="3.24.4"), False)
    case("patch level is normalised to its branch", _report(name="3.24.0"), False)
    case("a bare minor version works too", _report(name="3.24"), False)

    # The real historical case.
    case("EOL branch fails", _report(name="3.20.10"), True, "END OF LIFE")

    # The Trivy bug itself, refused rather than repeated.
    case("unknown branch fails", _report(name="3.26.0"), True, "NOT IN")

    # "I could not determine the base" must be RED. This is the ticket's own
    # lesson applied to its own fix.
    case("missing Metadata.OS fails", _report(os_block=False), True, "could not be determined")
    case("empty OS block fails", _report(family=None, name=None), True, "could not be determined")
    case("missing version fails", _report(name=None), True, "could not be determined")
    case("non-Alpine family fails", _report(family="debian", name="12"), True, "not Alpine")
    case("unparseable version fails", _report(name="edge"), True, "not a branch version")
    # A filesystem scan answers a different question.
    case("filesystem artefact fails", _report(artifact="fs"), True, "not a container image")
    case("missing artefact type fails", _report(artifact=None), True, "not a container image")

    # The window, both sides, with the same `today`.
    near = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS)).isoformat()}
    far = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS + 1)).isoformat()}
    p_in, _ = evaluate(_report(name="3.99.0"), near, TODAY)
    if not p_in or "inside the" not in " ".join(p_in):
        failures.append(f"FAIL window inside: expected an approaching-EOL problem, got {p_in}")
    p_out, _ = evaluate(_report(name="3.99.0"), far, TODAY)
    if p_out:
        failures.append(f"FAIL window outside: expected no problem one day past the window, got {p_out}")

    # Past vs imminent are both red, so only the WORDING separates them --
    # CLAUDE.md: a guard whose outcome is redundant still needs a test on its
    # message.
    p_past, _ = evaluate(_report(name="3.99.0"), {"3.99": (TODAY - dt.timedelta(days=1)).isoformat()}, TODAY)
    if not p_past or "END OF LIFE" not in " ".join(p_past):
        failures.append(f"FAIL eol yesterday: expected END OF LIFE, got {p_past}")
    p_today, _ = evaluate(_report(name="3.99.0"), {"3.99": TODAY.isoformat()}, TODAY)
    if not p_today or "reaches end of life" not in " ".join(p_today):
        failures.append(f"FAIL eol today: expected the imminent wording, got {p_today}")
    if p_today and "END OF LIFE" in " ".join(p_today):
        failures.append("FAIL eol today: the last supported day must not read as already EOL")

    # main()'s EXIT WIRING, exercised as a process. Review mutated the failing
    # `return 1` to `return 0` and every case above still passed -- the
    # self-test only ever called `evaluate()`, so the thing CI actually reads
    # was unmeasured. That is a gate that could not fail, inside the gate about
    # gates that cannot fail.
    if os.environ.get("_EOL_SELFTEST_CHILD") != "1":
        env = {**os.environ, "_EOL_SELFTEST_CHILD": "1"}

        def exit_code(args: list[str], body: str | None = None) -> int:
            with tempfile.TemporaryDirectory() as d:
                # A COPY of this script beside a table of its own. The process
                # judges against today's real date, so the vendored table would
                # age the "supported" case into a failure (3.24: April 2028)
                # with no commit anywhere near it, and keep failing after the
                # base had been bumped. These two dates do not age.
                me = Path(d) / "scripts" / Path(__file__).name
                me.parent.mkdir()
                me.write_bytes(Path(__file__).read_bytes())
                (me.parent / TABLE_PATH.name).write_text(
                    json.dumps({"branches": {"3.20": "2000-01-01", "3.24": "9999-01-01"}}),
                    encoding="utf-8")
                target = Path(d) / "report.json"
                if body is not None:
                    target.write_text(body, encoding="utf-8")
                argv = [a.replace("@REPORT@", str(target)) for a in args]
                return subprocess.run([sys.executable, str(me), *argv], env=env,
                                      capture_output=True, text=True, timeout=120).returncode

        live = json.dumps(_report(name="3.24.4"))
        dead = json.dumps(_report(name="3.20.10"))
        for label, args, body, want in (
            ("supported base exits 0", ["--from-scan", "@REPORT@"], live, 0),
            ("EOL base exits 1", ["--from-scan", "@REPORT@"], dead, 1),
            ("missing report exits 1", ["--from-scan", "@REPORT@"], None, 1),
            ("non-object report exits 1", ["--from-scan", "@REPORT@"], "[]", 1),
            ("invalid JSON exits 1", ["--from-scan", "@REPORT@"], "nope", 1),
            ("no mode exits 2", [], None, 2),
            ("--from-file without --refresh exits 2", ["--from-file", "@REPORT@"], "{}", 2),
            # Rejected by argparse BEFORE self_test() runs, so this cannot recurse.
            ("--self-test with --from-scan exits 2", ["--self-test", "--from-scan", "@REPORT@"], live, 2),
        ):
            got = exit_code(args, body)
            if got != want:
                failures.append(f"FAIL {label}: expected exit {want}, got {got}")

        # The EOL date of the branch this table says is current must be in the
        # future -- a table where EVERY branch is already dead is a table nobody
        # has refreshed, and it would fail every base rather than none.
        tbl = load_table()
        if not any(dt.date.fromisoformat(v) > dt.date.today() for v in tbl.values()):
            failures.append("FAIL table: no branch has a future EOL date -- run --refresh")

    # The vendored table must parse, be non-empty and hold real dates. It
    # deliberately does NOT assert that today's branch is present: knowing
    # which branch that is would mean reading the Dockerfile, which is the
    # design this check exists without. A branch missing from the table fails
    # at the gate, loudly, which is where that belongs. (Review found this
    # comment claiming an assertion the code never made -- the same shape of
    # defect as the bug the ticket is about, so it is recorded rather than
    # quietly corrected.)
    try:
        table = load_table()
    except SystemExit as exc:
        failures.append(f"FAIL table: {exc}")
        table = {}
    for branch, eol in table.items():
        if not VERSION_RE.match(branch):
            failures.append(f"FAIL table: {branch!r} is not a branch")
        try:
            dt.date.fromisoformat(eol)
        except ValueError:
            failures.append(f"FAIL table: {branch} has a non-ISO eol_date {eol!r}")

    for f in failures:
        print(f, file=sys.stderr)
    if failures:
        print(f"\nself-test: {len(failures)} failure(s)", file=sys.stderr)
        return 1
    print("self-test: all cases pass (both directions)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    # Mutually exclusive, because they are three different jobs and a silently
    # ignored one reads exactly like a passing run: `--self-test --from-scan
    # /nonexistent` used to exit 0 without looking at the scan. Review found it;
    # it is the same shape as the `--from-file` guard below.
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--self-test", action="store_true", help="run the built-in cases and exit")
    mode.add_argument("--from-scan", type=Path, default=None, metavar="PATH",
                      help="Trivy JSON report for the built image (the real gate)")
    mode.add_argument("--refresh", action="store_true", help="re-fetch the EOL table from alpinelinux.org")
    ap.add_argument("--from-file", type=Path, default=None,
                    help="with --refresh: read releases.json from this path instead of fetching")
    args = ap.parse_args()

    # A silently-ignored flag is the apparatus-cannot-fail shape this whole
    # check is about: `--from-file` alone once read exactly like a passing run.
    if args.from_file is not None and not args.refresh:
        ap.error("--from-file only applies with --refresh")

    if args.self_test:
        return self_test()
    if args.refresh:
        return refresh(from_file=args.from_file)
    if args.from_scan is None:
        ap.error("one of --self-test, --from-scan or --refresh is required")

    table = load_table()
    problems, notes = evaluate(load_report(args.from_scan), table, dt.date.today())
    for n in notes:
        print(n)
    if problems:
        print("\nBase image EOL check FAILED:\n", file=sys.stderr)
        for p in problems:
            print(f"  - {p}\n", file=sys.stderr)
        return 1
    if not notes:
        print("this check reported nothing at all, so its exit 0 would mean nothing.",
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
