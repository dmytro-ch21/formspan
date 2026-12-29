# `docs/decisions/entries/` — the project narrative, from 2026-12-29 onward

**One entry, one file. Nothing in this directory is ever appended to.**

`../history.md` holds every entry up to 2026-12-29 and is **frozen** — see
"Why" below. Every entry written after that is a new file here. (`pnpm run
check:doc-merge` prints how many; no count is written down here, because a
numeral in prose goes stale and this one has already done so twice.)

## The naming scheme

    YYYY-MM-DD-<ticket-id>-<slug>.md

- `YYYY-MM-DD` — the entry's own date, which **must match the date in the
  entry's `## ` heading**. `check:doc-merge` asserts that, because a filename
  date that disagrees with the entry's date makes the directory's ordering a
  lie rather than a convention.
- `<ticket-id>` — lowercase, e.g. `h58`, `n585`, `f65`, `w27`. An entry
  covering two tickets names both: `2026-11-26-n581-n582-<slug>.md`.
- `<slug>` — lowercase words joined by `-`. Say what changed, not "update".

Examples:

    2026-12-29-h58-new-entries-move-to-a-directory.md
    2026-11-26-n581-n582-ios-27-launch-crash-and-the-permission-string.md

ISO dates sort lexically, so a plain glob (`entries/*.md`) is already in
chronological order — which is *more* order than the file it replaces had:
`history.md` is not strictly chronological — it carries a 2026-09-30 entry
below two dated 2026-12-22, and for most of 2026-12-29 its LAST entry was dated
2026-09-15 while its NEWEST was 400 lines above it. "The last entry" and "the
newest entry" could be different entries there; here they cannot be.

## Writing an entry

The heading is `## `, not `# `, and carries the date and the ticket — exactly
the form `history.md` used, so the two halves concatenate into one document
with one outline:

```markdown
## 2026-12-29 — H58 (#1306): what changed, and the thing it cost

Prose. What was decided or built, why, and any open question or gap it leaves
behind. Same style as every entry in `../history.md`.
```

One `## ` dated heading per file. Deeper headings (`### `) are fine for
sections inside the entry; a dated heading at any level but `## ` is a finding
(H26 — at `###` an entry parses as a subsection of the one above it, so an
outline files it under the wrong ticket).

**Do not open a new `## Open items / known gaps as of this entry` list here.**
That heading exists exactly once, at the bottom of the frozen `history.md`,
and its own wording scopes it: it is the gap list *as of* the last entry
written before the freeze. Record what your change leaves open in your own
entry's prose, where it stays attached to the reasoning that produced it.

## Reading the whole narrative

Both halves, in order:

```bash
cat docs/decisions/history.md docs/decisions/entries/*.md | less
```

Grepping it — the thing the single file was actually for:

```bash
grep -rn 'PATTERN' docs/decisions/history.md docs/decisions/entries/
```

`grep -r` over a directory is not the same gesture as `grep` over a file, and
pretending otherwise is how this cost gets glossed. Two differences worth
knowing before you need them:

- **A match spanning two entries can no longer exist**, because two entries are
  no longer adjacent lines. `grep -A20` across an entry boundary used to work
  and now stops at EOF.
- **Line references change shape.** `history.md:41623` still means what it
  always meant. A line in a new entry is cited as
  `docs/decisions/entries/<file>.md:NN` — a much smaller number, and a stable
  one, because the file it indexes never grows.

## Why

Appending to one file made every open PR conflict with every other, by
arithmetic: 17 of 20 commits on 2026-08-20 touched `history.md`, 9 of 10 on
2026-08-26. **A conflicting PR receives zero check runs**, which is
indistinguishable from nothing failing on every GitHub surface (see CLAUDE.md,
"CI can run ZERO checks").

`.gitattributes` routes `history.md` through `scripts/append-only-merge.py`,
which resolves that conflict — but the driver definition lives in
`.git/config`, which is not versioned and which GitHub never sees, so the
server-side merge that builds `refs/pull/N/merge` cannot run it. H18 (#983)
named that: the driver fixes your `git rebase`, not the commit that decides
whether CI runs.

H18 also wrote down the trigger for replacing the file: *"if a single PR needs
four or more rebase cycles again, or a week's PRs average more than one, take
the entries-directory option."* On 2026-12-29 `main` moved four times in 25
minutes and `.git/vola-conflict-cycles.log` recorded four distinct conflicting
heads for #1299 alone; #1297 was rebased four times in the same window and
#1301 recorded three. Both halves of the trigger were met, and the repo owner
approved the change (H58, #1306).

## What it cost, stated plainly

**One greppable narrative.** CLAUDE.md's own first line sends every new reader
to `history.md` for full context, and a `grep` across one continuous document
is how the traps in it are actually found. That property is now split across a
file and a directory, and the two recipes above are a mitigation, not a
replacement.

What was explicitly *not* done, because each costs more than it buys:

- **Assembling these files into one document on read.** Kills the same `grep`
  it would appear to restore — you would grep the assembled copy and get line
  numbers that match no file anyone can open.
- **Renumbering or splitting `history.md`.** Breaks every `history.md:NNNNN`
  anchor in the issue corpus. #537's `docs/decisions/history.md:17866-17899`
  is a live example; it still resolves.
- **A merge queue.** Serialises the rebases rather than removing them, and it
  is a repository setting — the board owner's call, not a session's.
