#!/usr/bin/env python3
"""A git merge driver that resolves ONE case — two branches appending at the
same anchor — and refuses every other case.

## The measurement

`docs/decisions/history.md` is the append target for every PR in this repo, and
the history rule in `CLAUDE.md` is why. Two independent counts:

    20 Aug 2026:  17 of 20 commits on main touched it   (85%)
    26 Aug 2026:   9 of 10 commits on main touched it   (90%)

So any PR open across one merge cycle conflicts with every other open PR, by
arithmetic rather than bad luck. The cost is not the rebase. **A conflicting PR
receives ZERO check runs** — GitHub cannot build `refs/pull/N/merge`, so no
workflow runs, and an empty check list reads exactly like nothing failing. That
is the one board state this repo has spent a week learning not to trust (#368),
and this defect routinely produces it.

## What the conflict actually is

Measured on the real file, PR #621 against `origin/main` (`git merge-file
--diff3`, 41k lines): **one conflict hunk, and its base section is EMPTY.**

    <<<<<<< ours          288 lines — entries that landed on main
    ||||||| base          ZERO lines
    ======= theirs        120 lines — the branch's own entry
    >>>>>>>
    ## Open items / known gaps as of this entry

Neither side deleted or modified anything. Both sides only *added*, at the same
anchor: the line before `## Open items`. Git conflicts here because the ORDER of
two insertions is undetermined — not because their content disagrees.

That is the whole opening. When the base region is empty, concatenation is the
unique resolution that drops nothing from base, ours or theirs. It is loss-free
by construction, not by heuristic.

## The rule, and it is the entire driver

    base region empty  ->  emit ours + theirs, resolved.
    anything else      ->  leave git's conflict markers, exit non-zero.

A non-empty base region means at least one side changed or deleted text that
existed. That is where a wrong resolution silently destroys work, so the driver
does not attempt it. **A driver that guesses is worse than the conflict it
replaces — the conflict at least stops you.**

## What it deliberately does NOT do

**It never looks for a heading.** The anchor comes from git's own diff, so the
`## Open items` heading keeps its position because nothing moves it, not because
anything recognises it. This matters: a session once landed its section **3,350
lines from where it belonged** by anchoring on the first matching heading in the
file. Tooling here must not be able to repeat that, and this cannot — it has no
notion of what a heading is.

**It never reorders, rewrites or deduplicates.** The output for a resolved hunk
is literally `ours_lines + theirs_lines`, and `--self-test` asserts that with a
literal `==` on the whole output. It did not, for a while: the case *claimed*
to pin the text and actually checked two substrings and their order, so
injecting a stray line into every resolved hunk left the entire suite green.
Found in review. The load-bearing property has to be the asserted one, not the
one the comment describes.

**It does not run on `docs/TASKS.md`.** That file is an archive now (1 of 21
commits), and a tick is a line MODIFICATION, so the rule above would refuse it
anyway. Listing it would add a case to reason about and buy nothing;
`check-tasks-integrity.py` remains the guard there.

## Ordering: ours first, then theirs

`ours` is the side already on the branch being merged INTO. During
`git rebase` — which is how this repo lands work — ours is upstream `main`
(already landed) and theirs is the commit being replayed. During a merge into
`main`, ours is `main`. Both directions put the already-landed entry above the
arriving one, which is the chronological reading for a log.

The stakes are low and worth stating so nobody over-trusts it: `history.md` is
not strictly chronological today anyway — on `origin/main` an entry dated
2026-08-26 sits above two dated 2026-08-25. Order within a day is not load
bearing; losing an entry would be.

## Parsing safety

`history.md` is a document ABOUT merge conflicts, so it contains lines like
`<<<<<<<` and `=======` as prose — and `=======` is also a setext heading rule
in Markdown. A parser looking for 7-character markers could mis-frame on the
file's own content.

So the internal merge is generated with `--marker-size=40`, and unresolved
hunks are re-rendered afterwards at the marker size git actually asked for
(`%L`) with git's own labels (`%X`/`%S`/`%Y`), so what a human sees is
indistinguishable from an ordinary conflict.

**A bigger marker is not a guarantee, and this section used to claim it was**
— *"forty repeated `<`, `|`, `=` or `>` characters cannot occur in this
prose"*. That is an assumption about content, nothing enforced it, and review
measured it false in effect: a 40-character run appearing as content is
consumed as a marker, terminates the hunk early, and the line **disappears
while the driver reports a clean resolve**. Character- and position-dependent,
which is worse — `>` in the theirs section and `<` in a common region were both
lost silently, `=` in the ours section happened to raise.

The guarantee is `_reassemble`: the frame is rebuilt from the marker lines git
*must* have emitted and compared byte for byte against git's output. A frame
that mistook content for a marker cannot round-trip, so it raises and falls
back. That closes the class rather than one character, and it does not care how
large the marker is.

## Failing safe

Every unexpected condition — no `git`, a marker sequence the state machine
cannot frame, a write error — falls back to writing git's plain conflicted
output and exiting non-zero. The worst outcome available to this driver is the
behaviour of not having it.

The same is true if it is never installed: `.gitattributes` names a driver that
`.git/config` may not define, and git then falls back to the built-in text
merge. A missing install costs the benefit, never correctness. `--install`
wires it up and `pnpm install` runs that via `postinstall`.

Two limits on "falls back", stated rather than implied. A **half**-registered
driver does not fall back — see `install()`. And if `python3` is missing at
merge time the command cannot run at all, so this file never reaches its own
fallback: git marks the path conflicted with `%A` left as ours-only and no
markers. That is flagged (`UU`), not silent, and it is unreachable in practice
because `postinstall` needs `python3` to register the driver in the first
place — but it is a different shape from the promise above.

## Usage

    append-only-merge.py %O %A %B %L %P %X %S %Y   (as a git merge driver)
    append-only-merge.py --install                  (write the .git/config entry)
    append-only-merge.py --self-test                (the demonstration suite)
"""

from __future__ import annotations

import datetime
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# The name `.gitattributes` refers to and `--install` registers.
DRIVER_NAME = "append-only"

# Long enough that no prose in these documents can collide with it. The file
# genuinely contains 7-character conflict markers as example text.
INTERNAL_MARKER_SIZE = 40
OPEN = "<" * INTERNAL_MARKER_SIZE
BASE = "|" * INTERNAL_MARKER_SIZE
SEP = "=" * INTERNAL_MARKER_SIZE
CLOSE = ">" * INTERNAL_MARKER_SIZE


class Unframeable(Exception):
    """git's output did not parse as diff3. Fall back rather than guess."""


def _merge_file(ours: str, base: str, theirs: str, marker_size: int,
                labels: tuple[str, str, str]) -> tuple[str, int]:
    """Run git's own three-way merge and return (text, conflict count).

    `-p` writes to stdout instead of overwriting `ours`. Exit status is the
    number of conflicts, or negative on error.
    """
    proc = subprocess.run(
        [
            "git", "merge-file", "-p", "--diff3",
            f"--marker-size={marker_size}",
            "-L", labels[0], "-L", labels[1], "-L", labels[2],
            ours, base, theirs,
        ],
        capture_output=True,
    )
    if proc.returncode < 0 or proc.returncode > 127:
        raise Unframeable(proc.stderr.decode("utf-8", "replace"))
    return proc.stdout.decode("utf-8", "surrogateescape"), proc.returncode


# The exact marker lines git emits for the internal merge, given the labels
# below. `_reassemble` rebuilds the output from these, so a frame that consumed
# a CONTENT line as a marker cannot round-trip.
INTERNAL_LABELS = ("ours", "base", "theirs")


def _reassemble(parts: list[object]) -> str:
    """Rebuild git's output from the frame, using the marker lines git MUST
    have emitted rather than the ones that were actually consumed.

    This is the guard that makes framing safe rather than assumed. `_frame`
    recognises a marker by a 40-character run, and a 40-character run can also
    be *content* — a decorative `====…` rule, or a future entry documenting
    this driver's own internals. Consumed as a marker, it terminates the hunk
    early: the real marker becomes prose, the content line disappears, and the
    driver reports a clean resolve. Measured, and it is silent data loss rather
    than the fall-back the rest of this file promises.

    Round-tripping closes the whole class instead of blacklisting one
    character. If the frame is right, this returns git's output byte for byte;
    if any line was mistaken for a marker, the rebuilt text differs and
    `_frame` raises, which falls back to a plain conflict.

    Found in review, with all three characters measured: `>`×40 in the theirs
    section and `<`×40 in a common region were both dropped silently, while
    `=`×40 in the ours section happened to raise. Character-dependent silence is
    exactly the shape this file exists to refuse.
    """
    out: list[str] = []
    for part in parts:
        if isinstance(part, str):
            out.append(part)
            continue
        ours, base, theirs = part
        out.append(f"{OPEN} {INTERNAL_LABELS[0]}\n")
        out.extend(ours)
        out.append(f"{BASE} {INTERNAL_LABELS[1]}\n")
        out.extend(base)
        out.append(f"{SEP}\n")
        out.extend(theirs)
        out.append(f"{CLOSE} {INTERNAL_LABELS[2]}\n")
    return "".join(out)


def _frame(text: str) -> list[object]:
    """Split diff3 output into plain strings and (ours, base, theirs) hunks.

    A state machine rather than a regex: the markers are only meaningful in
    sequence, and the documents this runs on quote them out of sequence.

    The frame is then **round-tripped** against the input — see `_reassemble`.
    A state machine alone cannot tell git's markers from content that looks
    like them; the round trip can, and turns that from silent loss into a
    fall-back.
    """
    parts: list[object] = []
    plain: list[str] = []
    state = "normal"
    ours: list[str] = []
    base: list[str] = []
    theirs: list[str] = []

    for line in text.splitlines(keepends=True):
        head = line.rstrip("\r\n")
        if state == "normal":
            if head.startswith(OPEN):
                if plain:
                    parts.append("".join(plain))
                    plain = []
                state, ours, base, theirs = "ours", [], [], []
            else:
                plain.append(line)
        elif state == "ours":
            if head.startswith(BASE):
                state = "base"
            elif head.startswith(SEP) or head.startswith(CLOSE):
                # `--diff3` always emits a base section. Missing one means the
                # output is not the shape this parser was written against.
                raise Unframeable("conflict hunk without a base section")
            else:
                ours.append(line)
        elif state == "base":
            if head.startswith(SEP):
                state = "theirs"
            elif head.startswith(CLOSE):
                raise Unframeable("conflict hunk closed inside the base section")
            else:
                base.append(line)
        elif state == "theirs":
            if head.startswith(CLOSE):
                parts.append((ours, base, theirs))
                state = "normal"
            else:
                theirs.append(line)

    if state != "normal":
        raise Unframeable("unterminated conflict hunk")
    if plain:
        parts.append("".join(plain))

    if _reassemble(parts) != text:
        raise Unframeable(
            "the frame does not round-trip — a content line was probably "
            "mistaken for a conflict marker"
        )
    return parts


def _render_conflict(hunk: tuple[list[str], list[str], list[str]],
                     marker_size: int, labels: tuple[str, str, str]) -> str:
    """Re-emit an unresolved hunk exactly as git would have, at git's markers."""
    ours, base, theirs = hunk

    def mark(ch: str, label: str) -> str:
        run = ch * marker_size
        return f"{run} {label}\n" if label else f"{run}\n"

    return (
        mark("<", labels[0])
        + "".join(ours)
        + mark("|", labels[1])
        + "".join(base)
        + mark("=", "")
        + "".join(theirs)
        + mark(">", labels[2])
    )


def resolve(base_text: str, ours_text: str, theirs_text: str,
            marker_size: int = 7,
            labels: tuple[str, str, str] = ("ours", "base", "theirs"),
            ) -> tuple[str, int]:
    """The whole driver, as a pure function. Returns (text, unresolved count).

    Kept separate from `main` so `--self-test` exercises the real code path
    rather than a reimplementation of it.
    """
    with tempfile.TemporaryDirectory() as tmp:
        paths = {}
        for name, text in (("base", base_text), ("ours", ours_text), ("theirs", theirs_text)):
            p = Path(tmp) / name
            p.write_text(text, encoding="utf-8", errors="surrogateescape")
            paths[name] = str(p)
        merged, conflicts = _merge_file(
            paths["ours"], paths["base"], paths["theirs"],
            INTERNAL_MARKER_SIZE, ("ours", "base", "theirs"),
        )

    if conflicts == 0:
        return merged, 0

    out: list[str] = []
    unresolved = 0
    for part in _frame(merged):
        if isinstance(part, str):
            out.append(part)
            continue
        ours, base, theirs = part
        if not base:
            # The only case this driver claims. Concatenation, verbatim.
            out.append("".join(ours) + "".join(theirs))
        else:
            unresolved += 1
            out.append(_render_conflict(part, marker_size, labels))
    return "".join(out), unresolved


def run_as_driver(argv: list[str]) -> int:
    if len(argv) < 3:
        print("usage: append-only-merge.py %O %A %B [%L] [%P] [%X] [%S] [%Y]",
              file=sys.stderr)
        return 2

    o_path, a_path, b_path = argv[0], argv[1], argv[2]
    try:
        marker_size = int(argv[3]) if len(argv) > 3 and argv[3] else 7
    except ValueError:
        marker_size = 7
    path = argv[4] if len(argv) > 4 else a_path
    labels = (
        argv[5] if len(argv) > 5 and argv[5] else "ours",
        argv[6] if len(argv) > 6 and argv[6] else "base",
        argv[7] if len(argv) > 7 and argv[7] else "theirs",
    )

    def fall_back() -> int:
        """Reproduce plain git behaviour: conflicted content in %A, exit 1."""
        try:
            text, _ = _merge_file(a_path, o_path, b_path, marker_size, labels)
            Path(a_path).write_text(text, encoding="utf-8", errors="surrogateescape")
        except Exception:
            pass
        return 1

    try:
        base_text = Path(o_path).read_text(encoding="utf-8", errors="surrogateescape")
        ours_text = Path(a_path).read_text(encoding="utf-8", errors="surrogateescape")
        theirs_text = Path(b_path).read_text(encoding="utf-8", errors="surrogateescape")
    except OSError as exc:
        print(f"append-only merge: cannot read inputs ({exc}); "
              "falling back to a normal conflict.", file=sys.stderr)
        return fall_back()

    try:
        merged, unresolved = resolve(base_text, ours_text, theirs_text, marker_size, labels)
    except Unframeable as exc:
        print(f"append-only merge: {path}: {exc}; "
              "falling back to a normal conflict.", file=sys.stderr)
        return fall_back()
    except Exception as exc:  # noqa: BLE001 - a driver must never crash into a half-written file
        print(f"append-only merge: {path}: unexpected {exc!r}; "
              "falling back to a normal conflict.", file=sys.stderr)
        return fall_back()

    try:
        Path(a_path).write_text(merged, encoding="utf-8", errors="surrogateescape")
    except OSError as exc:
        print(f"append-only merge: cannot write {a_path} ({exc}).", file=sys.stderr)
        return fall_back()

    if unresolved:
        print(f"append-only merge: {path}: {unresolved} hunk(s) touch existing "
              "text and were NOT auto-resolved — resolve them by hand.",
              file=sys.stderr)
        return 1

    print(f"append-only merge: {path}: both sides only appended; kept both.",
          file=sys.stderr)
    return 0


def install() -> int:
    """Register the driver in the repository's git config.

    `git config --local` from a linked worktree writes the COMMON config file,
    so one install covers every worktree in `.claude/worktrees/`. Verified by
    reading the value back from this worktree after writing.
    """
    if shutil.which("git") is None:
        print("append-only merge: no git on PATH; skipping install.", file=sys.stderr)
        return 0
    inside = subprocess.run(["git", "rev-parse", "--is-inside-work-tree"],
                            cwd=ROOT, capture_output=True, text=True)
    if inside.returncode != 0:
        print("append-only merge: not a git work tree; skipping install.", file=sys.stderr)
        return 0

    # A REPO-RELATIVE path, not `Path(__file__).resolve()`. Git runs a merge
    # driver from the top of the working tree the merge is happening in, and
    # `git config --local` from a linked worktree writes the COMMON config —
    # so one install covers every worktree, and each one then runs its OWN copy
    # of the script.
    #
    # An absolute path is the obvious thing and it is a time bomb here: the
    # first install usually happens inside `.claude/worktrees/<name>`, which is
    # deleted when that branch merges, leaving every other worktree pointed at
    # a script that no longer exists. Verified both halves rather than assumed
    # — see `--self-test`'s worktree case.
    #
    # %O %A %B %L %P %X %S %Y — ancestor, ours, theirs, marker size, path,
    # and the three conflict labels git would have used itself.
    command = "python3 scripts/append-only-merge.py %O %A %B %L %P %X %S %Y"

    # `.driver` FIRST, and the order is load-bearing. A half-registered driver
    # — `.name` present, `.driver` absent — does not degrade to a normal merge:
    # git REFUSES outright with `fatal: custom merge driver append-only lacks
    # command line`, exit 128, and no merge of that path is possible at all.
    # That is strictly worse than the conflict this exists to remove, and it is
    # reachable by an install interrupted between two `git config` calls.
    #
    # Measured both states rather than reasoned about: `.name` without
    # `.driver` fatals; `.driver` without `.name` merges perfectly, because
    # `.name` is only a human-readable description. So writing `.driver` first
    # makes every partial state a working state.
    for key, value in (
        (f"merge.{DRIVER_NAME}.driver", command),
        (f"merge.{DRIVER_NAME}.name", "keep both sides when both only appended"),
        # Without this, `git checkout --merge` and friends fall back to the
        # built-in driver silently.
        (f"merge.{DRIVER_NAME}.recursive", "binary"),
    ):
        proc = subprocess.run(["git", "config", "--local", key, value],
                              cwd=ROOT, capture_output=True, text=True)
        if proc.returncode != 0:
            print(f"append-only merge: could not set {key}: {proc.stderr.strip()}",
                  file=sys.stderr)
            return 0  # never fail an install over this
    print(f"append-only merge: driver `{DRIVER_NAME}` registered for this repository.")
    return 0


# ---------------------------------------------------------------------------
# The demonstration suite. Runs in `verify` and in CI.
#
# CLAUDE.md: "Anything about what a script DOES needs a check that runs the
# script." `check:python` only parses. These cases are the argument for the
# driver, so they are executed on every run rather than described in a comment.
# ---------------------------------------------------------------------------

FAILURES: list[str] = []


def safe_resolve(base: str, ours: str, theirs: str) -> tuple[str, int]:
    """`resolve`, but a parse failure is reported as a red case, not a traceback.

    The driver itself falls back to a plain conflict on `Unframeable`, which is
    correct in production and useless in a test run — the suite would abort
    mid-way and print a stack instead of naming which case broke. Shrinking
    `INTERNAL_MARKER_SIZE` to 7 raises it from case 7, which is how that was
    found.
    """
    try:
        return resolve(base, ours, theirs)
    except Unframeable as exc:
        return f"UNFRAMEABLE: {exc}", -1


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  ok    {name}")
    else:
        print(f"  FAIL  {name}{(': ' + detail) if detail else ''}")
        FAILURES.append(name)


def _doc(entries: list[str], gaps: list[str]) -> str:
    """A miniature `history.md`: entries, then the trailing gap list."""
    body = "".join(f"## {e}\n\nprose for {e}.\n\n" for e in entries)
    return ("# History\n\n" + body
            + "## Open items / known gaps as of this entry\n\n"
            + "".join(f"- {g}\n" for g in gaps))


def self_test() -> int:
    print("append-only merge driver — demonstration suite\n")

    # ---- 1. The case the driver exists for -------------------------------
    base = _doc(["A"], ["gap one"])
    ours = _doc(["A", "B"], ["gap one"])
    theirs = _doc(["A", "C"], ["gap one"])
    merged, unresolved = safe_resolve(base, ours, theirs)
    check("two branches appending different entries resolve", unresolved == 0)
    check("both entries survive", "## B" in merged and "## C" in merged)
    check("no entry appears twice",
          merged.count("## B") == 1 and merged.count("## C") == 1)
    check("no conflict markers are left", "<<<<<<<" not in merged)

    # The load-bearing convention: the gap list stays at the bottom, under
    # BOTH new entries. This is the failure repaired three times.
    b_at, c_at = merged.index("## B"), merged.index("## C")
    open_at = merged.index("## Open items")
    check("`## Open items` stays below both new entries",
          b_at < open_at and c_at < open_at,
          f"B@{b_at} C@{c_at} Open@{open_at}")
    check("`## Open items` still appears exactly once",
          merged.count("## Open items") == 1)
    check("the gap list is not duplicated", merged.count("- gap one") == 1)

    # Ordering is `ours` then `theirs` — already-landed above arriving.
    check("ours is ordered above theirs", b_at < c_at)

    # ---- 2. The refusal the driver exists to preserve --------------------
    # Both sides edited the SAME entry. This is the case where a union merge
    # silently keeps two contradictory sentences with nothing to notice.
    base = _doc(["A", "B"], ["gap one"])
    ours = _doc(["A", "B"], ["gap one"]).replace("prose for B.", "prose for B, corrected by us.")
    theirs = _doc(["A", "B"], ["gap one"]).replace("prose for B.", "prose for B, corrected by them.")
    merged, unresolved = safe_resolve(base, ours, theirs)
    check("both sides editing the same entry REFUSES", unresolved == 1)
    check("the refusal leaves real conflict markers",
          "<<<<<<< ours" in merged and ">>>>>>> theirs" in merged)
    check("neither side's wording is lost in the refusal",
          "corrected by us." in merged and "corrected by them." in merged)

    # ---- 3. A delete versus an edit, which is the data-loss case ---------
    # Ours removes a resolved gap; theirs rewords it. Taking either side
    # wholesale loses one of them. The driver must not choose.
    base = _doc(["A"], ["gap one", "gap two"])
    ours = _doc(["A"], ["gap two"])
    theirs = _doc(["A"], ["gap one, still open and now explained", "gap two"])
    merged, unresolved = safe_resolve(base, ours, theirs)
    check("deleting a gap while the other side rewords it REFUSES", unresolved == 1)
    check("the deleted text is not silently resurrected as settled",
          "<<<<<<<" in merged)

    # ---- 4. Append plus an unrelated edit still auto-merges --------------
    # Plain git already handles this; the driver must not make it worse.
    base = _doc(["A", "B"], ["gap one"])
    ours = _doc(["A", "B", "C"], ["gap one"])
    theirs = _doc(["A", "B"], ["gap one"]).replace("prose for A.", "prose for A, fixed typo.")
    merged, unresolved = safe_resolve(base, ours, theirs)
    check("an append plus an unrelated edit merges cleanly", unresolved == 0)
    check("the append survives", "## C" in merged)
    check("the unrelated edit survives", "fixed typo." in merged)

    # ---- 5. Appending at EOF conflicts too, so the anchor is not the bug --
    # `functional-scenarios.md` has NO trailing anchor: entries go at the end
    # of the file. It conflicts identically. Moving `## Open items` would not
    # have fixed anything, which is why that option was rejected.
    base = "# Scenarios\n\n## One\n\nprose.\n"
    ours = base + "\n## Two\n\nprose.\n"
    theirs = base + "\n## Three\n\nprose.\n"
    _, plain_conflicts = _merge_file_texts(base, ours, theirs)
    check("plain git conflicts on two EOF appends", plain_conflicts > 0)
    merged, unresolved = safe_resolve(base, ours, theirs)
    check("the driver resolves the EOF case too", unresolved == 0)
    check("both EOF appends survive", "## Two" in merged and "## Three" in merged)

    # ---- 6. Concatenation is verbatim, asserted as an EQUALITY -----------
    # A literal `==` on the whole output, not substrings-and-ordering.
    #
    # This case used to be a substring+order check while its own comment
    # claimed it pinned the literal text. Review measured the gap: injecting a
    # stray line into every resolved hunk left the entire suite green. The
    # driver's whole safety argument is that a resolved hunk is *exactly*
    # `ours + theirs`, so a check that tolerates an extra, duplicated or
    # reordered line does not test the load-bearing property at all.
    base = "head\n\nTAIL\n"
    ours = "head\n\nOURS-1\nOURS-2\n\nTAIL\n"
    theirs = "head\n\nTHEIRS-1\nTHEIRS-2\n\nTAIL\n"
    merged, unresolved = safe_resolve(base, ours, theirs)
    expected = "head\n\nOURS-1\nOURS-2\n\nTHEIRS-1\nTHEIRS-2\n\nTAIL\n"
    check("resolved output is EXACTLY ours-then-theirs, byte for byte",
          unresolved == 0 and merged == expected,
          f"got {merged!r} want {expected!r}")

    # ---- 6b. A content line that LOOKS like an internal marker -----------
    # The internal merge runs at marker size 40, and `_frame` recognises a
    # marker by a 40-character run — which can also be content. Consumed as a
    # marker it terminated the hunk early and the line vanished, with the
    # driver reporting a clean resolve. Now `_frame` round-trips, so this
    # falls back to a plain conflict instead of losing a line.
    # Three characters x three positions, because the failure was
    # character- AND position-dependent: `>` in the theirs section and `<` in a
    # common region were dropped silently while `=` in the ours section
    # happened to raise. A single placement would have proved almost nothing —
    # the first version of this case put the run in the same place all three
    # times and only one of them went red under mutation.
    for ch in "<|=>":
        run = ch * 45
        for where, base_m, ours_m, theirs_m in (
            # inside the lines ONLY ours added -> the hunk's ours section
            ("the ours section",
             "head\n\nTAIL\n",
             f"head\n\nOURS-1\n{run}\nOURS-2\n\nTAIL\n",
             "head\n\nTHEIRS-1\n\nTAIL\n"),
            # inside the lines ONLY theirs added -> the hunk's theirs section
            ("the theirs section",
             "head\n\nTAIL\n",
             "head\n\nOURS-1\n\nTAIL\n",
             f"head\n\nTHEIRS-1\n{run}\nTHEIRS-2\n\nTAIL\n"),
            # present in all three -> unchanged context around the hunk
            ("a common region",
             f"head\n\n{run}\n\nTAIL\n",
             f"head\n\n{run}\n\nOURS-1\n\nTAIL\n",
             f"head\n\n{run}\n\nTHEIRS-1\n\nTAIL\n"),
        ):
            merged_m, unresolved_m = safe_resolve(base_m, ours_m, theirs_m)
            # Either the run survives exactly once, or the driver refused
            # (unresolved > 0) / could not frame it (-1). What is forbidden is
            # a CLEAN resolve that lost the line.
            ok = merged_m.count(run) == 1 or unresolved_m != 0
            check(f"a 45-char `{ch}` run in {where} is never silently dropped",
                  ok, f"unresolved={unresolved_m} kept={merged_m.count(run)}")

    # ---- 7. Prose containing conflict markers does not confuse it --------
    # `history.md` documents merge conflicts, so it contains these characters.
    # A 7-character parser would mis-frame here; this one does not.
    quoted = "head\n\n```\n<<<<<<< HEAD\nmine\n=======\nyours\n>>>>>>> other\n```\n\nTAIL\n"
    ours = quoted.replace("TAIL", "OURS-ENTRY\n\nTAIL")
    theirs = quoted.replace("TAIL", "THEIRS-ENTRY\n\nTAIL")
    merged, unresolved = safe_resolve(quoted, ours, theirs)
    check("prose containing 7-char conflict markers still resolves", unresolved == 0)
    check("the quoted markers are preserved untouched",
          merged.count("<<<<<<< HEAD") == 1 and merged.count(">>>>>>> other") == 1)
    check("both entries survive around the quoted block",
          "OURS-ENTRY" in merged and "THEIRS-ENTRY" in merged)

    # ---- 8. End to end, through git itself -------------------------------
    # Everything above calls `resolve()` directly, which proves the rule and
    # nothing about the WIRING. A driver that is never invoked passes every
    # test in this file. These cases build a throwaway repository, install
    # `.gitattributes` and the config entry exactly as this repo does, and run
    # a real `git merge`.
    _end_to_end()

    # ---- 8b. The throwaway repositories start no background maintenance ---
    # H28: a detached repack, writing into one of the repositories above while
    # its temporary directory was being deleted, failed this suite after every
    # check had passed. The fix is a setting, so a check holds it.
    _no_background_maintenance()

    # ---- 8c. H58: one file per entry, so there is nothing to resolve -----
    # The whole point of the entries directory, through real git, with the
    # driver deliberately absent — because the merge that decides whether CI
    # runs is the one GitHub performs, and GitHub has no driver.
    _entries_merge_cleanly()

    # ---- 9. Why `merge=union` was rejected, demonstrated -----------------
    # Same repository, same conflict, git's BUILT-IN union driver. It is the
    # obvious answer for an append-only file and it silently corrupts the
    # case above. Run here so the rejection is evidence rather than an
    # assertion in a docstring.
    _union_is_wrong()

    # ---- 9b. The shape check, in both directions -------------------------
    # `--check-shape` runs against a file that is correct today, so its FAILING
    # branch would otherwise never execute. These feed it the two historical
    # defects directly.
    good = _doc(["A", "B"], ["gap one"])
    check("shape: a correct file reports nothing", history_problems(good) == [])

    # The defect measured on `origin/main`: an insert anchored on the FIRST
    # occurrence of the phrase rather than the last, leaving a second column-0
    # heading in the middle of the file.
    decoy = good.replace("## B", f"{OPEN_ITEMS}\n\n- a stranded decoy\n\n## B", 1)
    check("shape: a first-match-anchored insert is caught",
          any("expected 1" in p for p in history_problems(decoy)))

    # The other half: an entry appended AFTER the gap list, which strands it.
    stranded = good + "\n## 2026-01-01 — appended in the wrong place\n\nprose.\n"
    check("shape: an entry after the gap list is caught",
          any("appear AFTER" in p for p in history_problems(stranded)))

    # Fenced quoting is legitimate and must not be reported. This file's own
    # N63 entry quotes a diff3 hunk containing exactly these lines, and a
    # fence-blind version reported five findings on the commit that added it.
    #
    # The heading inside the fence is INDENTED, which is the convention the
    # recipe-parity check below enforces and which that entry follows.
    quoted_doc = good.replace(
        "prose for A.",
        "prose for A.\n\n```\n<<<<<<< ours\n  " + OPEN_ITEMS + "\n>>>>>>> theirs\n```",
    )
    check("shape: a fenced example of the heading is not a finding",
          history_problems(quoted_doc) == [], str(history_problems(quoted_doc)))
    check("shape: `_unfenced` preserves line numbering",
          len(_unfenced(quoted_doc)) == len(quoted_doc.splitlines()))
    check("shape: fenced content really is blanked",
          "<<<<<<< ours" not in _unfenced(quoted_doc))

    # The fail-OPEN direction review found: an unterminated fence blanks the
    # tail, so a stranded entry below it became invisible. Caught without the
    # fence, silent with it — now the fence itself is the finding.
    blinded = good + "\n```\nan example nobody closed\n\n## 2026-01-01 — stranded\n\nprose.\n"
    check("shape: an unterminated fence is reported, not trusted",
          any("unterminated code fence" in p for p in history_problems(blinded)),
          str(history_problems(blinded)))
    check("shape: a balanced fence is not reported",
          not any("unterminated" in p for p in history_problems(quoted_doc)))

    # The RAW grep recipe CLAUDE.md tells people to run is not fence-aware, so
    # a column-0 heading inside a fence makes it report 2 while this check —
    # correctly — reports nothing. The two disagreeing is how a documented
    # habit turns into a false alarm and gets abandoned, so they are kept in
    # agreement. Measured on this branch: writing the N63 entry put the heading
    # at column 0 inside its diff3 example and moved the recipe's answer from
    # 1 to 2. It is indented now, and this is what would catch the next one.
    column0 = quoted_doc.replace("\n  " + OPEN_ITEMS, "\n" + OPEN_ITEMS)
    check("shape: a fenced heading at column 0 is reported against the grep recipe",
          any("grep recipe" in p for p in history_problems(column0)),
          str(history_problems(column0)))
    check("shape: indenting it inside the fence clears the finding",
          history_problems(quoted_doc) == [], str(history_problems(quoted_doc)))

    # H26: an entry heading one level too deep, the shape F45 (#1088) landed
    # in. Dated fixtures, because the undated `good` never exercises the rule.
    dated = _doc(["2026-09-10 — A", "2026-09-11 — B"], ["gap one"])
    check("shape: dated `## ` entries report nothing",
          history_problems(dated) == [], str(history_problems(dated)))
    nested = dated.replace("## 2026-09-11 — B", "### 2026-09-11 — B", 1)
    check("shape: a dated entry at `###` is caught, with its line",
          any("not at `## `" in p and "line 7:" in p
              for p in history_problems(nested)),
          str(history_problems(nested)))
    check("shape: a dated heading at `#` is caught too",
          any("not at `## `" in p for p in history_problems(
              dated.replace("## 2026-09-10 — A", "# 2026-09-10 — A", 1))))
    quoted_entry = dated.replace(
        "prose for 2026-09-10 — A.",
        "prose for 2026-09-10 — A.\n\n```\n### 2026-01-01 — quoted\n```")
    check("shape: a fenced dated heading is not a finding",
          history_problems(quoted_entry) == [], str(history_problems(quoted_entry)))
    subsection = dated.replace(
        "prose for 2026-09-10 — A.",
        "prose for 2026-09-10 — A.\n\n### What 2026-09-10 changed\n\nmore.")
    check("shape: an undated subsection mentioning a date is not a finding",
          history_problems(subsection) == [], str(history_problems(subsection)))

    # ---- 9c. H58: the FROZEN-file assertions, in both directions ---------
    # These two are the ones a correctly-placed old-style append would slip
    # past: it lands above the gap list, leaves one heading, is at `## `, and
    # closes its fences. Only the count and the pointer notice it.
    frozen_ok = (_doc([f"2026-01-{d:02d} — entry" for d in range(1, 4)],
                      ["gap one"])
                 + f"\n---\n\n{FROZEN_MARKER}\n")
    check("shape: a frozen file with the pointer and the right count passes",
          history_problems(frozen_ok, expect_entries=3) == [],
          str(history_problems(frozen_ok, expect_entries=3)))

    appended = frozen_ok.replace(
        OPEN_ITEMS,
        "## 2026-01-04 — appended the old way, in the right place\n\n"
        "prose.\n\n" + OPEN_ITEMS, 1)
    check("shape: an old-style append to the frozen file is caught",
          any("expected exactly 3" in p
              for p in history_problems(appended, expect_entries=3)),
          str(history_problems(appended, expect_entries=3)))
    # The point of pinning a count: this append satisfies every assertion that
    # existed before H58. It lands above the gap list, leaves one heading, sits
    # at `## ` and closes its fences. Nothing but the count notices it.
    check("shape: and that append passes every PRE-H58 assertion",
          history_problems(appended) == [],
          "the count is not the assertion that catches it")

    no_pointer = frozen_ok.replace(FROZEN_MARKER, "")
    check("shape: a frozen file that lost its pointer is caught",
          any("freeze pointer" in p
              for p in history_problems(no_pointer, expect_entries=3)),
          str(history_problems(no_pointer, expect_entries=3)))

    below = frozen_ok + "\n## 2026-01-04 — below the pointer\n\nprose.\n"
    check("shape: an entry below the freeze pointer is caught",
          any("below the freeze pointer" in p
              for p in history_problems(below, expect_entries=4)),
          str(history_problems(below, expect_entries=4)))
    # The counter the branch and its base are both measured with. Exercised
    # against the REAL function rather than a second implementation of it.
    check("shape: `dated_entry_count` counts `## ` dated entries",
          dated_entry_count(_doc(["2026-01-01 — A", "2026-01-02 — B"], ["g"])) == 2,
          str(dated_entry_count(_doc(["2026-01-01 — A", "2026-01-02 — B"], ["g"]))))
    check("shape: `dated_entry_count` ignores undated headings",
          dated_entry_count(_doc(["A", "B"], ["g"])) == 0)
    check("shape: `dated_entry_count` ignores a fenced dated heading",
          dated_entry_count("## 2026-01-01 — real\n\n```\n## 2026-01-02 — fenced\n```\n") == 1)

    # The line anchors: the guard on "every `history.md:NNNNN` reference still
    # resolves". The merge-base entry count cannot catch a line inserted near the
    # TOP — no entry count changes and every reference below it shifts — so
    # this is the assertion that covers the direction the freeze promises, and
    # the third case below is what shows the count does not cover it.
    anchors = {3: ("#537", "## 2026-01-01 — entry")}
    check("shape: a file whose pinned anchor still matches passes",
          history_problems(frozen_ok, expect_entries=3, anchors=anchors) == [],
          str(history_problems(frozen_ok, expect_entries=3, anchors=anchors)))
    shifted = "a line inserted at the top\n" + frozen_ok
    check("shape: a line inserted ABOVE a pinned anchor is caught",
          any("no longer starts with what #537 cites" in p
              for p in history_problems(shifted, expect_entries=3, anchors=anchors)),
          str(history_problems(shifted, expect_entries=3, anchors=anchors)))
    check("shape: and the pinned entry count alone does NOT catch it",
          history_problems(shifted, expect_entries=3) == [],
          "the count is not what protects a line reference")

    check("shape: the freeze assertions are OFF without `expect_entries`",
          not any("freeze pointer" in p or "frozen 2026-12-29" in p
                  for p in history_problems(good)))

    # ---- 9d. H58: the per-entry-file assertions, in both directions ------
    entry_name = "2026-12-29-h58-new-entries-move-to-a-directory.md"
    entry_ok = ("## 2026-12-29 — H58 (#1306): what changed\n\n"
                "prose.\n\n### a subsection\n\nmore prose.\n")
    check("entry: a correct entry file reports nothing",
          entry_problems(entry_name, entry_ok) == [],
          str(entry_problems(entry_name, entry_ok)))
    check("entry: a two-ticket filename is accepted",
          entry_problems("2026-11-26-n581-n582-ios-27-launch-crash.md",
                         "## 2026-11-26 — N581 + N582: x\n\nprose.\n") == [])

    for bad_name, why in (
        ("h58-new-entries.md", "no date"),
        ("2026-12-29-new-entries.md", "no ticket id"),
        ("2026-12-29-H58-new-entries.md", "uppercase ticket id"),
        ("2026-12-29-h58.md", "no slug"),
        ("29-12-2026-h58-new-entries.md", "not an ISO date"),
    ):
        check(f"entry: a filename with {why} is caught",
              any("does not match" in p
                  for p in entry_problems(bad_name, entry_ok)),
              str(entry_problems(bad_name, entry_ok)))

    check("entry: a heading date that disagrees with the filename is caught",
          any("but the filename says" in p for p in entry_problems(
              "2026-12-30-h58-new-entries.md", entry_ok)),
          str(entry_problems("2026-12-30-h58-new-entries.md", entry_ok)))
    check("entry: a file with no dated heading is caught",
          any("no `## YYYY-MM-DD" in p
              for p in entry_problems(entry_name, "just prose.\n")))
    check("entry: two entries in one file are caught",
          any("expected 1" in p for p in entry_problems(
              entry_name, entry_ok + "\n## 2026-12-29 — a second one\n\nx.\n")))
    check("entry: a dated heading at `###` is caught",
          any("not at `## `" in p for p in entry_problems(
              entry_name, entry_ok.replace("## 2026-12-29", "### 2026-12-29", 1))))
    check("entry: an unterminated fence is caught",
          any("unterminated code fence" in p for p in entry_problems(
              entry_name, entry_ok + "\n```\nnobody closed this\n")))
    check("entry: a second gap list is caught",
          any("exists exactly once" in p for p in entry_problems(
              entry_name, entry_ok + f"\n{OPEN_ITEMS}\n\n- a gap\n")))
    check("entry: committed conflict markers are caught",
          any("conflict markers committed" in p for p in entry_problems(
              entry_name, entry_ok + "\n<<<<<<< HEAD\nmine\n=======\nyours\n"
              ">>>>>>> other\n")))
    check("entry: a fenced example of a marker is NOT a finding",
          entry_problems(entry_name, entry_ok
                         + "\n```\n<<<<<<< HEAD\nmine\n>>>>>>> other\n```\n") == [],
          str(entry_problems(entry_name, entry_ok
                             + "\n```\n<<<<<<< HEAD\nmine\n>>>>>>> other\n```\n")))

    # ---- 9e. H58: the DIRECTORY-level assertions -------------------------
    good_dir = ["README.md", entry_name]
    check("entries dir: a README plus one entry reports nothing",
          entries_problems(good_dir) == [], str(entries_problems(good_dir)))
    check("entries dir: a directory with no entry in it is caught",
          any("holds no entry files" in p
              for p in entries_problems(["README.md"])),
          "every per-entry assertion is vacuous against an empty directory")
    check("entries dir: a missing README is caught",
          any("README.md is missing" in p
              for p in entries_problems([entry_name])))
    check("entries dir: a stray non-`.md` path is caught",
          any("non-`.md` path" in p
              for p in entries_problems(good_dir + ["notes.txt"])))
    check("entries dir: a dotfile is not a stray",
          entries_problems(good_dir + [".gitkeep"]) == [])

    # ---- 10. The apparatus can fail --------------------------------------
    # CLAUDE.md's rule: check that a check can go red. Every case above would
    # pass on a driver that always concatenated, EXCEPT the refusals — so the
    # refusals are the load-bearing half, and this proves the harness reports
    # a genuine failure rather than only ever printing `ok`.
    print("\n  -- negative control: the next line is EXPECTED to say FAIL --")
    sentinel = "negative control (a FAIL here is correct)"
    before = len(FAILURES)
    check(sentinel, False, "deliberate")
    recorded = len(FAILURES) == before + 1
    FAILURES.remove(sentinel)
    check("the harness recorded that failure", recorded)
    print()

    # ---- 11. H61: the frozen scenarios file and its directory ------------
    frozen = f"# Scenarios\n\n## One\n\n- a\n\n{FROZEN_SCENARIOS_MARKER}\n"
    check("scenarios: the frozen file passes", scenarios_problems(frozen, 1) == [],
          str(scenarios_problems(frozen, 1)))
    check("scenarios: a correction in place passes",
          scenarios_problems(frozen.replace("- a", "- a, corrected"), 1) == [])
    check("scenarios: a removed section passes",
          scenarios_problems(frozen.replace("## One\n\n- a\n\n", ""), 1) == [])
    check("scenarios: a section added above the pointer is caught",
          any("merge base" in p for p in scenarios_problems(
              frozen.replace("## One", "## New\n\n- b\n\n## One"), 1)))
    check("scenarios: text appended below the pointer is caught, with no merge base",
          any("below the freeze pointer" in p
              for p in scenarios_problems(frozen + "\n- b\n", None)))
    check("scenarios: a lost pointer is caught",
          any("freeze pointer" in p for p in scenarios_problems("## One\n", 1)))

    good_name, good_text = "2026-12-30-h61-x.md", "## Feature (H61)\n\n- a\n"
    check("scenario file: a correct one passes", scenario_problems(good_name, good_text) == [])
    for label, name, text, needle in (
        ("a bad name", "recap.md", good_text, "does not match"),
        ("an impossible date", "2026-13-01-h61-x.md", good_text, "calendar date"),
        ("no heading", good_name, "- a\n", "does not open with"),
        ("an open fence", good_name, good_text + "```\n", "unterminated"),
        ("conflict markers", good_name, good_text + "<<<<<<< x\n", "conflict markers"),
    ):
        check(f"scenario file: {label} is caught",
              any(needle in p for p in scenario_problems(name, text)))
    _scenarios_merge_cleanly()

    print()
    if FAILURES:
        print(f"{len(FAILURES)} failure(s): " + ", ".join(FAILURES))
        return 1
    print("all cases pass")
    return 0


class _Repo:
    """A throwaway git repository, so the wiring is tested and not just the rule."""

    def __init__(self, tmp: str, driver_attr: str) -> None:
        self.dir = Path(tmp)
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Append Only Test")
        self.git("config", f"merge.{DRIVER_NAME}.name", "test")
        self.git("config", f"merge.{DRIVER_NAME}.driver",
                 f'python3 "{Path(__file__).resolve()}" %O %A %B %L %P %X %S %Y')
        (self.dir / ".gitattributes").write_text(f"doc.md {driver_attr}\n")

    # Every call turns git's automatic maintenance off (H28). `git commit` and
    # `git merge` end by starting `git maintenance run --auto --detach`, and on
    # git 2.55 its default strategy repacks once the loose-object sample reads
    # as more than 256, which two objects sharing the `17` prefix are enough
    # for. The repack runs in a detached child after git has returned, so it
    # writes into `objects/pack/` while `TemporaryDirectory` is deleting the
    # repository, and cleanup fails with "Directory not empty" after every
    # check has passed. A throwaway repository never needs maintenance.
    # `gc.auto=0` covers a git old enough to run `gc --auto` instead.
    NO_MAINTENANCE = ("-c", "maintenance.auto=false", "-c", "gc.auto=0")

    def git(self, *args: str,
            env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(["git", *self.NO_MAINTENANCE, *args], cwd=self.dir,
                              capture_output=True, text=True, env=env)

    def commit(self, text: str, message: str) -> None:
        (self.dir / "doc.md").write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def doc(self) -> str:
        return (self.dir / "doc.md").read_text(encoding="utf-8")

    def write(self, rel: str, text: str, message: str) -> None:
        """Commit any path, for the H58 entries-directory case."""
        path = self.dir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def route(self, rel: str) -> None:
        """Add a real `merge=append-only` attribute for `rel`.

        Without this a fixture's `.gitattributes` names only `doc.md`, so
        `no_driver` takes away a driver the fixture was never going to call
        and the case proves nothing about the driver's presence.
        """
        attrs = self.dir / ".gitattributes"
        attrs.write_text(attrs.read_text() + f"{rel} merge={DRIVER_NAME}\n")

    def no_driver(self) -> None:
        """Remove the driver registration, modelling GitHub.

        `.git/config` is not versioned, so the server-side merge that builds
        `refs/pull/N/merge` has no driver to call. A case that claims to
        measure the GitHub-side outcome has to take it away.
        """
        self.git("config", "--unset", f"merge.{DRIVER_NAME}.driver")
        self.git("config", "--unset", f"merge.{DRIVER_NAME}.name")


def _two_branch_repo(tmp: str, driver_attr: str, base: str,
                     ours: str, theirs: str) -> tuple[_Repo, int]:
    """Build base -> two branches -> merge `theirs` into `ours`. Returns exit code."""
    repo = _Repo(tmp, driver_attr)
    repo.commit(base, "base")
    repo.git("checkout", "-q", "-b", "theirs")
    repo.commit(theirs, "theirs")
    repo.git("checkout", "-q", "main")
    repo.commit(ours, "ours")
    result = repo.git("merge", "--no-edit", "theirs")
    return repo, result.returncode


def _end_to_end() -> None:
    base = _doc(["A"], ["gap one"])
    ours = _doc(["A", "B"], ["gap one"])
    theirs = _doc(["A", "C"], ["gap one"])

    with tempfile.TemporaryDirectory() as tmp:
        repo, code = _two_branch_repo(tmp, f"merge={DRIVER_NAME}", base, ours, theirs)
        text = repo.doc()
        check("end to end: `git merge` succeeds through the driver", code == 0)
        check("end to end: both entries are in the working tree",
              "## B" in text and "## C" in text)
        check("end to end: `## Open items` is still last",
              _last_h2(text).startswith("## Open items"))
        check("end to end: nothing is left unmerged",
              repo.git("diff", "--name-only", "--diff-filter=U").stdout.strip() == "")

    # And the refusal, through git, on the same repository shape.
    same = _doc(["A", "B"], ["gap one"])
    with tempfile.TemporaryDirectory() as tmp:
        repo, code = _two_branch_repo(
            tmp, f"merge={DRIVER_NAME}", same,
            same.replace("prose for B.", "prose for B, corrected by us."),
            same.replace("prose for B.", "prose for B, corrected by them."),
        )
        text = repo.doc()
        check("end to end: a same-entry edit STOPS the merge", code != 0)
        check("end to end: the file is left with conflict markers",
              "<<<<<<<" in text and ">>>>>>>" in text)
        check("end to end: git reports the path as unmerged",
              "doc.md" in repo.git("diff", "--name-only", "--diff-filter=U").stdout)

    # A driver that is never invoked would pass case 1 by accident, because
    # git's own merge is smart enough to conflict-and-stop. Prove the driver
    # is what resolved it: with NO attribute, the identical merge fails.
    with tempfile.TemporaryDirectory() as tmp:
        repo, code = _two_branch_repo(tmp, "text", base, ours, theirs)
        check("end to end: WITHOUT the attribute the same merge conflicts",
              code != 0, "the driver is not what resolved case 1")

    # An install interrupted between two `git config` calls must not be worse
    # than no install. `.name` without `.driver` makes git REFUSE the merge
    # (`fatal: … lacks command line`, exit 128) — no merge of that path is
    # possible at all. `install()` therefore writes `.driver` first, and this
    # asserts the property that makes that safe.
    with tempfile.TemporaryDirectory() as tmp:
        repo = _Repo(tmp, f"merge={DRIVER_NAME}")
        repo.git("config", "--unset", f"merge.{DRIVER_NAME}.name")
        repo.commit(base, "base")
        repo.git("checkout", "-q", "-b", "theirs")
        repo.commit(theirs, "theirs")
        repo.git("checkout", "-q", "main")
        repo.commit(ours, "ours")
        code = repo.git("merge", "--no-edit", "theirs").returncode
        check("end to end: `.driver` without `.name` still works", code == 0)
        check("end to end: and it still keeps both entries",
              "## B" in repo.doc() and "## C" in repo.doc())


def _entries_merge_cleanly() -> None:
    """H58's central claim, measured through real git rather than argued.

    Two branches off ONE base, one entry file each, merged SEQUENTIALLY into
    `main` — which is how this repo lands work, and the second merge is the one
    that used to go `CONFLICTING`. The merge driver is explicitly REMOVED from
    `.git/config` first (`no_driver`), because the thing being claimed is about
    the merge GitHub performs, and GitHub has no driver.

    The control is the same two entries appended to one shared document, same
    repository shape, same absent driver: that is the state H58 replaced, and
    it has to still conflict or this case proves nothing about the change.
    """
    a_name = f"{ENTRIES}/2026-12-29-h58-branch-a.md"
    b_name = f"{ENTRIES}/2026-12-30-n999-branch-b.md"
    a_text = "## 2026-12-29 — H58 (#1306): branch A's entry\n\nprose A.\n"
    b_text = "## 2026-12-30 — N999 (#1307): branch B's entry\n\nprose B.\n"
    base_doc = _doc(["2026-01-01 — A"], ["gap one"])

    with tempfile.TemporaryDirectory() as tmp:
        repo = _Repo(tmp, "text")
        repo.route(HISTORY)
        repo.no_driver()
        repo.write(HISTORY, base_doc, "base")
        repo.git("checkout", "-q", "-b", "branch-a")
        repo.write(a_name, a_text, "branch a entry")
        repo.git("checkout", "-q", "main")
        repo.git("checkout", "-q", "-b", "branch-b")
        repo.write(b_name, b_text, "branch b entry")
        repo.git("checkout", "-q", "main")

        first = repo.git("merge", "--no-edit", "branch-a")
        check("entries: the first branch merges", first.returncode == 0,
              first.stderr.strip()[:200])

        # branch-b is NOT rebased. This is the merge that was CONFLICTING.
        second = repo.git("merge", "--no-edit", "branch-b")
        check("entries: the second branch merges with NO rebase and NO driver",
              second.returncode == 0, second.stderr.strip()[:200])
        check("entries: git reports nothing unmerged",
              repo.git("diff", "--name-only", "--diff-filter=U").stdout.strip() == "")
        check("entries: both entry files survive",
              (repo.dir / a_name).exists() and (repo.dir / b_name).exists())
        check("entries: with their contents intact",
              (repo.dir / a_name).read_text() == a_text
              and (repo.dir / b_name).read_text() == b_text)
        check("entries: and the frozen document is untouched",
              (repo.dir / HISTORY).read_text() == base_doc)
        check("entries: both files pass the per-entry shape check",
              entry_problems(Path(a_name).name, a_text) == []
              and entry_problems(Path(b_name).name, b_text) == [],
              str(entry_problems(Path(a_name).name, a_text)
                  + entry_problems(Path(b_name).name, b_text)))

    # The control: the SAME two entries, appended to one shared document.
    # `route` puts the real `merge=append-only` attribute on it, so `no_driver`
    # is load-bearing here rather than decorative — review caught that an
    # earlier version of this case took away a driver the fixture never used.
    for registered in (False, True):
      with tempfile.TemporaryDirectory() as tmp:
        repo = _Repo(tmp, "text")
        repo.route(HISTORY)
        if not registered:
            repo.no_driver()
        repo.write(HISTORY, base_doc, "base")
        repo.git("checkout", "-q", "-b", "branch-a")
        repo.write(HISTORY, _doc(["2026-01-01 — A", "2026-12-29 — H58"],
                                 ["gap one"]), "branch a entry")
        repo.git("checkout", "-q", "main")
        repo.git("checkout", "-q", "-b", "branch-b")
        repo.write(HISTORY, _doc(["2026-01-01 — A", "2026-12-30 — N999"],
                                 ["gap one"]), "branch b entry")
        repo.git("checkout", "-q", "main")
        repo.git("merge", "--no-edit", "branch-a")
        second = repo.git("merge", "--no-edit", "branch-b")
        if registered:
            # H18's statement, as its other half: the SAME merge that GitHub
            # refuses succeeds locally, purely because `.git/config` has the
            # driver. Nothing in the repository differs between these two legs.
            check("entries control: WITH the driver registered, it resolves",
                  second.returncode == 0, second.stderr.strip()[:200])
            check("entries control: and keeps both entries",
                  "2026-12-29 — H58" in (repo.dir / HISTORY).read_text()
                  and "2026-12-30 — N999" in (repo.dir / HISTORY).read_text())
        else:
            check("entries control: appending to one file still conflicts",
                  second.returncode != 0,
                  "the control does not reproduce the defect H58 removed")
            check("entries control: and git leaves the path unmerged",
                  HISTORY in repo.git("diff", "--name-only",
                                      "--diff-filter=U").stdout)


def _scenarios_merge_cleanly() -> None:
    """Two branches each adding scenarios, merged as GitHub merges: no driver."""
    a_name = f"{SCENARIO_FILES}/2026-12-30-n1-a.md"
    b_name = f"{SCENARIO_FILES}/2026-12-30-n2-b.md"
    with tempfile.TemporaryDirectory() as tmp:
        repo = _Repo(tmp, "text")
        repo.no_driver()
        repo.write("doc.md", "## One\n", "base")
        for branch, name in (("branch-a", a_name), ("branch-b", b_name)):
            repo.git("checkout", "-q", "-b", branch, "main")
            repo.write(name, f"## {branch}\n", branch)
        repo.git("checkout", "-q", "main")
        first = repo.git("merge", "--no-edit", "branch-a")
        second = repo.git("merge", "--no-edit", "branch-b")
        check("scenarios: two branches adding one merge with no rebase",
              first.returncode == 0 and second.returncode == 0, second.stderr.strip()[:200])
        check("scenarios: and both files survive",
              (repo.dir / a_name).exists() and (repo.dir / b_name).exists())


def _union_is_wrong() -> None:
    """`merge=union` on the case the driver refuses. This is the rejection."""
    same = _doc(["A", "B"], ["gap one"])
    ours = same.replace("prose for B.", "prose for B, corrected by us.")
    theirs = same.replace("prose for B.", "prose for B, corrected by them.")

    with tempfile.TemporaryDirectory() as tmp:
        repo, code = _two_branch_repo(tmp, "merge=union", same, ours, theirs)
        text = repo.doc()
        check("rejected `merge=union`: it merges SILENTLY where it should stop",
              code == 0, "union stopped; the rejection needs re-examining")
        check("rejected `merge=union`: the entry now states both things at once",
              "corrected by us." in text and "corrected by them." in text)
        check("rejected `merge=union`: and nothing marks it",
              "<<<<<<<" not in text)

    # The worse half: one side DELETES a resolved gap, the other rewords it.
    # Union keeps the reworded line, so the deletion is reverted with no
    # marker — a gap the log said was closed is open again and nobody looked.
    base = _doc(["A"], ["gap one", "gap two"])
    ours = _doc(["A"], ["gap two"])
    theirs = _doc(["A"], ["gap one, still open and now explained", "gap two"])
    with tempfile.TemporaryDirectory() as tmp:
        repo, code = _two_branch_repo(tmp, "merge=union", base, ours, theirs)
        text = repo.doc()
        check("rejected `merge=union`: a delete-vs-edit also merges silently",
              code == 0)
        check("rejected `merge=union`: the deletion is silently reverted",
              "gap one, still open" in text and "<<<<<<<" not in text)

    # The same two cases through this driver, for contrast, are cases 2 and 3
    # above: both refuse.


def _no_background_maintenance() -> None:
    """A traced commit in a throwaway repository starts no maintenance."""
    traced = {**os.environ, "GIT_TRACE": "1"}
    with tempfile.TemporaryDirectory() as tmp:
        repo = _Repo(tmp, "text")
        (repo.dir / "doc.md").write_text("base\n", encoding="utf-8")
        repo.git("add", "-A")
        trace = repo.git("commit", "-q", "-m", "traced", env=traced).stderr
        check("throwaway repos: a commit starts no background maintenance",
              "maintenance run" not in trace and "gc --auto" not in trace)

        # The control, so the check above cannot pass by reading a trace that
        # never shows maintenance: the same commit with it switched back on.
        # `--no-detach` keeps it in the foreground, so the control cannot
        # cause the race it is checking for.
        (repo.dir / "doc.md").write_text("changed\n", encoding="utf-8")
        repo.git("add", "-A")
        control = subprocess.run(
            ["git", "-c", "maintenance.auto=true", "-c", "gc.auto=6700",
             "-c", "maintenance.autoDetach=false", "commit", "-q", "-m", "control"],
            cwd=repo.dir, capture_output=True, text=True, env=traced).stderr
        check("throwaway repos: with maintenance on, the same trace shows it",
              "maintenance run" in control, "the trace cannot show maintenance here")


def _merge_file_texts(base: str, ours: str, theirs: str) -> tuple[str, int]:
    """Plain `git merge-file`, for showing what happens WITHOUT the driver."""
    with tempfile.TemporaryDirectory() as tmp:
        p = {}
        for name, text in (("base", base), ("ours", ours), ("theirs", theirs)):
            f = Path(tmp) / name
            f.write_text(text, encoding="utf-8")
            p[name] = str(f)
        return _merge_file(p["ours"], p["base"], p["theirs"], 7,
                           ("ours", "base", "theirs"))


def _last_h2(text: str) -> str:
    return next((l for l in reversed(text.splitlines()) if l.startswith("## ")), "")


def _git(*args: str) -> str | None:
    proc = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    return proc.stdout if proc.returncode == 0 else None


# ---------------------------------------------------------------------------
# The shape check. Separate concern from the driver, deliberately in the same
# file, because it asserts the invariant the driver is required to preserve.
# ---------------------------------------------------------------------------

HISTORY = "docs/decisions/history.md"
ENTRIES = "docs/decisions/entries"
SCENARIOS = "docs/testing/functional-scenarios.md"
SCENARIO_FILES = "docs/testing/scenarios"
OPEN_ITEMS = "## Open items / known gaps as of this entry"

# Every entry opens `## YYYY-MM-DD — …`. The date is what marks it as an entry
# rather than a subsection, so a date straight after the hashes at any other
# level is an entry at the wrong depth (H26).
DATED_HEADING = re.compile(r"^(#+) \d{4}-\d{2}-\d{2}\b")

# ---- H61: the same freeze for the scenarios document ----------------------
#
# `functional-scenarios.md` takes no new sections; they are one file each under
# `SCENARIO_FILES`, named like history entries. Unlike `history.md` it is still
# EDITED: a scenario that no longer matches the app is corrected or removed
# where it is. So the check is "nothing added", not "nothing changed": no more
# `## ` sections than at the merge base, and nothing below the pointer.
FROZEN_SCENARIOS_MARKER = (
    "**This file takes no new sections.** New scenarios go in "
    "[`scenarios/`](scenarios/), one file per change."
)

# Files `.gitattributes` must route through this driver. Kept here so a rename
# of either side fails rather than silently orphaning the attribute — the same
# floor `check-verify-chain.py` puts on a `verify` link.
#
# Both stay listed after their freezes (H58, H61). The attribute costs nothing
# on a file nobody appends to, and if a branch cut before the freeze appends to
# it anyway, the driver is the behaviour we want on its rebase.
ATTRIBUTED = (HISTORY, SCENARIOS)

# ---- H58: the freeze, and the directory that replaced the append -----------
#
# `history.md` is frozen as of 2026-12-29 (H58, #1306). New entries are one
# file each under `ENTRIES`, so two branches writing entries touch two
# different paths and there is no shared anchor to conflict on. The driver
# above is what resolved that conflict locally; GitHub never could, because
# `.git/config` is not versioned (H18, #983).
#
# This line must be present in `history.md`, exactly once, and no entry may
# appear below it. It is the only edit the freeze permits, and it is at the
# BOTTOM rather than the top for one measured reason: an insertion at the top
# shifts every line, and `history.md:NNNNN` references in the closed-issue
# corpus (e.g. #537's `history.md:17866-17899`) must keep resolving.
FROZEN_MARKER = (
    "**This file is frozen.** New entries live in [`entries/`](entries/), "
    "one file per entry."
)

# How many `## YYYY-MM-DD …` entry headings `history.md` is allowed to have:
# exactly as many as it has at the MERGE BASE with `origin/main`. Not a pinned
# constant, and that was learned the hard way on this branch.
#
# The first version pinned the number (`FROZEN_ENTRY_COUNT = 707`). It worked,
# and it recreated the exact tax this change exists to delete: `main` appended
# to `history.md` three times while the branch was in flight, and each time the
# branch had to be rebased AND the constant edited by hand. A conflict at least
# resolves itself through the driver; a stale constant needs a human. A check
# whose upkeep is one manual edit per concurrent merge is the H18 cost wearing
# a different hat.
#
# The merge base answers the real question — "did THIS BRANCH add an entry to
# the frozen file?" — and answers it without maintenance. It is also the
# pattern this repo already uses, twice, for the same shape of question:
# `check-tasks-integrity.py` and `check-migration-versions.py`. The reasoning
# for comparing against the merge base rather than `origin/main`'s TIP is
# written out in `check-tasks-integrity.py`'s `baseline_ref` and applies here
# unchanged: a branch that is merely BEHIND has not added anything, and the tip
# comparison would fail it for a condition structurally incapable of harm.
#
# Two limits, stated rather than implied:
#
#   * On a push to `main` the merge base IS `HEAD`, so the comparison is
#     vacuous. Same blind spot both sibling checks carry and accept; the line
#     anchors below are not blind to it.
#   * If the merge base cannot be read at all — no `origin/main`, a shallow
#     clone, no `git` — the count is NOT CHECKED, and `check_shape` says so in
#     its own summary line rather than printing an unqualified pass. Absence of
#     a finding is not a finding of absence.

# Line anchors cited by closed issues# Line anchors cited by closed issues, pinned so that "every `history.md:NNNNN`
# reference still resolves" is a CHECK rather than a sentence in a PR body.
#
# The merge-base entry count catches an entry APPENDED to the frozen file, but
# cannot
# catch the worse edit: a line INSERTED near the top, which shifts every
# reference below it and changes no entry count at all. These two are the
# cheapest possible guard on the actual promise, and they fail with the issue
# number that would break.
FROZEN_LINE_ANCHORS = {
    17866: ("#537", "## 2026-08-09 — Dependency drift finally detonated:"),
    55733: ("#869", "   version) this session could not reproduce statically."),
}

# `YYYY-MM-DD-<ticket-id>[-<ticket-id>…]-<slug>.md`.
#
# The date first, so a plain glob sorts chronologically; the ticket id next, so
# `ls` answers "which entry is this" without opening anything. Lowercase
# throughout, because a case-insensitive filesystem (this repo's own) would let
# `H58` and `h58` be the same file on one machine and two on CI.
ENTRY_FILENAME = re.compile(
    r"^(?P<date>\d{4}-\d{2}-\d{2})"
    r"-(?P<ids>[a-z]\d+(?:-[a-z]\d+)*)"
    r"-(?P<slug>[a-z0-9][a-z0-9-]*)\.md$"
)

# The one file in `ENTRIES` that is not an entry. Named explicitly rather than
# pattern-matched, so a second non-entry file has to be argued for here.
ENTRY_EXEMPT = ("README.md",)


def _unfenced(text: str) -> list[str]:
    """Lines outside fenced code blocks; fenced lines become `""`.

    Blanked rather than dropped so every index is still the real line number —
    an off-by-N in a message that says "line 16331" is worse than useless.

    Deliberately simple: a ``` or ~~~ at the start of a line toggles the fence.
    That is what this corpus uses. Indented fences inside list items are not
    handled, and if one ever matters the fix is to teach this function, not to
    weaken a caller.

    **An UNTERMINATED fence blanks everything after it, and that direction
    fails open** — a stranded `## ` entry below an unbalanced fence would go
    unreported, which is the one invariant this whole change exists to protect.
    Measured in review: the identical defect is caught without the fence and
    invisible with it. So `unterminated_fence` reports the condition and
    `check_shape` treats it as a finding rather than trusting a blanked tail.
    """
    return _unfenced_scan(text)[0]


def unterminated_fence(text: str) -> int | None:
    """Line number of an unclosed code fence, or None. See `_unfenced`."""
    return _unfenced_scan(text)[1]


def _unfenced_scan(text: str) -> tuple[list[str], int | None]:
    out: list[str] = []
    fence: str | None = None
    opened_at: int | None = None
    for i, line in enumerate(text.splitlines()):
        opener = line.startswith("```") or line.startswith("~~~")
        if fence is None:
            if opener:
                fence, opened_at = line[:3], i + 1
                out.append("")
                continue
            out.append(line)
        else:
            out.append("")
            if line.startswith(fence):
                fence, opened_at = None, None
    return out, opened_at


def dated_entry_count(text: str) -> int:
    """How many `## YYYY-MM-DD …` entries a history document holds.

    Pure, and shared by `history_problems` and the merge-base baseline, so the
    branch and its base are counted by the SAME function. Two copies of this
    arithmetic would compare a document against a reimplementation of its own
    counter, which is the "true by construction" shape CLAUDE.md warns about.
    """
    return sum(1 for l in _unfenced(text) if DATED_HEADING.match(l))


def history_problems(text: str, expect_entries: int | None = None,
                     anchors: dict[int, tuple[str, str]] | None = None) -> list[str]:
    """The structural assertions on `history.md`, as a pure function.

    Separated from `check_shape` so `--self-test` can feed it the historical
    defect — a first-match-anchored insert — rather than only ever seeing a
    file that happens to be correct today. A check only ever run against a
    passing input is one whose failing branch nobody has executed.

    **After H58 every assertion here is about a FROZEN file, and three of them
    changed meaning rather than going away.** They were written to protect an
    append: "find the last `## Open items` heading, insert above it, then
    confirm there is still exactly one of them". Nothing appends here now, so
    the same three assertions are a tripwire for an append that should not have
    happened at all. They cost nothing to keep and they catch exactly the slip
    a session reading the old rule — or a stale copy of CLAUDE.md — would make.

    `anchors` is `FROZEN_LINE_ANCHORS` for the real file, and a small
    fixture's own anchors under `--self-test`, so that assertion is exercised
    in both directions rather than only against a file that happens to be
    correct today. It is a parameter and not a module lookup for that reason.

    `expect_entries` is how many entries the file is allowed to hold — the
    merge base's own count for the real file, see the comment on
    `dated_entry_count`. Passing it switches on the two assertions only the frozen file
    can carry: the freeze pointer, and the count. `None` leaves them off, which
    is what the synthetic fixtures need (miniature documents with neither) and
    what makes the "this append passes every pre-H58 assertion" case in
    `--self-test` expressible at all. It is a count rather than a flag so the
    fixtures do not have to monkey-patch a module global to exercise it.
    """
    problems: list[str] = []
    lines = _unfenced(text)

    # Report this FIRST and keep going. Everything below reads a tail that an
    # unterminated fence has blanked, so the findings under it are unreliable
    # rather than absent — and silence here is the fail-open case.
    opened_at = unterminated_fence(text)
    if opened_at is not None:
        problems.append(
            f"{HISTORY}: unterminated code fence opened at line {opened_at}.\n"
            "    Everything after it is invisible to the checks below, so a "
            "stranded entry there would go unreported."
        )

    # H58: the freeze itself. Reported BEFORE the early return below, because
    # an appended entry is exactly the input that trips that return.
    dated = [i for i, l in enumerate(lines) if DATED_HEADING.match(l)]
    if anchors:
        raw_lines = text.splitlines()
        for lineno, (issue, prefix) in sorted(anchors.items()):
            actual = raw_lines[lineno - 1] if lineno <= len(raw_lines) else ""
            if not actual.startswith(prefix):
                problems.append(
                    f"{HISTORY}:{lineno} no longer starts with what {issue} "
                    f"cites.\n    expected: {prefix[:60]}\n"
                    f"    found:    {actual[:60]}\n"
                    "    A line was inserted or removed above it, so every "
                    f"`history.md:NNNNN` reference below line {lineno} in the "
                    "issue corpus now points somewhere else. The freeze exists "
                    "to make that impossible; append the pointer at the BOTTOM."
                )

    if expect_entries is not None:
        marker = [i for i, l in enumerate(lines) if l.strip() == FROZEN_MARKER]
        if len(marker) != 1:
            problems.append(
                f"{HISTORY}: {len(marker)} lines carry the freeze pointer, "
                "expected 1.\n"
                "    The pointer is the one edit the freeze permits, and it is "
                "what tells a reader new entries live in "
                f"`{ENTRIES}/`. Restore it at the BOTTOM of the file — an "
                "insertion at the top shifts every `history.md:NNNNN` "
                "reference in the issue corpus."
            )
        elif any(i > marker[0] for i in dated):
            below = [i + 1 for i in dated if i > marker[0]]
            problems.append(
                f"{HISTORY}: {len(below)} dated entry heading(s) below the "
                f"freeze pointer (first at line {below[0]}).\n"
                f"    This file is frozen; the entry belongs in `{ENTRIES}/` "
                "as its own file."
            )
        if len(dated) != expect_entries:
            problems.append(
                f"{HISTORY}: {len(dated)} dated entry headings, expected "
                f"exactly {expect_entries}, the count at the merge base with "
                "origin/main (frozen 2026-12-29, H58).\n"
                f"    {'An entry was added here' if len(dated) > expect_entries else 'An entry went missing'}"
                f". New entries are one file each under `{ENTRIES}/`; nothing "
                "is appended to this file. Every other assertion in this "
                "check passes on a correctly-placed old-style append, which is "
                "why this count is pinned."
            )

    # The recipe `CLAUDE.md` tells people to run is a RAW grep:
    #
    #   grep -c '^## Open items / known gaps as of this entry'   # must be 1
    #
    # It counts column-0 matches anywhere, fences included. This check is
    # fence-aware, so the two can disagree — and if they do, the documented
    # recipe starts reporting a defect that is not there, which is how a habit
    # gets abandoned. Keep them in agreement: indent the heading inside a
    # fenced example, as this file's own N63 entry does.
    raw = [i for i, l in enumerate(text.splitlines()) if l == OPEN_ITEMS]
    if len(raw) != 1:
        problems.append(
            f"{HISTORY}: {len(raw)} column-0 `{OPEN_ITEMS}` lines counting "
            "fenced examples, so the grep recipe in CLAUDE.md would report "
            f"{len(raw)} rather than 1.\n"
            f"    Lines: {', '.join(str(i + 1) for i in raw[:5])}. If one is an "
            "example inside a code fence, indent it by two spaces."
        )

    # An entry heading at `###` parses as a SUBSECTION of the entry above it,
    # so an outline files its content under a different ticket. F45 (#1088)
    # landed that way under N167, and a scan of the file found fifteen more —
    # none a genuine dated subsection, so this costs nothing to enforce.
    misleveled = [i for i, l in enumerate(lines)
                  if (m := DATED_HEADING.match(l)) and len(m.group(1)) != 2]
    if misleveled:
        problems.append(
            f"{HISTORY}: {len(misleveled)} dated entry heading(s) not at `## ` "
            f"(first at line {misleveled[0] + 1}: {lines[misleveled[0]][:70]}).\n"
            f"    Lines: {', '.join(str(i + 1) for i in misleveled[:5])}. At "
            "`###` an entry nests under the one above it; make it `## `."
        )

    headings = [i for i, l in enumerate(lines) if l == OPEN_ITEMS]
    mentions = sum(1 for l in lines if l and OPEN_ITEMS.lstrip("# ") in l)
    if len(headings) != 1:
        problems.append(
            f"{HISTORY}: {len(headings)} lines ARE `{OPEN_ITEMS}`, expected 1.\n"
            f"    ({mentions} lines mention the phrase; only the heading counts.)\n"
            "    A second one is usually an insert anchored on the first match "
            "rather than the last."
        )
        return problems

    after = [i for i, l in enumerate(lines)
             if l.startswith("## ") and i > headings[0]]
    if after:
        problems.append(
            f"{HISTORY}: {len(after)} `## ` heading(s) appear AFTER the "
            f"gap list (first at line {after[0] + 1}: {lines[after[0]][:70]}).\n"
            "    Entries go BEFORE it, or the gap list reads as belonging "
            "to whatever landed last."
        )
    return problems


def entry_problems(name: str, text: str) -> list[str]:
    """The structural assertions on ONE entry file under `ENTRIES` (H58).

    Pure, and separate from `check_shape`, for the same reason
    `history_problems` is: the real directory is correct today, so the failing
    branch of every assertion below would otherwise never execute.

    Four of these are `history_problems`' invariants relocated — the fence, the
    H26 heading level, the gap-list heading and the committed conflict markers
    — because they were never really about one 80,000-line file. They were
    about the shape of an entry, and that shape now lives in a file of its own.
    Two are new, and both exist to make the directory's ordering a measured
    property rather than a convention nobody checks: the filename must parse,
    and its date must be the date the entry itself claims.
    """
    problems: list[str] = []
    where = f"{ENTRIES}/{name}"

    match = ENTRY_FILENAME.match(name)
    if match is None:
        problems.append(
            f"{where}: filename does not match "
            "`YYYY-MM-DD-<ticket-id>-<slug>.md`.\n"
            "    The date sorts the directory chronologically and the ticket "
            "id makes `ls` readable; both are lowercase. "
            "e.g. `2026-12-29-h58-new-entries-move-to-a-directory.md`."
        )

    opened_at = unterminated_fence(text)
    if opened_at is not None:
        problems.append(
            f"{where}: unterminated code fence opened at line {opened_at}.\n"
            "    It blanks the rest of this file to a fence-aware reader, and "
            "the rest of the concatenated narrative to anything reading "
            f"`cat {HISTORY} {ENTRIES}/*.md`."
        )

    lines = _unfenced(text)

    dated = [(i, m) for i, l in enumerate(lines) if (m := DATED_HEADING.match(l))]
    if not dated:
        problems.append(
            f"{where}: no `## YYYY-MM-DD — …` heading.\n"
            "    An entry opens with its date and ticket, exactly as every "
            f"entry in `{HISTORY}` does, so the two halves concatenate into "
            "one outline."
        )
    elif len(dated) != 1:
        problems.append(
            f"{where}: {len(dated)} dated headings, expected 1.\n"
            "    One entry, one file — that is the whole mechanism. Lines: "
            f"{', '.join(str(i + 1) for i, _ in dated[:5])}."
        )

    misleveled = [i for i, m in dated if len(m.group(1)) != 2]
    if misleveled:
        problems.append(
            f"{where}: dated heading not at `## ` "
            f"(line {misleveled[0] + 1}: {lines[misleveled[0]][:70]}).\n"
            "    At `###` the entry nests under whatever precedes it once the "
            "narrative is read in order; make it `## ` (H26)."
        )

    if match is not None:
        try:
            datetime.date.fromisoformat(match.group("date"))
        except ValueError:
            problems.append(
                f"{where}: `{match.group('date')}` is not a real calendar "
                "date.\n"
                "    It matches the filename pattern and still sorts this "
                "directory wrongly — a month 13 lands after December of the "
                "same year and before January of the next."
            )

    if dated and match is not None:
        heading_date = lines[dated[0][0]].split()[1]
        if heading_date != match.group("date"):
            problems.append(
                f"{where}: the heading is dated {heading_date} but the "
                f"filename says {match.group('date')}.\n"
                "    The filename date is what orders this directory, so a "
                "disagreement makes that ordering a claim rather than a fact."
            )

    stray_gap = [i for i, l in enumerate(lines) if l == OPEN_ITEMS]
    if stray_gap:
        problems.append(
            f"{where}: opens a `{OPEN_ITEMS}` list at line "
            f"{stray_gap[0] + 1}.\n"
            f"    That heading exists exactly once, at the bottom of the "
            f"frozen `{HISTORY}`, and its own wording scopes it to that "
            "moment. Record what this change leaves open in the entry's own "
            "prose. A second one also moves the documented `grep -c` recipe's "
            "answer off 1."
        )

    stray_markers = [i + 1 for i, l in enumerate(lines)
                     if l.startswith(("<" * 7, "|" * 7, "=" * 7, ">" * 7))]
    if stray_markers:
        problems.append(
            f"{where}: conflict markers committed at line(s) "
            f"{', '.join(map(str, stray_markers[:5]))}."
        )

    return problems


def section_count(text: str) -> int:
    return sum(1 for l in _unfenced(text) if l.startswith("## "))


def scenarios_problems(text: str, base_sections: int | None) -> list[str]:
    """The frozen `functional-scenarios.md`: corrected in place, never added to."""
    problems: list[str] = []
    lines = _unfenced(text)
    marker = [i for i, l in enumerate(lines) if l.strip() == FROZEN_SCENARIOS_MARKER]
    if len(marker) != 1:
        problems.append(
            f"{SCENARIOS}: {len(marker)} lines carry the freeze pointer, expected 1. "
            "It goes at the bottom."
        )
    elif any(l.strip() for l in text.splitlines()[marker[0] + 1:]):
        problems.append(
            f"{SCENARIOS}: text below the freeze pointer (line {marker[0] + 1}).\n"
            f"    Move it to a new file in `{SCENARIO_FILES}/`."
        )
    if base_sections is not None and section_count(text) > base_sections:
        problems.append(
            f"{SCENARIOS}: {section_count(text)} `## ` sections, {base_sections} at the "
            "merge base with origin/main.\n"
            f"    New scenarios are a new file in `{SCENARIO_FILES}/`; appending here is "
            "what made every two pull requests conflict."
        )
    return problems


def scenario_problems(name: str, text: str) -> list[str]:
    """The shape of ONE file under `SCENARIO_FILES`."""
    problems: list[str] = []
    where = f"{SCENARIO_FILES}/{name}"
    match = ENTRY_FILENAME.match(name)
    if match is None:
        problems.append(f"{where}: filename does not match `YYYY-MM-DD-<ticket-id>-<slug>.md`.")
    else:
        try:
            datetime.date.fromisoformat(match.group("date"))
        except ValueError:
            problems.append(f"{where}: `{match.group('date')}` is not a real calendar date.")
    if unterminated_fence(text) is not None:
        problems.append(f"{where}: unterminated code fence opened at line {unterminated_fence(text)}.")
    lines = _unfenced(text)
    first = next((l for l in lines if l.strip()), "")
    if not first.startswith("## "):
        problems.append(
            f"{where}: does not open with a `## <feature>` heading, so its scenarios "
            "read as part of whichever file precedes it."
        )
    stray = [i + 1 for i, l in enumerate(lines)
             if l.startswith(("<" * 7, "|" * 7, "=" * 7, ">" * 7))]
    if stray:
        problems.append(f"{where}: conflict markers committed at line(s) "
                        f"{', '.join(map(str, stray[:5]))}.")
    return problems


def scenario_directory_problems(directory: Path) -> list[str]:
    """Every path in `SCENARIO_FILES`. An empty directory is fine."""
    if not (directory / "README.md").is_file():
        return [f"{SCENARIO_FILES}/README.md is missing; it says how to name a file here."]
    problems: list[str] = []
    for path in sorted(directory.iterdir()):
        if path.name.startswith(".") or path.name in ENTRY_EXEMPT:
            continue
        if not (path.name.endswith(".md") and path.is_file()):
            problems.append(f"{SCENARIO_FILES}/{path.name}: not a `.md` file, so nothing reads it.")
            continue
        problems += scenario_problems(path.name, path.read_text(encoding="utf-8"))
    return problems


def entries_problems(names: list[str]) -> list[str]:
    """The assertions about the DIRECTORY, as opposed to a file in it.

    `names` is every entry in `ENTRIES` as `os.listdir` gives it — files and
    directories both, unsorted.
    """
    problems: list[str] = []

    entries = [n for n in names
               if n.endswith(".md") and n not in ENTRY_EXEMPT]
    if not entries:
        # "And verify that it can PASS": a directory with no entry in it is a
        # mechanism that has been documented and never exercised, and every
        # per-file assertion above would be vacuously satisfied by it.
        problems.append(
            f"{ENTRIES}/ holds no entry files.\n"
            "    Every per-entry assertion is vacuous against an empty "
            "directory, so this is the one that notices."
        )

    if "README.md" not in names:
        problems.append(
            f"{ENTRIES}/README.md is missing.\n"
            "    It is where the naming scheme, the entry template and the "
            "read-the-whole-narrative recipe live, next to the files they "
            "describe."
        )

    strays = sorted(n for n in names
                    if not n.endswith(".md") and not n.startswith("."))
    if strays:
        problems.append(
            f"{ENTRIES}/ holds {len(strays)} non-`.md` path(s): "
            f"{', '.join(strays[:5])}.\n"
            "    Everything here is an entry or this directory's README; "
            "anything else is skipped by every check above without saying so."
        )

    # There WAS a `[n[:10] for n in sorted(entries)] != sorted(...)` assertion
    # here, claiming to catch "lexical order is not date order". It is deleted,
    # not weakened, and the reason is recorded because deleting a guard needs
    # one: a fixed-width prefix of a lexically sorted list is always sorted, so
    # the comparison was TRUE BY CONSTRUCTION and could not fire for any input
    # whatsoever. Its own comment claimed it would go red if somebody widened
    # `ENTRY_FILENAME`; measured by `ac-verifier` on this branch, it would not —
    # 200,000 random names produced zero findings, and replacing the condition
    # with `if False:` left `check:doc-merge` green. That is exactly the
    # "guards validating arithmetic the code had just performed itself" shape
    # CLAUDE.md's "Verify that a check can fail" section names.
    #
    # The ordering property is actually held by two assertions that CAN fire,
    # both in `entry_problems`: the filename must carry a REAL calendar date
    # (`2026-13-45-...` matches `\d{4}-\d{2}-\d{2}` and is not a date), and
    # that date must equal the date the entry's own heading claims.

    return problems


def check_shape() -> int:
    """Assert the structure the history rule depends on, which nothing read.

    CLAUDE.md: *"Nothing failed; `verify` was green and all six CI checks
    passed, because no check reads this file's structure."* That was written
    after a branch anchored on the FIRST occurrence of the heading string, cut
    an entry in half 21,000 lines up, and left a spurious column-0 heading
    parsing as real.

    The trap got worse every time it was repaired, because each repair was
    described in a new entry that quoted the string again. Measured on
    `origin/main` 2026-08-21: **6** occurrences, exactly **1** a heading;
    re-measured 2026-12-29 for H58: **7**, still exactly 1. The freeze is what
    stops that count climbing — an entry written today cannot add a decoy to a
    file nothing appends to. The number is deliberately NOT asserted here: it
    is prose about why the check exists; the merge-base entry count and the
    line anchors are what actually hold.

    **H58 moved the append out of this file and the assertions split in two.**
    `history.md` is frozen; new entries are one file each under `ENTRIES`. What
    that did to each assertion is written out in `history_problems` and
    `entry_problems`; the summary is that three of them changed MEANING (from
    "the append landed in the right place" to "nothing appended here at all"),
    four RELOCATED to the per-entry file and two are NEW.

    On the frozen `docs/decisions/history.md`:

    1. exactly one line IS the gap-list heading (column 0, `## `);
    2. it is the LAST `## ` heading in the file, so nothing was appended after
       it and the gap list is not stranded under a newer entry;
    3. every dated entry heading is `## `, so no entry parses as a subsection
       of the one above it (H26);
    4. the freeze pointer is present exactly once, with no entry below it;
    5. the file holds exactly as many dated entries as it does at the MERGE
       BASE with `origin/main` — i.e. this branch added none. This is the one
       that catches a correctly-placed old-style append, which 1-4 all pass;
       6. two line anchors cited by closed issues (`FROZEN_LINE_ANCHORS`) still
       start with the text those issues quote, which is the one that catches a
       line inserted near the TOP — invisible to 5, and the edit that would
       break every `history.md:NNNNN` reference below it.

    Per entry file under `ENTRIES`, and for the directory itself: the filename
    parses and its date matches the entry's own heading, there is exactly one
    `## ` dated heading, no unterminated fence, no second gap list, no
    committed conflict markers, the README is there, and at least one entry
    exists so the per-file assertions are not vacuous.

    And across both: no committed conflict markers in any append-only doc — a
    resolution left half-finished, which lints and typechecks clean because
    these are prose files nothing else reads.

    **They all skip fenced code blocks, and that is not a loophole — it is
    what makes the check usable in a repo whose narrative is largely ABOUT
    merges.** The entry that introduced this check quotes a diff3 hunk, so its
    own code fence contains a column-0 `## Open items …` line and four column-0
    conflict markers. A fence-blind version reported all five on the commit
    that added it, which is the cry-wolf shape `check-verify-chain.py` warns
    about: a checker whose first act is a false positive gets silenced.

    Nothing is lost by it. The defects this catches — a first-match-anchored
    insert, a half-finished resolution — are written by tools that do not open
    a fence first, and the "last `## ` heading" assertion still covers anything
    appended below the gap list whether it is fenced or not.
    """
    problems: list[str] = []

    history = (ROOT / HISTORY)
    if not history.exists():
        print(f"{HISTORY} is missing.", file=sys.stderr)
        return 1
    base_ref = _git("merge-base", "HEAD", "origin/main")
    base_text = (_git("show", f"{base_ref.strip()}:{HISTORY}")
                 if base_ref and base_ref.strip() else None)
    base_count = dated_entry_count(base_text) if base_text is not None else None
    problems += history_problems(history.read_text(encoding="utf-8"),
                                 expect_entries=base_count,
                                 anchors=FROZEN_LINE_ANCHORS)

    entries_dir = ROOT / ENTRIES
    if not entries_dir.is_dir():
        print(f"{ENTRIES}/ is missing; new entries have nowhere to go.",
              file=sys.stderr)
        return 1
    names = sorted(p.name for p in entries_dir.iterdir())
    problems += entries_problems(names)
    for name in names:
        # Non-`.md` paths are reported by `entries_problems` and not read here:
        # this reads text, and a stray binary would raise rather than report.
        if (name in ENTRY_EXEMPT or not name.endswith(".md")
                or not (entries_dir / name).is_file()):
            continue
        problems += entry_problems(
            name, (entries_dir / name).read_text(encoding="utf-8"))

    scenarios = ROOT / SCENARIOS
    if scenarios.exists():
        base_scenarios = (_git("show", f"{base_ref.strip()}:{SCENARIOS}")
                          if base_ref and base_ref.strip() else None)
        problems += scenarios_problems(
            scenarios.read_text(encoding="utf-8"),
            section_count(base_scenarios) if base_scenarios is not None else None)
    problems += scenario_directory_problems(ROOT / SCENARIO_FILES)

    for rel in ATTRIBUTED:
        path = ROOT / rel
        if not path.exists():
            problems.append(f"{rel}: listed in ATTRIBUTED but missing.")
            continue
        stray = [i + 1 for i, l in enumerate(_unfenced(path.read_text(encoding="utf-8")))
                 if l.startswith(("<" * 7, "|" * 7, "=" * 7, ">" * 7))]
        if stray:
            problems.append(
                f"{rel}: conflict markers committed at line(s) "
                f"{', '.join(map(str, stray[:5]))}."
            )

    attributes = ROOT / ".gitattributes"
    if not attributes.exists():
        problems.append(".gitattributes is missing; the driver is never invoked.")
    else:
        text = attributes.read_text(encoding="utf-8")
        for rel in ATTRIBUTED:
            if f"{rel} merge={DRIVER_NAME}" not in text:
                problems.append(
                    f".gitattributes does not route {rel} through "
                    f"`merge={DRIVER_NAME}`, so it conflicts as before."
                )

    if problems:
        print("append-only doc shape:\n", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1
    entry_count = len([n for n in names
                       if n.endswith(".md") and n not in ENTRY_EXEMPT])
    frozen = (f"frozen at {base_count} entries, unchanged from the merge base"
              if base_count is not None
              else "entry count NOT CHECKED (no merge base with origin/main)")
    scenario_count = len([p for p in (ROOT / SCENARIO_FILES).glob("*.md")
                          if p.name not in ENTRY_EXEMPT])
    print(f"append-only doc shape: {HISTORY} {frozen} and still ending with "
          f"its gap list; {SCENARIOS} frozen, {scenario_count} file(s) in "
          f"{SCENARIO_FILES}/; {entry_count} "
          f"entr{'y' if entry_count == 1 else 'ies'} in {ENTRIES}/; "
          f"{len(ATTRIBUTED)} docs routed through `{DRIVER_NAME}`.")
    return 0


def main(argv: list[str]) -> int:
    if argv and argv[0] == "--self-test":
        return self_test()
    if argv and argv[0] == "--check-shape":
        return check_shape()
    if argv and argv[0] == "--check":
        # The `verify`/CI gate: the invariant, then the driver that must keep it.
        return check_shape() or self_test()
    if argv and argv[0] == "--install":
        return install()
    return run_as_driver(argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
