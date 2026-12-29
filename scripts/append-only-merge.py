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
    append-only-merge.py --locate-conflicts [path]  (where a REAL marker is)

## The hand-resolution path, and the decoy in it (H50, #1287)

**This driver does NOT resolve every `history.md` conflict, and it is not
supposed to.** The rule above is "base region empty", which is a property of
the conflict HUNK, not of what the branch did — so a branch that appends an
entry and then edits it CAN still resolve cleanly, and usually does. Measured
twice, both ways: editing an interior line of the branch's own entry printed
`kept both` and exited 0; editing that entry's HEADING produced `1 hunk(s)
touch existing text and were NOT auto-resolved` and exited 1. What reliably
refuses is a genuinely two-sided change — both sides rewording one line.
An earlier draft of this paragraph asserted that editing your own entry
"breaks the precondition", which this branch's own rebase falsified.

Hand-resolution then walks into a second trap. `history.md` quotes conflict
markers as prose, so `grep -c '^<<<<<<<'` answers **1** on a CLEAN file and
**2** once there is one real conflict — with the DECOY first, ~37,000 lines
away inside the N63 entry. `--locate-conflicts` is the answer to "where is it, and am I done":
while the path is unmerged it decides by PROVENANCE — a marker line absent
from `git show :1:`/`:2:`/`:3:` was written by git, not by a person — and
falls back to the fence scan when there are no stages. See the comment above
`marker_lines` for why those two are not equals.
"""

from __future__ import annotations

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

    # ---- 9c. Locating a real marker among quoted ones (H50, #1287) -------
    # The hand-resolution path. `check_shape` above answers "is the COMMITTED
    # file clean"; this answers "where is the conflict I am resolving right
    # now", which is the question a grep gets wrong in this file.
    #
    # The fixture carries the decoy in the shape `origin/main` really has it:
    # a full diff3 hunk at column 0 inside a code fence.
    fenced_decoy = (
        "```\n"
        "<<<<<<< ours          288 lines\n"
        "||||||| base          ZERO lines\n"
        "======= theirs        120 lines\n"
        ">>>>>>>\n"
        "```"
    )
    decoy_only = _doc(["A"], ["gap one"]).replace("prose for A.", fenced_decoy)
    structural, prose = marker_lines(decoy_only)
    check("locate: the four fenced markers are prose, not structure",
          structural == [] and len(prose) == 4, f"{structural} / {prose}")
    check("locate: the raw grep recipe disagrees, which is the trap",
          raw_grep_count(decoy_only) == 1)
    clean_code, clean_lines = conflict_report("fixture.md", decoy_only, None)
    check("locate: a file holding only decoys reports clean, exit 0",
          clean_code == 0 and "clean" in clean_lines[0], str(clean_lines))
    check("locate: it still NAMES the decoys it ignored",
          any("PROSE" in l for l in clean_lines), str(clean_lines))

    # A genuine conflict, on top of the same decoys. This is the direction a
    # fence-blind check gets right by accident and a decoy-deleting "fix"
    # gets right by removing the documentation.
    real_hunk = (
        "<<<<<<< HEAD\n## 2026-12-22 — theirs\n=======\n"
        "## 2026-12-22 — ours\n>>>>>>> branch\n"
    )
    conflicted = decoy_only.replace(OPEN_ITEMS, real_hunk + OPEN_ITEMS)
    structural, prose = marker_lines(conflicted)
    check("locate: a genuine hunk beside the decoys is found",
          len(structural) == 3 and len(prose) == 4, f"{structural} / {prose}")
    dirty_code, dirty_lines = conflict_report("fixture.md", conflicted, None)
    check("locate: a genuine hunk exits non-zero and says UNRESOLVED",
          dirty_code == 1 and "UNRESOLVED" in dirty_lines[0], str(dirty_lines))
    check("locate: the lines it names are the genuine ones, not 41623's shape",
          all(n > max(prose) for n in structural), f"{structural} / {prose}")

    # Discriminator 2: PROVENANCE. A fence scan can be fooled by a hunk that
    # contains an unbalanced number of fence openers, and that is the one
    # direction which fails silently — a real marker classified as prose. The
    # stage set is every marker-prefixed line text across stages 1/2/3; a
    # marker git generated is in none of them.
    stage_set = {l for l in decoy_only.splitlines() if l.startswith(MARKER_PREFIXES)}
    mis, mis_lines = conflict_report("fixture.md", conflicted, stage_set)
    check("locate: provenance decides when the path is unmerged",
          mis == 1 and any("decided by provenance" in l for l in mis_lines),
          str(mis_lines))
    hidden = decoy_only.replace(OPEN_ITEMS, "```\n" + real_hunk + OPEN_ITEMS)
    hidden_structural, hidden_prose = marker_lines(hidden)
    check("locate: an unbalanced fence really does hide a marker from the scan",
          hidden_structural == [] and len(hidden_prose) == 7,
          f"{hidden_structural} / {hidden_prose}")
    hid_code, hid_lines = conflict_report("fixture.md", hidden, stage_set)
    check("locate: provenance RECOVERS the markers the fence scan lost",
          hid_code == 1 and "UNRESOLVED" in hid_lines[0]
          and any("the fence scan read as prose" in l for l in hid_lines),
          str(hid_lines))
    check("locate: the unterminated fence is reported in the same breath",
          any("UNTERMINATED" in l for l in hid_lines), str(hid_lines))
    check("locate: a recovered marker is no longer also listed as prose",
          not any("41623" in l for l in hid_lines)
          and all(str(n) not in (hid_lines[1] if len(hid_lines) > 1 else "")
                  for n in provenance_markers(hidden, stage_set)),
          str(hid_lines))

    # The OVER-report direction, which the union got wrong and `ac-verifier`
    # reproduced on a copy of the real file: a conflict that alters a fence
    # opener ABOVE the decoys flips parity for the rest of the file, so the
    # fence scan reads all four decoys as structure. Unioning that in tells a
    # resolver to delete the documentation. Provenance must override it.
    exposed = decoy_only.replace("```\n<<<<<<< ours", "```sh\n<<<<<<< ours", 1)
    exposed = "# History\n\n```\nstray opener above everything\n" + exposed.split("# History\n\n", 1)[1]
    exp_fence = marker_lines(exposed)[0]
    check("locate: a parity shift really does expose the decoys to the fence scan",
          len(exp_fence) >= 4, f"fence sees {exp_fence}")
    exp_stage = {l for l in exposed.splitlines() if l.startswith(MARKER_PREFIXES)}
    exp_code, exp_lines = conflict_report("fixture.md", exposed, exp_stage)
    # The exit code is still 1 here, and correctly so — the fixture leaves an
    # unterminated fence, which is a real defect in its own right. What is
    # asserted is the VERDICT: the decoys are not in the structural list, so
    # nobody is told to delete them.
    check("locate: provenance refuses to call the decoys structural",
          "clean" in exp_lines[0]
          and not any("UNRESOLVED" in l for l in exp_lines), str(exp_lines))
    check("locate: the exposed decoys are reported as a real finding, not silence",
          exp_code == 1 and any("UNTERMINATED" in l for l in exp_lines),
          str(exp_lines))
    check("locate: and it flags them AMBIGUOUS rather than silently dropping them",
          any("AMBIGUOUS" in l for l in exp_lines), str(exp_lines))
    fb_lines = conflict_report("fixture.md", exposed, None)[1]
    check("locate: with no stages it falls back to the fence scan, and says so",
          any("decided by code fence alone" in l for l in fb_lines), str(fb_lines))
    check("locate: and the fallback path warns the lines may be documentation",
          any("may be DOCUMENTATION" in l for l in fb_lines), str(fb_lines))

    # A HALF-RESOLVED file: hunk 1's closer deleted, its opener left, with
    # hunks on BOTH sides of the decoy block. `_expand_hunks` used to pair
    # opener 1 with hunk 2's closer and sweep the decoys in — the ticket's own
    # failure mode, arriving through a different door, found by `ac-verifier`
    # on the final commit. The decoys MUST NOT be counted here.
    two_hunks = decoy_only.replace(
        "# History\n\n", "# History\n\n" + real_hunk, 1).replace(
        OPEN_ITEMS, real_hunk.replace("branch", "other") + OPEN_ITEMS)
    half = "\n".join(l for i, l in enumerate(two_hunks.splitlines())
                      if not (l.startswith(">" * 7)
                              and i == next(j for j, x in
                                            enumerate(two_hunks.splitlines())
                                            if x.startswith(">" * 7))))
    half_stage = {l for l in decoy_only.splitlines()
                  if l.startswith(MARKER_PREFIXES)}
    half_fence, half_prose = marker_lines(half)
    half_code, half_lines = conflict_report("fixture.md", half, half_stage)
    decoy_rows = [n for n in half_prose if "ours" in half.splitlines()[n - 1]]
    check("locate: the half-resolved fixture really is missing a closer",
          half.count(">" * 7) < two_hunks.count(">" * 7),
          f"{half.count('>' * 7)} vs {two_hunks.count('>' * 7)}")
    check("locate: a half-resolved file does NOT sweep the decoys in",
          half_code == 1 and not any(str(n) in half_lines[0] for n in decoy_rows),
          f"decoy rows {decoy_rows} / {half_lines}")
    check("locate: and it still names the real markers that remain",
          "UNRESOLVED" in half_lines[0], str(half_lines))
    check("locate: no provenance claim is made about a line in the stages",
          all("in NO merge stage" not in l for l in half_lines)
          or all(str(n) not in l for l in half_lines
                 for n in decoy_rows if "in NO merge stage" in l),
          str(half_lines))

    # The two guards in `_expand_hunks` OVERLAP: on the fixture above either
    # one alone blocks the sweep, so mutating either alone left the suite
    # green. That is the "a guard whose outcome is redundant still needs a
    # test" case from CLAUDE.md, and it was caught by mutating rather than by
    # reading. Each guard now gets a fixture only IT can answer.

    # (a) The next-opener guard, isolated: a quoted BARE `=======` sitting
    #     between hunk 1's orphaned opener and hunk 2's closer. The separator
    #     test cannot reject it — it IS a bare separator — so only the
    #     bracketing guard keeps it out.
    bare_between = half.replace(
        OPEN_ITEMS, "```\nquoted, in prose:\n" + SEPARATOR + "\n```\n" + OPEN_ITEMS)
    bare_n = next(i + 1 for i, l in enumerate(bare_between.splitlines())
                  if l == SEPARATOR)
    bb_stage = half_stage | {SEPARATOR}
    bb_code, bb_lines = conflict_report("fixture.md", bare_between, bb_stage)
    check("locate: the isolating fixture really does hold a quoted bare separator",
          bare_between.splitlines()[bare_n - 1] == SEPARATOR
          and bare_n > min(n for n in marker_lines(bare_between)[0]),
          f"line {bare_n}")
    check("locate: a bare separator between an orphaned opener and a later "
          "closer is NOT swept in",
          bb_code == 1 and str(bare_n) not in bb_lines[0], str(bb_lines))

    # (b) The separator test, isolated: a WELL-FORMED hunk (so the bracketing
    #     guard passes) whose own content quotes marker lines — the shape a
    #     branch documenting a conflict actually has. Only the "exactly seven
    #     `=`" test keeps those out of the structural list.
    quoting = (decoy_only.replace("# History\n\n", "# History\n\n"
               + "<" * 7 + " ours\n```\n" + "<" * 7 + " quoted in the entry\n"
               + "|" * 7 + " quoted base\n" + "=" * 7 + " quoted theirs\n"
               + ">" * 7 + " quoted branch\n```\n" + SEPARATOR + "\ntheirs text\n"
               + ">" * 7 + " branch\n", 1))
    q_stage = {l for l in quoting.splitlines() if l.startswith(MARKER_PREFIXES)
               and "quoted" in l} | {l for l in decoy_only.splitlines()
                                     if l.startswith(MARKER_PREFIXES)}
    q_code, q_lines = conflict_report("fixture.md", quoting, q_stage)
    quoted_rows = [i + 1 for i, l in enumerate(quoting.splitlines())
                   if "quoted" in l and l.startswith(MARKER_PREFIXES)]
    check("locate: the isolating fixture really does bracket a well-formed hunk",
          len(quoted_rows) == 4, str(quoted_rows))
    check("locate: labelled markers quoted INSIDE a well-formed hunk are not "
          "swept in",
          q_code == 1 and not any(str(n) in q_lines[0] for n in quoted_rows),
          f"quoted rows {quoted_rows} / {q_lines}")

    # The FALSE-ALARM direction, which the first version of this cross-check
    # got wrong twice (both found by `ac-verifier`, the second by re-running
    # the repro in a real repo):
    #
    #   a) counts compared against stage 2 ALONE — a branch whose own entry
    #      quotes markers inside a fence, the shape H50's entry has, adds
    #      fenced markers upstream does not carry, so a correctly-resolved
    #      file printed `clean` and then `CROSS-CHECK DISAGREES` and exited 1;
    #   b) line texts compared for EQUALITY across all three stages — the
    #      branch's quoted hunk contributes a bare `=======`, identical to the
    #      one git emits, so provenance read git's as prose and the equality
    #      test discredited a correct answer.
    #
    # Union fixes both: (a) because a marker the branch wrote is in stage 3,
    # and (b) because a collision only costs provenance a line the fence scan
    # already has.
    branch_fence = (
        "```\n<<<<<<< quoted-by-the-branch\n=======\n>>>>>>> quoted-by-the-branch\n```"
    )
    resolved_with_new_decoys = decoy_only.replace(
        OPEN_ITEMS, branch_fence + "\n\n" + OPEN_ITEMS)
    wide_stage = stage_set | {
        l for l in resolved_with_new_decoys.splitlines()
        if l.startswith(MARKER_PREFIXES)}
    ok_code, ok_lines = conflict_report(
        "fixture.md", resolved_with_new_decoys, wide_stage)
    check("locate: a resolved file whose branch added its OWN fenced decoys is clean",
          ok_code == 0 and "clean" in ok_lines[0]
          and not any("UNRESOLVED" in l for l in ok_lines), str(ok_lines))
    check("locate: and it says the path is still unmerged, so `git add` is next",
          any("git add" in l for l in ok_lines), str(ok_lines))

    # The `=======` collision itself, isolated: a genuine hunk whose separator
    # is byte-identical to one the branch quoted. Provenance misses that line;
    # the union must still report all three.
    collided = resolved_with_new_decoys.replace(
        OPEN_ITEMS, real_hunk + OPEN_ITEMS)
    coll_prov = provenance_markers(collided, wide_stage)
    coll_fence = marker_lines(collided)[0]
    check("locate: the `=======` collision really does blind provenance",
          len(coll_prov) == len(coll_fence) - 1,
          f"provenance {coll_prov} / fence {coll_fence}")
    coll_code, coll_lines = conflict_report("fixture.md", collided, wide_stage)
    check("locate: and _expand_hunks recovers it anyway",
          coll_code == 1 and f"{len(coll_fence)} structural" in coll_lines[0],
          str(coll_lines))
    check("locate: a collision does not discredit the list",
          not any("DISAGREE" in l for l in coll_lines), str(coll_lines))

    # (c) `fence_missed` must be built from PROVEN lines only, never from the
    #     expanded set — an expanded line is PRESENT in the stages, so saying
    #     "in NO merge stage" about it asserts the opposite of the truth. This
    #     is the invariant, asserted directly rather than through output text,
    #     because the wrong version only shows up when the fence scan also
    #     happens to read that line as prose.
    #     The first version of this check RECOMPUTED the invariant from the
    #     helpers instead of reading `conflict_report`'s output, so it passed
    #     with the defect in place — the apparatus answered about data the
    #     code was not using. Caught by the mutation staying green, which is
    #     the only reason it was caught at all. It now reads the sentence.
    #
    #     The fixture: a well-formed hunk whose separator is a BARE `=======`
    #     the branch also quotes (so provenance misses it and the expansion
    #     supplies it) and which sits inside a fence opened within the hunk
    #     (so the fence scan reads it as prose). That is the only arrangement
    #     in which the wrong source for `fence_missed` becomes visible.
    fenced_sep = ("# History\n\n" + "<" * 7 + " ours\n```\nours text\n"
                  + SEPARATOR + "\ntheirs text\n```\n" + ">" * 7
                  + " branch\n\n" + OPEN_ITEMS + "- gap\n")
    #     Only the separator is in the stages — the branch quoted one. git
    #     wrote the opener and the closer, so provenance seeds the brackets
    #     and the expansion has to supply the separator between them.
    fs_stage = {SEPARATOR}
    fs_n = next(i + 1 for i, l in enumerate(fenced_sep.splitlines())
                if l == SEPARATOR)
    check("locate: the fixture really does hide the separator behind a fence",
          fs_n not in marker_lines(fenced_sep)[0]
          and fs_n in _expand_hunks(
              fenced_sep, provenance_markers(fenced_sep, fs_stage))[0],
          f"line {fs_n}: fenced={fs_n not in marker_lines(fenced_sep)[0]}")
    fs_lines = conflict_report("fixture.md", fenced_sep, fs_stage)[1]
    claimed = [n for l in fs_lines if "in NO merge stage" in l
               for n in _expand_hunks(
                   fenced_sep, provenance_markers(fenced_sep, fs_stage))[0]
               if str(n) in l]
    in_stages = [n for n in claimed
                 if fenced_sep.splitlines()[n - 1] in fs_stage]
    #     A quoted bare separator BEFORE git's, which is where one in the
    #     OURS section always falls. Taking "the first per hunk" picked the
    #     quoted one, left git's uncounted, and then certified the file as
    #     clean once a reader deleted what it named — the only defect in this
    #     ticket that UNDER-reported. Four review passes to find it, and the
    #     previous fix is what introduced it, so the fixture is kept verbatim.
    diff3_hunk = ("# History\n\n" + "<" * 7 + " HEAD\nours line\n```\n"
                  + SEPARATOR + "\n```\n" + "|" * 7 + " abc1234\nbase line\n"
                  + SEPARATOR + "\ntheirs line\n" + ">" * 7 + " t\n\n"
                  + OPEN_ITEMS + "- gap\n")
    rows = diff3_hunk.splitlines()
    quoted_sep = next(i + 1 for i, l in enumerate(rows) if l == SEPARATOR)
    git_sep = next(i + 1 for i, l in enumerate(rows)
                   if l == SEPARATOR and i + 1 > quoted_sep)
    base_n = next(i + 1 for i, l in enumerate(rows) if l.startswith("|" * 7))
    d3_stage = {SEPARATOR}
    check("locate: the fixture really does put a quoted separator FIRST",
          quoted_sep < base_n < git_sep,
          f"quoted {quoted_sep}, base {base_n}, git {git_sep}")
    d3_lines = conflict_report("fixture.md", diff3_hunk, d3_stage)[1]
    d3_struct, _ = _expand_hunks(diff3_hunk,
                                 provenance_markers(diff3_hunk, d3_stage))
    check("locate: git's separator is the one AFTER the base marker",
          git_sep in d3_struct, f"structural {d3_struct}, git's is {git_sep}")
    check("locate: the quoted separator before it is NOT counted",
          quoted_sep not in d3_struct, f"structural {d3_struct}")
    # And the consequence that makes this the worst of the four: obey the
    # output literally and the file must really be resolved.
    obeyed = "\n".join(l for i, l in enumerate(rows, 1) if i not in d3_struct)
    ob_code, ob_lines = conflict_report("fixture.md", obeyed, d3_stage)
    check("locate: after deleting exactly what it named, nothing git wrote is left",
          not any(l == SEPARATOR or l.startswith(("<" * 7, "|" * 7, ">" * 7))
                  for i, l in enumerate(obeyed.splitlines(), 1)
                  if i in _expand_hunks(obeyed,
                                        provenance_markers(obeyed, d3_stage))[0]),
          str(ob_lines))
    check("locate: and exit 0 is TRUE when it is given",
          ob_code == 0 and "clean" in ob_lines[0], str(ob_lines))

    #     The MIRROR case, and the reason `cands[0]` is load-bearing rather
    #     than cosmetic: a quote in the THEIRS section falls AFTER git's
    #     separator, so taking the last candidate after the base marker picks
    #     the quoted one — the same defect reflected. Taking the first is
    #     correct in both directions because git's separator opens the theirs
    #     section, so nothing git wrote can follow a quote from inside it.
    #     Nothing covered this until mutating `cands[0]` to `cands[-1]` stayed
    #     green.
    theirs_quote = diff3_hunk.replace(
        "theirs line\n", "theirs line\n```\n" + SEPARATOR + "\n```\n", 1)
    tq_rows = theirs_quote.splitlines()
    tq_base = next(i + 1 for i, l in enumerate(tq_rows) if l.startswith("|" * 7))
    tq_seps = [i + 1 for i, l in enumerate(tq_rows) if l == SEPARATOR]
    tq_after = [n for n in tq_seps if n > tq_base]
    tq_struct = _expand_hunks(theirs_quote,
                              provenance_markers(theirs_quote, d3_stage))[0]
    check("locate: the mirror fixture really puts a quote AFTER git's separator",
          len(tq_after) == 2, f"separators after the base marker: {tq_after}")
    check("locate: git's is the FIRST after the base marker, not the last",
          tq_after[0] in tq_struct and tq_after[-1] not in tq_struct,
          f"after {tq_after}, structural {tq_struct}")

    #     `merge` style has no base marker, so nothing in the file tells the
    #     candidates apart. Over-report rather than certify: take them all.
    merge_hunk = diff3_hunk.replace("|" * 7 + " abc1234\nbase line\n", "", 1)
    m_rows = merge_hunk.splitlines()
    m_seps = [i + 1 for i, l in enumerate(m_rows) if l == SEPARATOR]
    m_struct, m_guessed = _expand_hunks(
        merge_hunk, provenance_markers(merge_hunk, d3_stage))
    m_code, m_lines = conflict_report("fixture.md", merge_hunk, d3_stage)
    check("locate: merge style with two candidates counts BOTH",
          set(m_seps) <= set(m_struct) and m_guessed == m_seps,
          f"seps {m_seps}, structural {m_struct}, guessed {m_guessed}")
    check("locate: and says it could not tell them apart",
          m_code == 1 and any("could not be told apart" in l for l in m_lines),
          str(m_lines))

    check("locate: no line the output says is in NO merge stage is in one",
          not in_stages,
          f"claimed {claimed}, of which {in_stages} ARE in the stages: {fs_lines}")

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

    # ---- 11. The real file, against the real conflicting branch ----------
    # A synthetic fixture cannot prove anything about a 41,000-line document.
    real = _real_history_case()
    if real is None:
        print("  skip  real history.md case (no second branch available)")
    else:
        base_t, ours_t, theirs_t, label = real
        merged, unresolved = safe_resolve(base_t, ours_t, theirs_t)
        check(f"real history.md vs {label} resolves", unresolved == 0)
        check("every line of both sides survives",
              _appended_lines(base_t, ours_t) <= set(merged.splitlines())
              and _appended_lines(base_t, theirs_t) <= set(merged.splitlines()))
        check("`## Open items` remains the last `## ` heading",
              _last_h2(merged).startswith("## Open items"),
              _last_h2(merged)[:60])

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


def _appended_lines(base: str, side: str) -> set[str]:
    """Non-blank lines present in `side` that are not in `base` at all."""
    base_lines = set(base.splitlines())
    return {l for l in side.splitlines() if l.strip() and l not in base_lines}


def _git(*args: str) -> str | None:
    return _git_in(ROOT, *args)


def _git_in(cwd, *args: str) -> str | None:
    try:
        proc = subprocess.run(["git", *args], cwd=str(cwd),
                              capture_output=True, text=True)
    except OSError:
        return None
    return proc.stdout if proc.returncode == 0 else None


def _real_history_case() -> tuple[str, str, str, str] | None:
    """The live 41k-line case: `origin/main` versus another open branch.

    Skips rather than fails when no second branch is fetched — a developer
    machine or a shallow CI checkout may have neither. It is a bonus over the
    fixtures above, which are the guarantee.
    """
    doc = "docs/decisions/history.md"
    if _git("rev-parse", "--verify", "-q", "origin/main") is None:
        return None
    refs = _git("for-each-ref", "--format=%(refname)", "refs/remotes/origin")
    if not refs:
        return None
    for ref in refs.split():
        name = ref[len("refs/remotes/"):]
        if name in ("origin/main", "origin/HEAD"):
            continue
        merge_base = _git("merge-base", "origin/main", name)
        if not merge_base:
            continue
        mb = merge_base.strip()
        texts = []
        for rev in (mb, "origin/main", name):
            blob = _git("show", f"{rev}:{doc}")
            if blob is None:
                break
            texts.append(blob)
        if len(texts) != 3:
            continue
        base_t, ours_t, theirs_t = texts
        if base_t == ours_t or base_t == theirs_t:
            continue  # not a two-sided change; proves nothing
        _, conflicts = _merge_file_texts(base_t, ours_t, theirs_t)
        if conflicts:
            return base_t, ours_t, theirs_t, name
    return None


# ---------------------------------------------------------------------------
# The shape check. Separate concern from the driver, deliberately in the same
# file, because it asserts the invariant the driver is required to preserve.
# ---------------------------------------------------------------------------

HISTORY = "docs/decisions/history.md"
OPEN_ITEMS = "## Open items / known gaps as of this entry"

# Every entry opens `## YYYY-MM-DD — …`. The date is what marks it as an entry
# rather than a subsection, so a date straight after the hashes at any other
# level is an entry at the wrong depth (H26).
DATED_HEADING = re.compile(r"^(#+) \d{4}-\d{2}-\d{2}\b")

# Files `.gitattributes` must route through this driver. Kept here so a rename
# of either side fails rather than silently orphaning the attribute — the same
# floor `check-verify-chain.py` puts on a `verify` link.
ATTRIBUTED = (HISTORY, "docs/testing/functional-scenarios.md")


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


def history_problems(text: str) -> list[str]:
    """The structural assertions on `history.md`, as a pure function.

    Separated from `check_shape` so `--self-test` can feed it the historical
    defect — a first-match-anchored insert — rather than only ever seeing a
    file that happens to be correct today. A check only ever run against a
    passing input is one whose failing branch nobody has executed.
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


def check_shape() -> int:
    """Assert the structure the history rule depends on, which nothing read.

    CLAUDE.md: *"Nothing failed; `verify` was green and all six CI checks
    passed, because no check reads this file's structure."* That was written
    after a branch anchored on the FIRST occurrence of the heading string, cut
    an entry in half 21,000 lines up, and left a spurious column-0 heading
    parsing as real.

    The trap gets worse every time it is repaired, because each repair is
    described in a new entry that quotes the string again. Measured on
    `origin/main`: **6** occurrences of the phrase, exactly **1** of them a
    heading. So `grep`ping for it and taking any match is now wrong five times
    out of six, and the odds worsen monotonically.

    Four assertions, all cheap:

    1. exactly one line IS the heading (column 0, `## `);
    2. it is the LAST `## ` heading in the file, so nothing was appended after
       it and the gap list is not stranded under a newer entry;
    3. no committed conflict markers in any append-only doc — a resolution
       left half-finished, which lints and typechecks clean because these are
       prose files nothing else reads;
    4. every dated entry heading is `## `, so no entry parses as a subsection
       of the one above it (H26).

    **All three skip fenced code blocks, and that is not a loophole — it is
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
    problems += history_problems(history.read_text(encoding="utf-8"))

    for rel in ATTRIBUTED:
        path = ROOT / rel
        if not path.exists():
            problems.append(f"{rel}: listed in ATTRIBUTED but missing.")
            continue
        stray = marker_lines(path.read_text(encoding="utf-8"))[0]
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
    # Name the decoys in the PASSING output, not only in a failure. A session
    # mid-resolution greps for `^<<<<<<<`, gets a non-zero answer on a clean
    # file, and has nothing telling it which matches are prose (H50, #1287).
    # Printing the count here means the number it should expect from the raw
    # grep is produced by the tool rather than copied out of stale prose.
    decoys = marker_lines((ROOT / HISTORY).read_text(encoding="utf-8"))[1]
    print(f"append-only doc shape: {HISTORY} ends with its gap list; "
          f"{len(ATTRIBUTED)} docs routed through `{DRIVER_NAME}`; "
          f"{len(decoys)} fenced marker line(s) are prose"
          + (f" (first at {decoys[0]})" if decoys else "")
          + ".")
    return 0


# ---------------------------------------------------------------------------
# Locating a REAL conflict in a file full of quoted ones (H50, #1287)
# ---------------------------------------------------------------------------
#
# `history.md` documents merge conflicts, so it quotes conflict markers. On
# `origin/main` today there are FOUR column-0 marker lines in it and not one of
# them is a conflict: lines 41623-41626 are a diff3 hunk inside a code fence in
# the N63 entry, byte-identical on `origin/main`, and they are permanent
# documentation that CLAUDE.md's own rules depend on.
#
# So `grep -c '^<<<<<<<' docs/decisions/history.md` answers **1** on a clean
# file — only 41623 starts with `<<<<<<<`; 41624-41626 are the `|||||||`,
# `=======` and `>>>>>>>` of the same quoted hunk — and **2** once there is one
# real conflict, with the DECOY first. (An earlier draft of this comment, of
# CLAUDE.md and of the ticket itself said "2 on a clean file", which is the
# conflicted figure; `ac-verifier` measured it. Getting the number wrong in a
# paragraph about trusting numbers is its own small lesson.) This is
# structurally the `## Open items` decoy trap with a different string, and it
# has the same two properties: only one occurrence is structure, and every
# repair that describes the trap adds another decoy.
#
# Two discriminators, and they are NOT equals:
#
#   1. PROVENANCE, used whenever the path is unmerged, and SOUND. Stages 1/2/3
#      are the base, ours and theirs git merged. A marker line git GENERATED
#      appears in none of them; a quoted one appears in at least one, because
#      somebody wrote it there. Its only error is to miss a generated line
#      whose text collides with a quoted one — a bare `=======` — which
#      `_expand_hunks` closes.
#   2. FENCE-AWARENESS, the fallback when there are no stages, and the rule
#      `check_shape` has used since N63. NOT sound: a conflict hunk that
#      shifts fence parity can hide a real marker, and — worse — a conflict
#      that alters a fence opener ABOVE line 41623 flips parity for the rest
#      of the file and makes all four decoys read as STRUCTURE. A resolver
#      following that deletes the documentation this ticket exists to protect.
#
# **This took FIVE attempts and `ac-verifier` broke the first four**, each time
# by measurement rather than by argument:
#
#   1. Compare the COUNT of fenced markers against stage 2 alone. A branch
#      quoting markers in its own entry — the shape this ticket has — breaks
#      it: a correctly resolved file printed `clean`, then
#      `CROSS-CHECK DISAGREES`, then exited 1.
#   2. Compare line texts across all three stages for EQUALITY. The `=======`
#      collision breaks it, discrediting a correct answer.
#   3. UNION the two, on the argument that both under-report. False for the
#      fence half: a parity shift above the decoys makes the union report
#      them, reproduced on a copy of the real file.
#   4. The asymmetric rule, with `_expand_hunks` pairing each opener with the
#      first LATER closer. On a HALF-RESOLVED file — one hunk's closer
#      deleted, hunks on both sides of 41623 — that pairing spans the decoy
#      block and sweeps all four in, with `fence_missed` then asserting they
#      are in no merge stage when they are in all three. The same failure as
#      (3), through a different door, found after (3) was already fixed.
#   5. The asymmetric rule with expansion bracketed properly and narrowed to
#      the bare separator. See `_expand_hunks`.
#
# What survives does so because provenance's soundness is a property of what
# git can WRITE, not a claim about what the content looks like — and note that
# (4) is the lesson about the expansion, not about provenance: every wrong
# version failed in the same direction, by trusting a structural inference
# that a malformed file invalidates.

MARKER_PREFIXES = ("<" * 7, "|" * 7, "=" * 7, ">" * 7)


def marker_lines(text: str) -> tuple[list[int], list[int]]:
    """(structural, prose) 1-based line numbers of column-0 conflict markers.

    `prose` is every marker inside a fenced code block — the decoys. A marker
    line is never blank, so `_unfenced`'s blanking is an exact test for
    "inside a fence" here.
    """
    raw = text.splitlines()
    outside = _unfenced(text)
    structural: list[int] = []
    prose: list[int] = []
    for i, line in enumerate(raw):
        if line.startswith(MARKER_PREFIXES):
            (structural if outside[i] else prose).append(i + 1)
    return structural, prose


def raw_grep_count(text: str, prefix: str = "<" * 7) -> int:
    """What `grep -c '^<<<<<<<'` would answer — fence-blind, on purpose.

    Printed next to the real answer so the two never silently disagree, the
    same parity `history_problems` keeps for the `## Open items` recipe.
    """
    return sum(1 for l in text.splitlines() if l.startswith(prefix))


def _stage_markers(rel: str) -> set[str] | None:
    """Marker-prefixed line TEXTS across stages 1/2/3, or None if not unmerged.

    A marker git generated appears in no stage; a quoted one appears in at
    least one, because a human wrote it there. All three stages, not just ours
    — a marker the BRANCH quotes is in stage 3, and comparing against stage 2
    alone is what raised a false alarm on this very ticket's own branch shape.
    """
    path = ROOT / rel
    texts: set[str] = set()
    found = False
    for stage in (1, 2, 3):
        # Run git in the FILE's own directory and name the path relative to
        # it. `rel` may be an absolute path outside this repo — `ROOT / rel`
        # returns it unchanged — and asking this repo's index about somebody
        # else's conflict silently answers "not unmerged", which reads as
        # "nothing to cross-check" rather than as the wrong question.
        blob = _git_in(path.parent, "show", f":{stage}:./{path.name}")
        if blob is None:
            continue
        found = True
        texts |= {l for l in blob.splitlines() if l.startswith(MARKER_PREFIXES)}
    return texts if found else None


def provenance_markers(text: str, stage_markers: set[str]) -> list[int]:
    """Marker lines absent from every merge stage, so git must have made them."""
    return [i + 1 for i, l in enumerate(text.splitlines())
            if l.startswith(MARKER_PREFIXES) and l not in stage_markers]


#: git writes the separator with NOTHING after it, in both merge styles. That
#: is the one marker a person can quote byte-identically by accident, so it is
#: the one `_expand_hunks` may add — see its docstring.
SEPARATOR = "=" * 7


def _expand_hunks(text: str,
                  seeds: list[int]) -> tuple[list[int], list[int]]:
    """(lines, guessed): `seeds` plus the BARE `=======` of each bracketed hunk.

    Closes provenance's one measured blind spot. git writes the separator as
    exactly seven `=` and nothing else, which is the only marker somebody can
    quote byte-identically without meaning to; when a branch's entry quotes
    one, `provenance_markers` cannot tell git's from theirs and misses git's.
    A hunk's opener and closer carry labels (`<<<<<<< ours`, `>>>>>>> branch`)
    so they collide far less readily, and a hunk has exactly one separator.

    **It used to sweep every marker line between an opener and the first later
    closer, and that was the ticket's own failure mode in a narrower case.**
    On a HALF-RESOLVED file — hunk 1's closer deleted, its opener left — the
    first later closer belongs to hunk 2, so everything between them came in,
    including the four decoys at 41623-41626. The report then named the
    documentation as structure, and `fence_missed` described it with
    provenance language that was the exact opposite of true. Found by
    `ac-verifier` on the final commit, after the union defect it resembles had
    already been fixed; reproduced here as `locate: a half-resolved file`.

    Two guards, because the sweep had two independent causes:

    - A hunk is only `bracket`ed when its closer comes before the NEXT opener.
      A missing closer, or a nested opener, means the file is malformed, and
      the honest answer there is to expand nothing rather than to guess a
      pairing.
    - Only a line that IS the bare separator is added. A decoy separator
      carries trailing text (`======= theirs  120 lines`), so it can never be
      swept in even if the brackets were wrong.

    **And "the first per hunk" was a THIRD defect, found by a fourth review
    pass, worse in kind than the two above.** A quoted bare `=======` inside
    the OURS section always precedes git's, so `break` took the wrong one:
    measured on a real `git merge`, the tool named 79503 (documentation) as
    structural, called git's own 79507 `AMBIGUOUS … somebody wrote them`, and
    then — after a reader deleted exactly the four lines it named — printed
    `clean`, exit 0, with git's separator still in the file. Every earlier
    defect OVER-reported, which a careful reader could still catch; this one
    under-reported and then CERTIFIED the result, contradicting the contract
    "exit 0 means resolved". It was a regression introduced by the previous
    fix, and `d024c589` had named 79507 correctly.

    What replaces the guess is git's own output format rather than another
    inference about content: **in diff3 the separator is the first bare
    `=======` AFTER the `|||||||` base section**, because that is where the
    format puts it. A separator before the base marker is ours-section
    content by construction.

    `git merge-file` was measured as the alternative and REJECTED: it
    regenerates canonical output carrying the identical ambiguity at the
    identical line numbers (79503 and 79507 both bare), so it confirms
    positions without disambiguating text — and after any partial edit its
    line numbers stop lining up with the worktree's at all.

    In `merge` style there is no base marker and nothing in the file
    distinguishes the candidates. There this takes them ALL and reports them
    as guessed, because over-reporting costs a read while guessing wrong
    exits 0 on an unresolved file.
    """
    lines = text.splitlines()
    seen = set(seeds)
    opens = sorted(n for n in seeds if lines[n - 1].startswith("<" * 7))
    closes = sorted(n for n in seeds if lines[n - 1].startswith(">" * 7))
    bases = sorted(n for n in seeds if lines[n - 1].startswith("|" * 7))
    out = set(seeds)
    guessed: list[int] = []
    for o in opens:
        close = next((c for c in closes if c > o), None)
        if close is None:
            continue
        nxt = next((n for n in opens if n > o), None)
        if nxt is not None and nxt < close:
            continue
        base = next((b for b in bases if o < b < close), None)
        lo = base if base is not None else o
        cands = [n for n in range(lo + 1, close)
                 if lines[n - 1] == SEPARATOR and n not in seen]
        if not cands:
            continue
        if base is not None:
            # diff3: git's separator is the FIRST after the base section, by
            # the format's own construction. Exact, so take it alone.
            out.add(cands[0])
        elif len(cands) == 1:
            out.add(cands[0])
        else:
            # merge style, more than one candidate, and nothing in the file
            # distinguishes them. Take them ALL rather than guess: over-
            # reporting costs a read, and guessing wrong exits 0 on an
            # unresolved file.
            out.update(cands)
            guessed += cands
    return sorted(out), sorted(set(guessed))


def conflict_report(rel: str, text: str,
                    stage_markers: set[str] | None) -> tuple[int, list[str]]:
    """(exit code, lines) for one file. Pure, so `--self-test` drives it.

    **While the path is unmerged, PROVENANCE decides and the fence scan only
    annotates. They are NOT unioned** — that was the third wrong answer here
    and `ac-verifier` broke it in one pass.

    The asymmetry is the point:

    - *Provenance* is SOUND. A marker line whose text is absent from stages
      1/2/3 cannot have been written by anybody, so git made it. Its only
      error is to MISS a generated line whose text collides with a quoted one
      — a bare `=======` — and `_expand_hunks` closes exactly that, because a
      collided separator lies between an opener and a closer that did not
      collide.
    - *Fence-awareness* is NOT sound in either direction. It can hide a real
      marker when a hunk shifts fence parity, and — the case that matters here
      — it can EXPOSE the decoys: a conflict that alters a fence opener above
      line 41623 flips parity for the rest of the file and makes all four
      decoys read as structure. A resolver following that would delete the
      documentation this whole ticket exists to protect. Reproduced on a copy
      of the real file.

    So, unmerged: `structural = _expand_hunks(provenance)`, and a fence-only
    hit is reported as AMBIGUOUS without changing the exit code — it is either
    a parity-shifted real marker or something quoted, and the stages are what
    settles it. With no stages (a committed file, or after `git add`) there is
    nothing to be sound about, so it falls back to the fence scan and says so;
    that is the same rule `check_shape` has used since N63.
    """
    by_fence, prose = marker_lines(text)
    opened_at = unterminated_fence(text)
    out: list[str] = []
    code = 0

    if stage_markers is not None:
        # `proven` and `structural` are kept APART deliberately. Only `proven`
        # is established by absence from the stages; the lines `_expand_hunks`
        # adds are PRESENT in them (that is the collision it exists for), so a
        # sentence claiming "in no merge stage" must be built from `proven`
        # alone. It was built from the whole set, and on a half-resolved file
        # that made the tool assert the opposite of the truth about the four
        # decoys. `ac-verifier` found it; narrowing the expansion alone would
        # have left the false sentence reachable.
        proven = provenance_markers(text, stage_markers)
        by_provenance, guessed = _expand_hunks(text, proven)
        structural = by_provenance
        ambiguous = sorted(set(by_fence) - set(structural))
        fence_missed = sorted(set(proven) - set(by_fence))
    else:
        proven = []
        by_provenance = []
        guessed = []
        structural = by_fence
        ambiguous = []
        fence_missed = []

    if structural:
        code = 1
        out.append(
            f"{rel}: UNRESOLVED — {len(structural)} structural marker line(s): "
            + ", ".join(map(str, structural))
        )
    else:
        out.append(f"{rel}: clean — no structural conflict markers.")

    prose = [n for n in prose if n not in set(structural)]
    if prose:
        out.append(
            f"  {len(prose)} marker line(s) inside code fences are PROSE and were "
            f"ignored: {', '.join(map(str, prose))}"
        )
        out.append(
            f"  a raw `grep -c '^<<<<<<<'` answers "
            f"{raw_grep_count(text)} here; anchor on the tool, not the first match."
        )

    if opened_at is not None:
        code = 1
        out.append(
            f"  UNTERMINATED code fence opened at line {opened_at}: every marker "
            "below it reads as prose, so the fence half of the verdict above is "
            "unreliable on its own."
        )

    if stage_markers is not None:
        if fence_missed:
            out.append(
                f"  {len(fence_missed)} of those the fence scan read as prose — "
                f"they are in NO merge stage, so they were in no side git "
                f"merged: {', '.join(map(str, fence_missed))}. Usually that "
                f"means git wrote them; a marker you TYPED during this "
                f"resolution looks the same, so read before deleting."
            )
        if ambiguous:
            out.append(
                f"  AMBIGUOUS, not counted above: {', '.join(map(str, ambiguous))}"
                " — outside a code fence but PRESENT in the merge stages. That "
                "is consistent with quoted prose a fence-parity shift exposed, "
                "with text typed during this resolution, AND with git's own "
                "separator colliding byte-for-byte with a quoted one, so it is "
                "not evidence that a person wrote them. Read them before "
                "removing anything."
            )
        if guessed:
            out.append(
                f"  {len(guessed)} separator(s) could not be told apart: "
                f"{', '.join(map(str, guessed))}. This hunk is in `merge` "
                "style, so there is no `|||||||` to anchor on and nothing in "
                "the file distinguishes git's separator from one the entry "
                "quotes. ALL of them are counted above, deliberately — read "
                "each before deleting it, and expect to keep one."
            )
        out.append(
            "  decided by provenance against the index"
            + (f": {len(structural)} structural, {len(by_fence)} by code fence."
               if structural else
               "; the path is still unmerged, so `git add` marks it resolved.")
        )
    else:
        out.append(
            "  decided by code fence alone — the path is not unmerged, so there "
            "are no stages to check provenance against. **Any line named above "
            "may be DOCUMENTATION**: this file quotes conflict markers as "
            "prose, and only the merge stages can tell those from git's. Read "
            "each one before deleting it."
        )
    return code, out


def locate_conflicts(rels: list[str]) -> int:
    """`--locate-conflicts`: where the REAL markers are, decoys excluded."""
    worst = 0
    for rel in rels or list(ATTRIBUTED):
        path = ROOT / rel
        if not path.exists():
            print(f"{rel}: no such file.", file=sys.stderr)
            worst = max(worst, 1)
            continue
        code, lines = conflict_report(
            rel, path.read_text(encoding="utf-8"), _stage_markers(rel)
        )
        worst = max(worst, code)
        print("\n".join(lines), file=sys.stdout if code == 0 else sys.stderr)
    return worst


def main(argv: list[str]) -> int:
    if argv and argv[0] == "--self-test":
        return self_test()
    if argv and argv[0] == "--check-shape":
        return check_shape()
    if argv and argv[0] == "--locate-conflicts":
        return locate_conflicts(list(argv[1:]))
    if argv and argv[0] == "--check":
        # The `verify`/CI gate: the invariant, then the driver that must keep it.
        return check_shape() or self_test()
    if argv and argv[0] == "--install":
        return install()
    return run_as_driver(argv)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
