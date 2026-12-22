#!/usr/bin/env python3
"""Fail if `backend/Dockerfile`'s Alpine base is end-of-life, or nearly.

## The failure this prevents

`backend/Dockerfile`'s runtime stage sat on `alpine:3.20` for eight months
after that branch went end-of-life (2026-04-01), and **nothing noticed** --
not CI, not the Trivy step, not a human. H49 (#1286) moved it to `alpine:3.24`
and established why it stayed invisible, which is the whole reason this check
exists:

**An EOL Alpine branch goes QUIET, not loud.** Alpine's secdb records FIXES
only, so a vulnerability never fixed on a branch is absent from the feed
entirely. The scan keeps printing zero while the packages age underneath it.
Measured in H49: upgraded `alpine:3.20` still carried busybox 1.36.1-r31 while
upgraded 3.24 got 1.37.0-r35 -- 3.20's secdb had simply stopped listing
busybox fixes. The zero was partly "nothing is published for this branch any
more". That is this repo's own *absence reads as answer* failure, relocated
into the supply chain.

So the guard cannot be a vulnerability count. It has to be a question about
the TAG: is this branch still supported, today?

## Why not Trivy's `--exit-on-eol`, which is the obvious answer (H51, #1288)

It is wired to a table that does not know about our base, and an unknown
version is read as SUPPORTED. Measured live 2026-12-22 against
`aquasec/trivy:0.70.0`, the exact version `aquasecurity/trivy-action@v0.36.0`
pins (its `version` input defaults to `v0.70.0`):

    alpine:3.20  ->  ERROR Detected EOL OS                          exit 1
    alpine:3.21  ->  (EOL)                                          exit 1
    alpine:3.23  ->  (supported)                                    exit 0
    alpine:3.24  ->  WARN This OS version is not on the EOL list     exit 0

The last line is the finding. Trivy v0.70.0's `eolDates` map in
`pkg/detector/ospkg/alpine/alpine.go` ends at `"3.23"`; 3.24 is absent, and
`pkg/detector/ospkg/version/version.go`'s `Supported()` returns `true` for any
version missing from the map, with that warning. So against the tag this repo
actually ships, `--exit-on-eol` is INERT -- it exits 0 for a reason unrelated
to the base being supported, and would have exited 0 identically for a branch
that went EOL last week but postdates the pinned Trivy build.

Wiring it up anyway and reading its green as "the base is supported" would be
precisely the apparatus failure CLAUDE.md's *Verify that a check can fail*
section is about, and worse than no check, because it would look like coverage.
(Second, smaller reason: `trivy-action@v0.36.0` declares no `exit-on-eol`
input at all. Its `action.yaml` maps a fixed allowlist of inputs to `TRIVY_*`
env vars and `entrypoint.sh` runs a bare `trivy image <ref>` with no extra
flags, so the only route in is a `TRIVY_EXIT_ON_EOL` environment variable that
has to survive propagation into a composite action's steps -- which cannot be
verified from a laptop, only guessed at.)

## What this asserts instead

Alpine's own `releases.json` is the source H49 used for every EOL date in that
Dockerfile's comment, and it DOES know about 3.24 (`"rel_branch": "v3.24"`,
`"eol_date": "2028-06-01"`, verified live 2026-12-22). This check compares the
Dockerfile's tag against a VENDORED snapshot of it (`scripts/alpine-eol.json`,
refreshed with `--refresh`) and fails when:

  * the branch is past its EOL date;
  * the branch is within `WINDOW_DAYS` of it;
  * the branch is NOT IN THE TABLE -- the Trivy bug above, refused rather than
    repeated. Unknown is loud here, never "can be the latest version";
  * the tag is missing or not a branch (`alpine`, `alpine:latest`) -- those
    float across branches, so no EOL question can be asked of them;
  * `backend/Dockerfile` contains NO Alpine `FROM` line at all. A base swapped
    to Debian would otherwise make this check pass vacuously forever, which is
    the inert-guard trap one level up from the one it was written to avoid.

Vendored rather than fetched at check time on purpose: this runs inside
`pnpm run verify`, which must work on a plane, and a network call that fails
open is another quiet green. The table is refreshed by hand, and a branch the
table has never heard of fails -- so staleness surfaces as a red check naming
`--refresh`, not as silence.

`WINDOW_DAYS` is 60, and it FAILS rather than warns. A warning inside a
50-link `verify` chain is not read; quiet is the exact failure mode this
check exists to end. Sixty days is a real deadline against a fix that is one
line of Dockerfile, so there is no window in which suppressing it is cheaper
than doing it -- which is what keeps a gate from being ripped out (CLAUDE.md,
*And verify that it can PASS*).

Scope is the images literally named `alpine`. The build stage's
`golang:1.26.12-alpine` is deliberately out: its Alpine branch is not derivable
from the tag, and nothing from that stage ships -- the runtime stage copies
static `CGO_ENABLED=0` binaries out of it and nothing else.

Stdlib-only and offline, like its siblings in the `Scripts (Python)` job.

Usage:
    python3 scripts/check-base-image-eol.py              # the gate
    python3 scripts/check-base-image-eol.py --self-test  # both directions
    python3 scripts/check-base-image-eol.py --refresh    # re-fetch the table
"""

import argparse
import datetime as dt
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLE_PATH = ROOT / "scripts" / "alpine-eol.json"
RELEASES_URL = "https://alpinelinux.org/releases.json"

# Every Dockerfile whose Alpine base this repo ships, and each of which must
# therefore CONTAIN an Alpine `FROM` for this check to mean anything. Adding a
# second Dockerfile without adding it here is not caught -- but a tracked
# Dockerfile losing its Alpine base IS, which is the direction that goes quiet.
DOCKERFILES = ("backend/Dockerfile",)

# Fail this far ahead of the EOL date. See the module docstring for why this
# fails rather than warns, and why 60.
WINDOW_DAYS = 60

# `FROM [--platform=...] <image>[:tag][@digest] [AS name]`. `FROM` is
# case-insensitive in a Dockerfile, so a lowercase `from alpine:3.20` is the
# same instruction and must be read the same way.
FROM_RE = re.compile(r"^\s*FROM\s+(?:--\S+\s+)*(\S+)", re.IGNORECASE)

# A branch tag: `3.24`, or `3.24.1` which belongs to branch 3.24.
TAG_RE = re.compile(r"^(\d+)\.(\d+)(?:\.\d+)?$")


def _normalise_image(ref: str) -> tuple[str, str]:
    """Split a FROM reference into (image, tag). Digest is discarded."""
    ref = ref.split("@", 1)[0]
    if ":" in ref:
        image, tag = ref.rsplit(":", 1)
        # A port in a registry host is not a tag: `localhost:5000/alpine`.
        if "/" in tag:
            image, tag = ref, ""
    else:
        image, tag = ref, ""
    for prefix in ("docker.io/library/", "docker.io/", "library/", "index.docker.io/library/"):
        if image.startswith(prefix):
            image = image[len(prefix):]
    return image, tag


def parse_alpine_froms(text: str) -> list[tuple[int, str]]:
    """Every `FROM alpine...` in a Dockerfile, as (line number, tag).

    The tag is "" for an untagged `FROM alpine`. Images that merely happen to
    be Alpine-based (`golang:1.26-alpine`) are not matched -- see the docstring.
    """
    found = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        m = FROM_RE.match(line)
        if not m:
            continue
        image, tag = _normalise_image(m.group(1))
        if image == "alpine":
            found.append((lineno, tag))
    return found


def evaluate(
    froms: list[tuple[int, str]],
    table: dict[str, str],
    today: dt.date,
    window_days: int = WINDOW_DAYS,
    label: str = "backend/Dockerfile",
) -> tuple[list[str], list[str]]:
    """Return (problems, notes). Empty `problems` means the gate passes."""
    problems: list[str] = []
    notes: list[str] = []

    if not froms:
        problems.append(
            f"{label}: no `FROM alpine:...` line found. This check only knows how to "
            f"age Alpine branches, so it would now pass vacuously forever. Teach it the "
            f"new base's EOL source, or record here why the base no longer needs one."
        )
        return problems, notes

    for lineno, tag in froms:
        where = f"{label}:{lineno}"
        if not tag or tag == "latest":
            problems.append(
                f"{where}: `FROM alpine{':' + tag if tag else ''}` has no branch tag. A "
                f"floating base moves between branches, so no EOL question can be asked "
                f"of it -- pin `alpine:<major>.<minor>`."
            )
            continue
        m = TAG_RE.match(tag)
        if not m:
            problems.append(
                f"{where}: tag `{tag}` is not an Alpine branch (expected `<major>.<minor>`)."
            )
            continue
        branch = f"{m.group(1)}.{m.group(2)}"
        eol_raw = table.get(branch)
        if eol_raw is None:
            problems.append(
                f"{where}: Alpine {branch} is NOT IN scripts/alpine-eol.json, so its "
                f"support status is unknown. Unknown is refused here rather than read as "
                f"supported -- that is exactly the Trivy behaviour this check replaces. "
                f"Run `python3 scripts/check-base-image-eol.py --refresh`."
            )
            continue
        eol = dt.date.fromisoformat(eol_raw)
        days = (eol - today).days
        if days < 0:
            problems.append(
                f"{where}: Alpine {branch} reached END OF LIFE on {eol.isoformat()} "
                f"({-days} days ago). Its secdb stops publishing fixes, so the Trivy step "
                f"goes quiet rather than red -- bump the base."
            )
        elif days <= window_days:
            problems.append(
                f"{where}: Alpine {branch} reaches end of life on {eol.isoformat()}, in "
                f"{days} days (inside the {window_days}-day window). Bump the base now, "
                f"while the scan still tells the truth."
            )
        else:
            notes.append(
                f"{where}: Alpine {branch} supported until {eol.isoformat()} ({days} days)."
            )
    return problems, notes


def load_table(path: Path = TABLE_PATH) -> dict[str, str]:
    data = json.loads(path.read_text(encoding="utf-8"))
    return data["branches"]


def fetch_branches(url: str = RELEASES_URL, from_file: Path | None = None) -> dict[str, str]:
    """Alpine's own release metadata, reduced to {branch: eol_date}.

    Verified live 2026-12-22: HTTP 200, 43,381 bytes, `release_branches` a list
    of objects carrying `rel_branch` (`"v3.24"`) and `eol_date`
    (`"2028-06-01"`). `edge` carries no `eol_date` and is skipped -- it has no
    EOL by definition, and pinning to it is refused by the tag rules above
    anyway.
    """
    if from_file is not None:
        payload = json.loads(from_file.read_text(encoding="utf-8"))
        return _branches_from(payload, str(from_file))
    try:
        with urllib.request.urlopen(url, timeout=30) as resp:  # noqa: S310 - fixed https URL
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.URLError as exc:
        # Legible rather than a traceback, because the commonest cause on this
        # repo's own dev host is not a network fault at all: a python.org
        # framework build ships no CA bundle until `Install Certificates.command`
        # is run, so every https fetch fails CERTIFICATE_VERIFY_FAILED. Measured
        # here 2026-12-22. `--refresh` is a maintenance command, never a gate, so
        # the escape hatch is to fetch the file with any other client and pass it
        # in -- which also means an air-gapped refresh is possible at all.
        raise SystemExit(
            f"could not fetch {url}: {exc}\n"
            f"  - on a python.org framework build, run Install Certificates.command, or\n"
            f"  - fetch it with another client and pass it in:\n"
            f"      curl -sS {url} -o /tmp/alpine-releases.json\n"
            f"      python3 scripts/check-base-image-eol.py --refresh --from-file /tmp/alpine-releases.json"
        ) from exc
    return _branches_from(payload, url)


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


def refresh(path: Path = TABLE_PATH, url: str = RELEASES_URL, from_file: Path | None = None) -> int:
    branches = fetch_branches(url, from_file)
    old = {}
    if path.exists():
        old = json.loads(path.read_text(encoding="utf-8")).get("branches", {})
    document = {
        "source": url,
        "fetched": dt.date.today().isoformat(),
        "note": (
            "Vendored so `pnpm run verify` needs no network. Refresh with "
            "`python3 scripts/check-base-image-eol.py --refresh`. A branch missing "
            "from here FAILS the check rather than passing as unknown."
        ),
        "branches": dict(sorted(branches.items(), key=lambda kv: [int(p) for p in kv[0].split(".")])),
    }
    path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    added = sorted(set(branches) - set(old))
    changed = sorted(b for b in set(branches) & set(old) if branches[b] != old[b])
    print(f"wrote {path.relative_to(ROOT)}: {len(branches)} branches")
    if added:
        print(f"  added:   {', '.join(added)}")
    for b in changed:
        print(f"  changed: {b}: {old[b]} -> {branches[b]}")
    if not added and not changed and old:
        print("  no change")
    return 0


# --- self-test ---------------------------------------------------------------

TODAY = dt.date(2026, 12, 22)
TABLE = {"3.20": "2026-04-01", "3.23": "2027-11-01", "3.24": "2028-06-01"}


def _case(name, dockerfile, expect_fail, expect_in=""):
    froms = parse_alpine_froms(dockerfile)
    problems, _ = evaluate(froms, TABLE, TODAY)
    failed = bool(problems)
    joined = " | ".join(problems)
    if failed != expect_fail:
        return f"FAIL {name}: expected {'a problem' if expect_fail else 'no problem'}, got {joined or 'none'}"
    if expect_in and expect_in not in joined:
        return f"FAIL {name}: expected {expect_in!r} in {joined!r}"
    return None


def self_test() -> int:
    # A table whose only supported entry is near its EOL, to test the window's
    # far side without inventing a second `today`.
    near = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS)).isoformat()}
    just_outside = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS + 1)).isoformat()}

    failures = [
        # Passes: the current base, far from EOL. The direction a gate that
        # is red on everything would fail -- CLAUDE.md, "verify it can PASS".
        _case("current base passes", "FROM golang:1.26.12-alpine AS build\nFROM alpine:3.24\n", False),
        # Fails: the real historical case this ticket exists for.
        _case("EOL base fails", "FROM alpine:3.20\n", True, "END OF LIFE"),
        # Fails: the Trivy bug, refused rather than repeated.
        _case("unknown branch fails", "FROM alpine:3.25\n", True, "NOT IN"),
        # Fails: a floating base cannot be asked the question.
        _case("untagged fails", "FROM alpine\n", True, "no branch tag"),
        _case("latest fails", "FROM alpine:latest\n", True, "no branch tag"),
        # Fails: a base swapped away from Alpine must not pass vacuously.
        _case("no alpine FROM fails", "FROM debian:bookworm-slim\n", True, "no `FROM alpine"),
        # Fails: `golang:*-alpine` alone is not coverage -- its branch is not
        # derivable from the tag, so it must not satisfy the check either.
        _case("golang-alpine alone is not coverage", "FROM golang:1.26.12-alpine AS build\n", True, "no `FROM alpine"),
        # Passes: a patch tag belongs to its branch.
        _case("patch tag normalises", "FROM alpine:3.24.1\n", False),
        # Passes: a digest-pinned tag still carries the branch.
        _case("digest pin reads the tag", "FROM alpine:3.24@sha256:" + "a" * 64 + "\n", False),
        # Fails: `FROM` is case-insensitive, so a lowercase one is not an escape.
        _case("lowercase from is caught", "from alpine:3.20 as runtime\n", True, "END OF LIFE"),
        # Fails: --platform does not hide the image.
        _case("platform flag is skipped", "FROM --platform=linux/amd64 alpine:3.20\n", True, "END OF LIFE"),
        # Fails: a registry-qualified reference is the same image.
        _case("docker.io prefix normalises", "FROM docker.io/library/alpine:3.20\n", True, "END OF LIFE"),
    ]

    # The window, both sides, with the same `today`.
    p_in, _ = evaluate(parse_alpine_froms("FROM alpine:3.99\n"), near, TODAY)
    if not p_in or "inside the" not in " ".join(p_in):
        failures.append(f"FAIL window inside: expected an approaching-EOL problem, got {p_in}")
    p_out, _ = evaluate(parse_alpine_froms("FROM alpine:3.99\n"), just_outside, TODAY)
    if p_out:
        failures.append(f"FAIL window outside: expected no problem one day past the window, got {p_out}")

    # The vendored table must parse and must not be empty -- a truncated or
    # hand-edited file would otherwise make every branch "unknown", which is
    # loud, or an empty `branches` make the file look fine.
    try:
        table = load_table()
    except Exception as exc:  # noqa: BLE001 - reported, not swallowed
        failures.append(f"FAIL table: scripts/alpine-eol.json did not load: {exc}")
        table = {}
    if not table:
        failures.append("FAIL table: scripts/alpine-eol.json has no branches")
    for branch, eol in table.items():
        if not TAG_RE.match(branch):
            failures.append(f"FAIL table: {branch!r} is not a branch")
        try:
            dt.date.fromisoformat(eol)
        except ValueError:
            failures.append(f"FAIL table: {branch} has a non-ISO eol_date {eol!r}")

    failures = [f for f in failures if f]
    for f in failures:
        print(f, file=sys.stderr)
    if failures:
        print(f"\nself-test: {len(failures)} failure(s)", file=sys.stderr)
        return 1
    print("self-test: all cases pass (both directions)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--self-test", action="store_true", help="run the built-in cases and exit")
    ap.add_argument("--refresh", action="store_true", help="re-fetch the EOL table from alpinelinux.org")
    ap.add_argument("--from-file", type=Path, default=None,
                    help="with --refresh: read releases.json from this path instead of fetching")
    args = ap.parse_args()

    if args.self_test:
        return self_test()
    if args.refresh:
        return refresh(from_file=args.from_file)

    table = load_table()
    problems: list[str] = []
    notes: list[str] = []
    for rel in DOCKERFILES:
        path = ROOT / rel
        if not path.exists():
            problems.append(f"{rel}: not found -- this check names it in DOCKERFILES.")
            continue
        p, n = evaluate(parse_alpine_froms(path.read_text(encoding="utf-8")), table, dt.date.today(), label=rel)
        problems += p
        notes += n

    for n in notes:
        print(n)
    if problems:
        print("\nBase image EOL check FAILED:\n", file=sys.stderr)
        for p in problems:
            print(f"  - {p}\n", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
