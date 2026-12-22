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
53-link `verify` chain is not read; quiet is the exact failure mode this
check exists to end. Sixty days is a real deadline against a fix that is one
line of Dockerfile, so there is no window in which suppressing it is cheaper
than doing it -- which is what keeps a gate from being ripped out (CLAUDE.md,
*And verify that it can PASS*).

One limit worth stating rather than discovering: a reference carrying BOTH a
tag and a digest (`alpine:3.24@sha256:...`) is judged by its TAG, while Docker
pulls the DIGEST. The two can disagree. Judging the tag is still the useful
answer -- it is what a human reads and maintains -- but it is an assumption,
not a proof, about the bytes that ship.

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

# A line continues when it ends with a backslash that is NOT itself escaped,
# optionally followed by spaces or tabs. MEASURED against real Docker rather
# than read off BuildKit's source (see `_logical_lines`), because an earlier
# version of this file counted trailing backslashes for PARITY and cited
# `parser.go` from memory for it -- and parity is wrong from three backslashes
# up, in the direction that reports green about the wrong image.
CONTINUATION_RE = re.compile(r"(?:^|[^\\])\\[ \t]*$")

# Characters Python's `str.splitlines()` treats as line terminators and Docker
# does not. Measured, all five, against real Docker: a comment containing any
# of them hides the REST OF THAT PHYSICAL LINE from a `splitlines()` parser's
# idea of the comment, while Docker reads the whole thing as one comment. So
# `FROM debian` / `# x<U+2028>FROM alpine:3.24` scanned GREEN while Docker
# shipped Debian. The file is refused if one appears.
UNICODE_LINE_BREAKS = {
    "\u2028": "U+2028 LINE SEPARATOR",
    "\u2029": "U+2029 PARAGRAPH SEPARATOR",
    "\u0085": "U+0085 NEXT LINE",
    "\f": "U+000C FORM FEED",
    "\v": "U+000B VERTICAL TAB",
    "\x1c": "U+001C FILE SEPARATOR",
    "\x1d": "U+001D GROUP SEPARATOR",
    "\x1e": "U+001E RECORD SEPARATOR",
}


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
    """Join Dockerfile line continuations the way Docker actually does.

    **Measured against real `docker build`, not read off BuildKit's source.**
    The probe makes the answer unambiguous: a second `FROM` naming an image
    that does not exist must fail the build if Docker SEES it as an
    instruction, and cannot fail if Docker swallowed it into the line above.
    Run 2026-12-22 against Docker 29.5.2, `RUN echo a<N backslashes>` followed
    by `FROM vola-h51-does-not-exist:nope`:

        1 backslash   build SUCCEEDED      -> continuation, FROM swallowed
        2 backslashes pull access denied   -> NOT a continuation
        3 backslashes pull access denied   -> NOT a continuation
        4 backslashes pull access denied   -> NOT a continuation

    So the rule is a trailing backslash that is not ITSELF escaped -- not a
    parity count. An earlier version of this function counted parity and
    claimed BuildKit's `parser.go` as its authority from memory; parity agrees
    with Docker at one and two backslashes and diverges from three up, which is
    why reading the source from memory and testing only the easy cases missed
    it. With parity, `FROM alpine:3.24` / `RUN echo a\\\\\\` / `FROM
    debian:bookworm` scanned GREEN while Docker shipped Debian.

    Lines are split on `\n` ONLY. `str.splitlines()` also breaks on U+2028,
    U+2029, U+0085, form feed and vertical tab, none of which Docker treats as
    a line ending (measured, all five) -- that differential is refused outright
    by `unsupported_syntax` rather than interpreted.

    Two further properties, each of which was a silent pass before review:

      * a comment line is stripped BEFORE continuations are considered, so
        `# note \\` does not swallow the `FROM` under it;
      * comments and blank lines INSIDE an open continuation are skipped and
        the continuation keeps going.
    """
    out: list[tuple[int, str]] = []
    buf = ""
    start = 0
    for lineno, raw in enumerate(text.split("\n"), start=1):
        stripped = raw.rstrip("\r").rstrip()
        # Comments and blank lines are invisible to the instruction stream,
        # whether or not a continuation is open.
        if not stripped or stripped.lstrip().startswith("#"):
            continue
        if not buf:
            start = lineno
        if CONTINUATION_RE.search(stripped):
            buf += stripped[:-1] + " "
            continue
        out.append((start, (buf + stripped).strip()))
        buf = ""
    if buf:
        out.append((start, buf.strip()))
    return out


def unsupported_syntax(text: str) -> str:
    """Why this file cannot be read at all, or "" if it can.

    Refusing beats half-reading. Both forms below make the instruction stream
    mean something other than it looks like, and a parser that ignores them
    reports confidently about the wrong stage:

      * a heredoc (`RUN <<EOF`) puts arbitrary text where instructions would
        be, so a `FROM debian` inside one reads as a stage that does not
        exist -- review demonstrated exactly that passing green;
      * a `# escape=` directive changes the continuation character, which
        makes every backslash judgement above wrong.

    Neither appears in this repo's Dockerfile, and if one ever does this check
    should be taught it deliberately rather than quietly mis-parse.
    """
    for ch, name in UNICODE_LINE_BREAKS.items():
        if ch in text:
            at = text.count("\n", 0, text.index(ch)) + 1
            return (
                f"it contains {name} (line {at}), which Python reads as a line break and "
                f"Docker does not, so this parser and the builder would disagree about "
                f"where that line ends"
            )
    for lineno, raw in enumerate(text.split("\n"), start=1):
        line = raw.strip()
        if re.match(r"^#\s*escape\s*=", line, re.IGNORECASE):
            return f"line {lineno} sets a `# escape=` directive, which changes the continuation character"
        if not line.startswith("#") and "<<" in line:
            return f"line {lineno} opens a heredoc, whose body would be read as instructions"
    return ""


def parse_stages(text: str) -> list[Stage]:
    """Every `FROM` in the file, in order, as Stage records.

    An unparseable `FROM` is kept with ref="" so the caller can REFUSE it
    rather than silently not see it.
    """
    stages: list[Stage] = []
    for lineno, line in _logical_lines(text.lstrip("\ufeff")):
        if not FROM_HEAD_RE.match(line):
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

    **An alias only resolves to an EARLIER stage**, which is what Docker does
    (BuildKit's `addState` looks the base up among stages already registered)
    and what the first version of this function got wrong: it searched every
    stage, so `FROM debian AS base` / `FROM alpine:3.24 AS debian` / `FROM
    base` resolved `base` -> `debian` -> the LATER alpine stage and passed,
    while Docker ships Docker Hub's `debian`. Searching backwards also means
    the walk strictly decreases, so it cannot cycle and needs no guard.
    """
    i = len(stages) - 1
    final = stages[i]
    cur_i = i
    # The walk strictly decreases, so this bound is unreachable today. It is
    # here because the mutation that removes the backwards-only search does
    # not make this function wrong, it makes it HANG -- and a hang in CI is a
    # job timeout with no message, which is the silent failure this whole
    # check exists to refuse. A loud refusal is the right shape even for a
    # state that should be impossible.
    for _ in range(len(stages) + 1):
        cur = stages[cur_i]
        if not cur.ref:
            return final, "", f"the `FROM` on line {cur.lineno} could not be parsed"
        if "$" in cur.ref:
            return final, cur.ref, (
                f"its image is built from a variable (`{cur.ref}`), which this check "
                f"cannot resolve"
            )
        key = cur.ref.lower()
        nxt_i = None
        for j in range(cur_i - 1, -1, -1):
            if stages[j].alias == key:
                nxt_i = j
                break
        if nxt_i is None:
            return final, cur.ref, ""
        cur_i = nxt_i
    return final, final.ref, (
        f"its stage aliases could not be resolved in {len(stages) + 1} hops, which "
        f"should be impossible -- treat this as a bug in the check, not a pass"
    )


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
    unsupported: str = "",
) -> tuple[list[str], list[str]]:
    """Return (problems, notes). Empty `problems` means the gate passes."""
    problems: list[str] = []
    notes: list[str] = []

    if unsupported:
        problems.append(
            f"{label}: this check cannot parse the file -- {unsupported}. Refused rather "
            f"than half-read: a Dockerfile this check misreads is one it is not covering."
        )
        return problems, notes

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
    for st in stages:
        if st is final:
            continue
        where_h = f"{label}:{st.lineno}"
        if not st.ref:
            problems.append(
                f"{where_h}: this `FROM` could not be parsed, so the check cannot tell "
                f"whether the stage is an EOL Alpine. Refused rather than skipped."
            )
            continue
        if "$" in st.ref:
            problems.append(
                f"{where_h}: this stage's image is built from a variable (`{st.ref}`), "
                f"which this check cannot resolve. Refused rather than skipped -- a "
                f"helper stage copies files into the final image."
            )
            continue
        image, tag = _normalise_image(st.ref)
        if image != "alpine":
            continue
        p, _ = _check_branch(tag, where_h, table, today, window_days, "helper stage:")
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
    problems, _ = evaluate(parse_stages(dockerfile), TABLE, TODAY,
                           unsupported=unsupported_syntax(dockerfile))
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
        # A mutual-alias pair cannot cycle any more (the walk only goes
        # backwards), but it must still be refused rather than resolved to
        # something flattering.
        _case("mutual aliases are refused, not resolved",
              "FROM b AS a\nFROM a AS b\nFROM a\n", True, "not an Alpine"),
        # An EOL helper stage still copies files into the image.
        _case("EOL helper stage fails even with a supported final",
              "FROM alpine:3.20 AS certs\nFROM alpine:3.24\n", True, "helper stage"),

        # --- round two. Every case below PASSED GREEN before the second
        # review pass, each by making the instruction stream mean something
        # other than it looks like. BuildKit's parser is the reference.
        _case("comment ending in a backslash does not swallow the next FROM",
              "FROM alpine:3.24\n# note \\\nFROM debian:bookworm\n", True, "not an Alpine"),
        _case("comment inside a continuation does not end it",
              "FROM debian\nRUN true \\\n# c\nFROM alpine:3.24\n", True, "not an Alpine"),
        _case("blank line inside a continuation does not end it",
              "FROM debian\nRUN true \\\n\nFROM alpine:3.24\n", True, "not an Alpine"),
        _case("escaped backslash does not hide the FROM under it",
              "FROM alpine:3.24\nRUN echo a\\\\\nFROM debian:bookworm\n", True, "not an Alpine"),
        _case("EOL helper split by a comment is still seen",
              "FROM alpine:3.20 \\\n# c\n AS certs\nFROM alpine:3.24\n", True, "helper stage"),
        # An alias resolves only BACKWARDS, as Docker does.
        _case("alias does not resolve to a later stage",
              "FROM debian AS base\nFROM alpine:3.24 AS debian\nFROM base\n", True, "not an Alpine"),
        _case("a later duplicate alias does not win",
              "FROM debian:12 AS x\nFROM x AS y\nFROM alpine:3.24 AS x\nFROM y\n", True, "not an Alpine"),
        _case("self-alias resolves outward, not to itself",
              "FROM alpine:3.24 AS certs\nFROM a AS a\n", True, "not an Alpine"),
        # Syntax this check refuses outright rather than misreading.
        _case("heredoc is refused",
              "FROM debian\nRUN <<EOF\nFROM alpine:3.24\nEOF\n", True, "heredoc"),
        _case("escape directive is refused",
              "# escape=`\nFROM alpine:3.24\n", True, "escape"),
        # An unreadable or variable HELPER stage is refused too, not skipped.
        _case("variable helper stage is refused",
              "ARG B=alpine:3.20\nFROM ${B} AS certs\nFROM alpine:3.24\n", True, "built from a variable"),
        _case("unparseable final FROM is refused",
              "FROM alpine:3.24 AS certs\nFROM alpine:3.24 extra tokens\n", True, "could not be parsed"),
        # Alias lookup is case-insensitive, as Docker's is. Without the
        # lowercasing this reads as a non-Alpine final stage and fails.
        _case("alias case is normalised", "FROM alpine:3.24 AS Certs\nFROM certs\n", False),
        # A registry host with a port is not Docker Hub's alpine.
        _case("registry host with a port is refused",
              "FROM localhost:5000/alpine:3.20\n", True, "not an Alpine"),

        # --- round three: parser DIFFERENTIALS against real Docker, found by
        # a security review and then measured rather than argued. Each shape
        # below made this parser read a different `FROM` than Docker builds,
        # which is this check reporting green about an image that is not the
        # runtime base.
        #
        # Parity said three backslashes continue; Docker says they do not, so
        # the `FROM` under it is a real stage and ships.
        _case("three backslashes do not hide the FROM under them",
              "FROM alpine:3.24\nRUN echo a\\\\\\\nFROM debian:bookworm\n", True, "not an Alpine"),
        _case("five backslashes do not hide it either",
              "FROM alpine:3.24\nRUN echo a\\\\\\\\\\\nFROM debian:bookworm\n", True, "not an Alpine"),
        # ONE backslash genuinely does continue, so the `FROM` under it is not
        # a stage and the Alpine above it is what ships. Agreeing with Docker
        # here means PASSING -- the case that stops the fix from over-firing.
        _case("one backslash really does continue",
              "FROM alpine:3.24\nRUN echo a \\\n  --flag\n", False),
        _case("one backslash swallows the FROM under it, as Docker does",
              "FROM alpine:3.24\nRUN echo a \\\nFROM debian:bookworm\n", False),
    ]

    # Separators Python breaks lines on and Docker does not. Each is refused,
    # because interpreting them means disagreeing with the builder: measured,
    # `FROM debian` / `# x<SEP>FROM alpine:3.24` scanned GREEN while Docker
    # shipped Debian.
    for sep, label in (("\u2028", "U+2028"), ("\u2029", "U+2029"), ("\u0085", "U+0085"),
                       ("\f", "form feed"), ("\v", "vertical tab")):
        text = f"FROM debian:bookworm\n# x{sep}FROM alpine:3.24\n"
        probs, _ = evaluate(parse_stages(text), TABLE, TODAY, unsupported=unsupported_syntax(text))
        if not probs:
            failures.append(f"FAIL {label}: a comment hiding a FROM passed green")
        elif "Docker does not" not in " ".join(probs):
            failures.append(f"FAIL {label}: expected a refusal naming the differential, got {probs}")

    # And the file this check actually guards must still be readable. A parser
    # that refuses our own Dockerfile is worse than the differential it fixes.
    real = (ROOT / "backend/Dockerfile")
    if real.exists():
        why = unsupported_syntax(real.read_text(encoding="utf-8"))
        if why:
            failures.append(f"FAIL real Dockerfile: this check now refuses it -- {why}")

    # The EOL message distinguishes past from imminent. Both are red, so only
    # the WORDING separates them -- CLAUDE.md: a guard whose outcome is
    # redundant still needs a test on its message.
    yesterday = {"3.99": (TODAY - dt.timedelta(days=1)).isoformat()}
    today_tbl = {"3.99": TODAY.isoformat()}
    p_past, _ = evaluate(parse_stages("FROM alpine:3.99\n"), yesterday, TODAY)
    if not p_past or "END OF LIFE" not in " ".join(p_past):
        failures.append(f"FAIL eol yesterday: expected END OF LIFE, got {p_past}")
    p_today, _ = evaluate(parse_stages("FROM alpine:3.99\n"), today_tbl, TODAY)
    if not p_today or "reaches end of life" not in " ".join(p_today):
        failures.append(f"FAIL eol today: expected the imminent wording, got {p_today}")
    if p_today and "END OF LIFE" in " ".join(p_today):
        failures.append("FAIL eol today: the last supported day must not read as already EOL")

    n_cases = len(failures) + 11  # _case vectors, both window sides, three wording checks, five separators, the real file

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
        text = path.read_text(encoding="utf-8")
        p, n = evaluate(parse_stages(text), table, dt.date.today(), label=rel,
                        unsupported=unsupported_syntax(text))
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
