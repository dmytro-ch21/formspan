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
`pkg/detector/ospkg/alpine/alpine.go` ends at `"3.23"` (plus `edge`); 3.24 is
absent, and `pkg/detector/ospkg/version/version.go`'s `Supported()` returns
`true` for any version missing from the map, commented `// can be the latest
version`. So against the tag this repo actually ships, `--exit-on-eol` is
INERT -- it exits 0 for a reason unrelated to the base being supported, and
would have exited 0 identically for a branch that went EOL last week but
postdates the pinned Trivy build.

Wiring it up anyway and reading its green as "the base is supported" would be
precisely the apparatus failure CLAUDE.md's *Verify that a check can fail*
section is about, and worse than no check, because it would look like coverage.

A second, smaller reason: `trivy-action@v0.36.0` declares no `exit-on-eol`
input. Its `action.yaml` maps a fixed allowlist of inputs to `TRIVY_*` env
vars and `entrypoint.sh` runs a bare `trivy image <ref>` with no extra flags,
so reaching the flag means either a `TRIVY_EXIT_ON_EOL` environment variable
surviving propagation into a composite action's steps, or a `trivy.yaml` via
the action's `trivy-config` input. Both routes do work against trivy itself
(review measured the config-file route turning `alpine:3.20` into exit 1), so
this was never the deciding factor -- the version table was. Whichever route
is used, 3.24 is still missing from it.

## What this asserts instead

Alpine's own `releases.json` is the source H49 used for every EOL date in that
Dockerfile's comment, and it DOES know about 3.24 (`"rel_branch": "v3.24"`,
`"eol_date": "2028-06-01"`, verified live 2026-12-22). This check compares the
Dockerfile against a VENDORED snapshot of it (`scripts/alpine-eol.json`,
refreshed with `--refresh`).

**It judges the stage that SHIPS, not merely any Alpine mentioned in the
file**, and that distinction is the whole guard rather than a detail. A first
draft asked only "is there an `alpine:` line, and is its branch supported",
which review broke in one line: `FROM alpine:3.24 AS certs` followed by a
final `FROM debian:bookworm-slim` passed green while covering nothing that
ships. An Alpine certs stage copied into distroless or scratch is a common
pattern, so that was a realistic path, not a contrived one -- and it is the
same vacuous-pass failure the check exists to prevent, one level up. So the
LAST `FROM` is resolved (following `AS` aliases back to an external image) and
must resolve to a recognised `alpine:<branch>`; anything unresolvable is
refused rather than skipped.

It fails when:

  * the shipping branch is past its EOL date, or within `WINDOW_DAYS` of it;
  * the branch is NOT IN THE TABLE -- the Trivy bug above, refused rather than
    repeated. Unknown is loud here, never "can be the latest version";
  * the tag is missing or not a branch (`alpine`, `alpine:latest`) -- those
    float across branches, so no EOL question can be asked of them;
  * the final stage is not an Alpine base at all (Debian, distroless, a
    mirrored `alpine` under another registry, a `${VAR}` this cannot resolve,
    an alias cycle). Each is a case where the check would otherwise stop
    covering the thing that ships while still reporting green;
  * ANY OTHER stage's Alpine branch is EOL too. A certs or builder stage
    copies files into the final image, so an EOL helper is a real finding --
    but it never substitutes for the final-stage check above.

Vendored rather than fetched at check time on purpose: this runs inside
`pnpm run verify`, which must work on a plane, and a network call that fails
open is another quiet green. Staleness is therefore safe **in one direction
only**, and the limit is worth stating: a branch the table has never heard of
fails loudly, but if Alpine ever moves an EXISTING branch's EOL date EARLIER,
the vendored date keeps that branch green until someone runs `--refresh`.
(Checked 2026-12-22: the snapshot matches the live `releases.json` exactly.)

`WINDOW_DAYS` is 60, and it FAILS rather than warns. A warning inside a
54-link `verify` chain is not read; quiet is the exact failure mode this
check exists to end. Sixty days is a real deadline against a fix that is one
line of Dockerfile, so there is no window in which suppressing it is cheaper
than doing it -- which is what keeps a gate from being ripped out (CLAUDE.md,
*And verify that it can PASS*).

Scope is the images literally named `alpine`. The build stage's
`golang:1.26.12-alpine` is deliberately not treated as an Alpine base: its
branch is not derivable from the tag. It therefore does not satisfy the
final-stage requirement either -- a Dockerfile whose last stage is
`golang:*-alpine` is refused, not waved through.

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
import urllib.error
import urllib.request
from pathlib import Path
from typing import NamedTuple

ROOT = Path(__file__).resolve().parent.parent
TABLE_PATH = ROOT / "scripts" / "alpine-eol.json"
RELEASES_URL = "https://alpinelinux.org/releases.json"

# Every Dockerfile whose Alpine base this repo ships. Must be non-empty --
# the self-test asserts that, because an emptied tuple is a check that runs
# and reports nothing, which is the shape everything here exists to refuse.
DOCKERFILES = ("backend/Dockerfile",)

# Fail this far ahead of the EOL date. See the module docstring for why this
# fails rather than warns, and why 60.
WINDOW_DAYS = 60

# `FROM [--platform=...] <image>[:tag][@digest] [AS name]`. `FROM` is
# case-insensitive in a Dockerfile, so a lowercase `from alpine:3.20` is the
# same instruction and must be read the same way.
FROM_RE = re.compile(
    r"^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?\s*$", re.IGNORECASE
)
FROM_HEAD_RE = re.compile(r"^\s*FROM(\s|$)", re.IGNORECASE)

# A branch tag: `3.24`, or `3.24.1` which belongs to branch 3.24.
TAG_RE = re.compile(r"^(\d+)\.(\d+)(?:\.\d+)?$")


class Stage(NamedTuple):
    lineno: int
    ref: str  # the image reference exactly as written
    alias: str  # the `AS <name>`, lowercased; "" when there is none


def _normalise_image(ref: str) -> tuple[str, str]:
    """Split a FROM reference into (image, tag). Any digest is discarded."""
    ref = ref.split("@", 1)[0]
    if ":" in ref:
        image, tag = ref.rsplit(":", 1)
        # A port in a registry host is not a tag: `localhost:5000/alpine`.
        if "/" in tag:
            image, tag = ref, ""
    else:
        image, tag = ref, ""
    for prefix in ("index.docker.io/library/", "docker.io/library/", "docker.io/", "library/"):
        if image.startswith(prefix):
            image = image[len(prefix):]
    return image, tag


def _logical_lines(text: str) -> list[tuple[int, str]]:
    """Join Dockerfile line continuations, keeping the first line's number.

    A `FROM \\` split across lines is one instruction. Review found the
    original single-line reader missed it -- harmless alone (an unparseable
    `FROM` is refused) but silent next to a helper stage, which is exactly the
    combination this check must not be quiet about.
    """
    out: list[tuple[int, str]] = []
    buf = ""
    start = 0
    for lineno, raw in enumerate(text.splitlines(), start=1):
        stripped = raw.rstrip()
        if not buf:
            start = lineno
        if stripped.endswith("\\"):
            buf += stripped[:-1] + " "
            continue
        out.append((start, (buf + stripped).strip()))
        buf = ""
    if buf:
        out.append((start, buf.strip()))
    return out


def parse_stages(text: str) -> list[Stage]:
    """Every `FROM` in the file, in order, as Stage records.

    Comments are skipped. An unparseable `FROM` is kept with ref="" so the
    caller can REFUSE it rather than silently not see it.
    """
    stages: list[Stage] = []
    for lineno, line in _logical_lines(text):
        if line.startswith("#") or not FROM_HEAD_RE.match(line):
            continue
        m = FROM_RE.match(line)
        if not m:
            stages.append(Stage(lineno, "", ""))
            continue
        stages.append(Stage(lineno, m.group(1), (m.group(2) or "").lower()))
    return stages


def resolve_final_base(stages: list[Stage]) -> tuple[Stage, str, str]:
    """Resolve the LAST stage to an external image reference.

    Returns (stage, resolved_ref, error). `error` is non-empty when the chain
    cannot be resolved, and the caller must then FAIL rather than skip.
    """
    final = stages[-1]
    by_alias = {s.alias: s for s in stages if s.alias}
    seen: set[str] = set()
    cur = final
    while True:
        if not cur.ref:
            return final, "", f"the `FROM` on line {cur.lineno} could not be parsed"
        if "$" in cur.ref:
            return final, cur.ref, (
                f"its image is built from a variable (`{cur.ref}`), which this check "
                f"cannot resolve"
            )
        key = cur.ref.lower()
        nxt = by_alias.get(key)
        if nxt is None or nxt is cur:
            return final, cur.ref, ""
        if key in seen:
            return final, cur.ref, f"the stage aliases form a cycle at `{cur.ref}`"
        seen.add(key)
        cur = nxt


def _check_branch(tag: str, where: str, table: dict[str, str], today: dt.date,
                  window_days: int, what: str) -> tuple[str, str]:
    """Judge one Alpine tag. Returns (problem, note); exactly one is non-empty."""
    if not tag or tag == "latest":
        return (
            f"{where}: {what} `alpine{':' + tag if tag else ''}` has no branch tag. A "
            f"floating base moves between branches, so no EOL question can be asked "
            f"of it -- pin `alpine:<major>.<minor>`.", "")
    m = TAG_RE.match(tag)
    if not m:
        return f"{where}: {what} tag `{tag}` is not an Alpine branch (expected `<major>.<minor>`).", ""
    branch = f"{m.group(1)}.{m.group(2)}"
    eol_raw = table.get(branch)
    if eol_raw is None:
        return (
            f"{where}: {what} Alpine {branch} is NOT IN scripts/alpine-eol.json, so its "
            f"support status is unknown. Unknown is refused here rather than read as "
            f"supported -- that is exactly the Trivy behaviour this check replaces. "
            f"Run `python3 scripts/check-base-image-eol.py --refresh`.", "")
    try:
        eol = dt.date.fromisoformat(eol_raw)
    except ValueError:
        return f"{where}: scripts/alpine-eol.json has a non-ISO eol_date {eol_raw!r} for {branch}.", ""
    days = (eol - today).days
    if days < 0:
        return (
            f"{where}: {what} Alpine {branch} reached END OF LIFE on {eol.isoformat()} "
            f"({-days} days ago). Its secdb stops publishing fixes, so the Trivy scan "
            f"goes quiet rather than red -- bump the base.", "")
    if days <= window_days:
        return (
            f"{where}: {what} Alpine {branch} reaches end of life on {eol.isoformat()}, in "
            f"{days} days (inside the {window_days}-day window). Bump the base now, "
            f"while the scan still tells the truth.", "")
    return "", f"{where}: {what} Alpine {branch} supported until {eol.isoformat()} ({days} days)."


def evaluate(
    stages: list[Stage],
    table: dict[str, str],
    today: dt.date,
    window_days: int = WINDOW_DAYS,
    label: str = "backend/Dockerfile",
) -> tuple[list[str], list[str]]:
    """Return (problems, notes). Empty `problems` means the gate passes."""
    problems: list[str] = []
    notes: list[str] = []

    if not stages:
        problems.append(
            f"{label}: no `FROM` instruction found at all, so there is no base to age. "
            f"This check would now pass vacuously."
        )
        return problems, notes

    # 1. The stage that actually ships.
    final, resolved, error = resolve_final_base(stages)
    where = f"{label}:{final.lineno}"
    if error:
        problems.append(
            f"{where}: cannot tell what the final stage ships -- {error}. Refused rather "
            f"than skipped: a base this check cannot read is a base it is not covering."
        )
    else:
        image, tag = _normalise_image(resolved)
        if image != "alpine":
            problems.append(
                f"{where}: the final stage ships `{resolved}`, which is not an Alpine "
                f"base this check knows how to age, so it would now pass vacuously "
                f"forever. Teach it the new base's EOL source, or record why the base "
                f"no longer needs one."
            )
        else:
            p, n = _check_branch(tag, where, table, today, window_days, "the shipping base")
            (problems if p else notes).append(p or n)

    # 2. Every other Alpine stage. A builder or certs stage copies files into
    #    the final image, so an EOL one is a real finding -- but it is never
    #    what satisfies the check above.
    for s in stages:
        if s is final or not s.ref:
            continue
        image, tag = _normalise_image(s.ref)
        if image != "alpine":
            continue
        p, _ = _check_branch(tag, f"{label}:{s.lineno}", table, today, window_days,
                             "helper stage:")
        if p:
            problems.append(p)
    return problems, notes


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
    (`"2028-06-01"`). `edge` carries no `eol_date` and is skipped -- it has no
    EOL by definition, and pinning to it is refused by the tag rules anyway.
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
    problems, _ = evaluate(parse_stages(dockerfile), TABLE, TODAY)
    failed = bool(problems)
    joined = " | ".join(problems)
    if failed != expect_fail:
        return f"FAIL {name}: expected {'a problem' if expect_fail else 'no problem'}, got {joined or 'none'}"
    if expect_in and expect_in not in joined:
        return f"FAIL {name}: expected {expect_in!r} in {joined!r}"
    return None


def self_test() -> int:
    near = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS)).isoformat()}
    just_outside = {"3.99": (TODAY + dt.timedelta(days=WINDOW_DAYS + 1)).isoformat()}

    failures = [
        # --- passing direction. A gate red on everything gets ripped out:
        # CLAUDE.md, "And verify that it can PASS".
        _case("current shape passes", "FROM golang:1.26.12-alpine AS build\nFROM alpine:3.24\n", False),
        _case("patch tag normalises", "FROM alpine:3.24.1\n", False),
        _case("digest pin reads the tag", "FROM alpine:3.24@sha256:" + "a" * 64 + "\n", False),
        # An alias chain back to a supported Alpine is a real pass, not a skip.
        _case("final stage aliased to alpine passes",
              "FROM alpine:3.24 AS certs\nFROM certs\n", False),
        _case("two-hop alias chain passes",
              "FROM alpine:3.24 AS a\nFROM a AS b\nFROM b\n", False),

        # --- the historical case this ticket exists for.
        _case("EOL base fails", "FROM alpine:3.20\n", True, "END OF LIFE"),
        _case("lowercase from is caught", "from alpine:3.20 as runtime\n", True, "END OF LIFE"),
        _case("platform flag is skipped", "FROM --platform=linux/amd64 alpine:3.20\n", True, "END OF LIFE"),
        _case("docker.io prefix normalises", "FROM docker.io/library/alpine:3.20\n", True, "END OF LIFE"),
        _case("line continuation is joined", "FROM \\\n  alpine:3.20\n", True, "END OF LIFE"),

        # --- the Trivy bug itself, refused rather than repeated.
        _case("unknown branch fails", "FROM alpine:3.25\n", True, "NOT IN"),
        _case("untagged fails", "FROM alpine\n", True, "no branch tag"),
        _case("latest fails", "FROM alpine:latest\n", True, "no branch tag"),

        # --- the vacuous-pass family. Each of these PASSED the first draft of
        # this check, and each is why it now resolves the final stage. Review
        # (backend-reviewer, #1288) found them.
        _case("no FROM at all fails", "RUN true\n", True, "no `FROM` instruction"),
        _case("non-alpine single stage fails", "FROM debian:bookworm-slim\n", True, "not an Alpine"),
        _case("golang-alpine alone is not coverage", "FROM golang:1.26.12-alpine AS build\n", True, "not an Alpine"),
        _case("alpine helper + debian final fails",
              "FROM alpine:3.24 AS certs\nFROM debian:bullseye-slim\n", True, "not an Alpine"),
        _case("alpine helper + distroless final fails",
              "FROM alpine:3.24 AS certs\nFROM gcr.io/distroless/static\n", True, "not an Alpine"),
        _case("alpine helper + mirrored EOL alpine final fails",
              "FROM alpine:3.24 AS certs\nFROM public.ecr.aws/docker/library/alpine:3.20\n",
              True, "not an Alpine"),
        _case("alpine helper + golang-alpine final fails",
              "FROM alpine:3.24 AS certs\nFROM golang:1.20-alpine3.18\n", True, "not an Alpine"),
        _case("variable final stage is refused",
              "FROM alpine:3.24 AS certs\nARG B=alpine:3.20\nFROM ${B}\n", True, "from a variable"),
        _case("alias cycle is refused, not hung",
              "FROM b AS a\nFROM a AS b\nFROM a\n", True, "cycle"),
        # An EOL helper stage still copies files into the image.
        _case("EOL helper stage fails even with a supported final",
              "FROM alpine:3.20 AS certs\nFROM alpine:3.24\n", True, "helper stage"),
    ]

    n_cases = len(failures) + 2  # the _case vectors, plus both window sides

    # The window, both sides, with the same `today`.
    p_in, _ = evaluate(parse_stages("FROM alpine:3.99\n"), near, TODAY)
    if not p_in or "inside the" not in " ".join(p_in):
        failures.append(f"FAIL window inside: expected an approaching-EOL problem, got {p_in}")
    p_out, _ = evaluate(parse_stages("FROM alpine:3.99\n"), just_outside, TODAY)
    if p_out:
        failures.append(f"FAIL window outside: expected no problem one day past the window, got {p_out}")

    # The check must actually be pointed at something. An emptied DOCKERFILES
    # runs clean and reports nothing, which is this file's own failure mode.
    if not DOCKERFILES:
        failures.append("FAIL DOCKERFILES: empty, so the gate would cover nothing")
    elif "backend/Dockerfile" not in DOCKERFILES:
        failures.append(f"FAIL DOCKERFILES: backend/Dockerfile not listed, got {DOCKERFILES}")
    for rel in DOCKERFILES:
        if not (ROOT / rel).exists():
            failures.append(f"FAIL DOCKERFILES: {rel} does not exist")

    # The vendored table must parse, be non-empty, and hold real dates.
    try:
        table = load_table()
    except SystemExit as exc:
        failures.append(f"FAIL table: {exc}")
        table = {}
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
    print(f"self-test: all {n_cases} cases pass (both directions)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--self-test", action="store_true", help="run the built-in cases and exit")
    ap.add_argument("--refresh", action="store_true", help="re-fetch the EOL table from alpinelinux.org")
    ap.add_argument("--from-file", type=Path, default=None,
                    help="with --refresh: read releases.json from this path instead of fetching")
    args = ap.parse_args()

    # A flag that is silently ignored is the apparatus-cannot-fail shape this
    # whole check is about -- `--from-file` alone once read exactly like a
    # passing run. Refuse it instead.
    if args.from_file is not None and not args.refresh:
        ap.error("--from-file only applies with --refresh")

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
        p, n = evaluate(parse_stages(path.read_text(encoding="utf-8")), table, dt.date.today(), label=rel)
        problems += p
        notes += n

    # Nothing said at all means nothing was examined.
    if not problems and not notes:
        problems.append(
            "this check examined no base image at all (DOCKERFILES is empty or unreadable), "
            "so its exit 0 would mean nothing."
        )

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
