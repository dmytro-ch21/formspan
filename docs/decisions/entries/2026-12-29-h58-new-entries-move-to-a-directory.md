## 2026-12-29 — H58 (#1306): new history entries move to a directory, and the append conflict stops being a daily tax

**This is the first entry written under the new scheme, and it is the scheme
describing itself.** `docs/decisions/history.md` is frozen with every entry up
to 2026-12-29 in it. Everything after it is one file per entry under
`docs/decisions/entries/`.

### What was wrong, and why the obvious fix only ever worked halfway

Every VOLA ticket appended to one file. 17 of 20 commits on 2026-08-20 touched
it; 9 of 10 on 2026-08-26. So any PR open across one merge cycle conflicted
with every other open PR — by arithmetic, not bad luck. The cost was never the
rebase. **A conflicting PR receives zero check runs**: GitHub cannot build
`refs/pull/N/merge`, so no workflow starts, and an empty check list is
indistinguishable from nothing failing on every GitHub surface.

N63 added `scripts/append-only-merge.py` and routed the file through it in
`.gitattributes`. It resolves exactly one case — both sides inserted at the
same anchor and neither changed or deleted anything, so git's diff3 base region
is empty and concatenation is the only loss-free answer — and refuses
everything else. It worked, every time.

H18 (#983) then found the half it could not reach: **the driver definition
lives in `.git/config`, which is not versioned and which GitHub never sees.**
Your `git rebase` printed `append-only merge: … kept both` and succeeded;
GitHub's server-side merge had no driver to call and was never wrong to refuse.
H18 accepted that cost and wrote down the trigger for revisiting it: *"if a
single PR needs four or more rebase cycles again, or a week's PRs average more
than one, take the entries-directory option."*

### The measurement that fired the trigger

On 2026-12-29 `main` moved four times in 25 minutes (#1185, #1247, #1250,
#1300). `.git/vola-conflict-cycles.log` (L17) recorded four distinct
conflicting heads for #1299 alone:

| head | seen CONFLICTING |
|---|---|
| `69a0e7c6` | 15:07:16Z |
| `f375c0a4` | 15:14:47Z |
| `edc9df8d` | 15:22:34Z |
| `8991a9fc` | 15:31:44Z |

#1297 was rebased four times in the same window — proactively, so the counter
recorded none of them, which is why that log is a floor and not a count. #1301
recorded three. Across the day: six PRs, well over a dozen rebase-plus-CI
cycles, every one `mergeable=CONFLICTING` / `mergeStateStatus=DIRTY` with zero
check runs. Both halves of H18's trigger were met and the repo owner approved
the move.

**And the cost is not only the rebase cycles — a conflicting PR can look fully
verified.** Measured the same day on **#1307: `pnpm run ci:checks` exited 5,
GREEN BUT STALE.** All eight checks passed while the PR was `CONFLICTING`, so
the eight green ticks described a `refs/pull/N/merge` commit that no longer
existed, and every GitHub surface read as ready to merge. That is the same
mechanism in its most deceptive form: not zero checks, which at least looks
odd, but a full set of passing ones about the wrong commit. `ci:checks`'s exit
5 is the only thing in this repo that says so.

### What was built

- **`docs/decisions/entries/`**, one file per entry, named
  `YYYY-MM-DD-<ticket-id>-<slug>.md`. Date first so a plain glob sorts
  chronologically; lowercase ticket id next so `ls` is readable without opening
  anything. The heading inside stays `## YYYY-MM-DD — <ID> (#<n>): …`, exactly
  the form the old file used, so the two halves concatenate into one document
  with one outline.
- **`docs/decisions/entries/README.md`** — the naming scheme, the template, the
  reading recipes, and what the move cost, sitting next to the files it
  describes.
- **`docs/decisions/history.md` frozen**, with a 16-line pointer appended at
  the very bottom and nothing else changed. **The new file's bytes begin with
  the base file's bytes** — 754 appended, `new.startswith(old)` True — measured
  against the merge base rather than inferred from a diff, and re-measured after
  each of the four rebases `main` forced during this ticket. (No absolute byte
  total is written here: it changes every time `main` appends, which is the same
  reason no entry count is written down either.)
- **`scripts/append-only-merge.py --check`** rewritten for the new shape — see
  below.
- `CLAUDE.md`'s two history sections, the `vola-ticket-sdlc` and `new-module`
  skills, the `ticket-manager` agent and `.gitattributes` rewritten to describe
  the new mechanics rather than amended around the old ones.

**The pointer is at the BOTTOM, and that is not a style choice.** An insertion
at the top shifts every line, and `history.md:NNNNN` references in the
closed-issue corpus have to keep resolving. #537's
`docs/decisions/history.md:17866-17899` still lands on
`## 2026-08-09 — Dependency drift finally detonated: …`, the entry it was
citing, byte for byte the same line it named at `origin/main`. #869's
`history.md:55733-55742` likewise. Both were re-checked after this branch was
rebased onto a `main` that had itself appended to the file — **and both are now
pinned in `FROZEN_LINE_ANCHORS`, so the promise is a check rather than a
sentence in a PR body.** That matters because the entry count cannot cover it:
a line inserted near the TOP shifts every reference below it and changes no
count at all. `--self-test` asserts exactly that gap
(`shape: and the pinned entry count alone does NOT catch it`).

### The claim, measured rather than argued

Three measurements already in this narrative for this area each found something
the argument had missed, so this one was built before it was written down.

A fresh clone of the branch — **no driver in `.git/config`, which is exactly
GitHub's situation** — two branches off one base, one entry file each, merged
sequentially into `main` with **no rebase of the second branch**:

```
### merge B into main — NO rebase, NO driver.
Merge made by the 'ort' strategy.
 docs/decisions/entries/2026-12-29-f98-branch-b-writes-an-entry.md | 3 +++
 1 file changed, 3 insertions(+)
exit=0
unmerged paths: []
```

Both entry files survive with their contents intact, and `history.md` is
untouched by either branch.

**The control is the part that makes it evidence.** The same two entries,
appended to the one shared file the pre-H58 way (`s.rindex` on the gap-list
heading), same clone, same absent driver:

```
CONFLICT (content): Merge conflict in docs/decisions/history.md
Automatic merge failed; fix conflicts and then commit the result.
exit=1
unmerged paths: [docs/decisions/history.md]
```

And the same pair put through `git merge-tree --write-tree`, which is the
operation that builds `refs/pull/N/merge` — i.e. the thing that actually
decides whether CI runs:

```
entries directory:  exit=0  tree=58098f0a89c860565d403f48be619546f52b9c17
one shared file:    exit=1  (three stages of docs/decisions/history.md)
```

The same case lives in `--self-test` permanently (`_entries_merge_cleanly`),
control included, so this is re-measured on every `pnpm run verify` rather than
being a transcript in a PR nobody re-runs.

**The one case git still conflicts on** is two branches choosing the same
filename, which needs two entries for the same ticket on the same day. Git
reports that as a visible add/add conflict and the fix is to rename one. A
merge driver must *not* resolve it by concatenation — two entries in one file
is itself a finding — which is why `docs/decisions/entries/` is deliberately
**not** routed through the driver in `.gitattributes`.

### What `check:doc-merge` now asserts, and what changed meaning

The old check made four assertions about `history.md`. None was deleted;
three changed meaning, four relocated to the per-entry file, five are new, one
was DELETED with a measured reason, and one became CONDITIONAL and will go
quiet without saying so. The last two of those are in this list because
`ac-verifier` caught the first draft of it asserting something false — the
draft called the conditional one "dropped" and "genuinely gone", and it is
neither; it still runs today and still prints `ok`.

**Still asserted on the frozen file, with their meaning changed** — they were
written to protect an append ("find the last anchor, insert above it, confirm
there is still one of them"), and now nothing appends, so the same three
assertions are a tripwire for an append that should not have happened at all:
exactly one line IS the `## Open items …` heading; it is the last `## ` heading
in the file; every dated entry heading is at `## ` (H26). They cost nothing and
catch exactly the slip a session reading a stale rule would make.

**Also still asserted on the frozen file**: no unterminated code fence, and no
committed conflict markers.

**New on the frozen file, because none of the above would notice the actual
new defect**: the freeze pointer is present exactly once with no entry below
it; the file holds exactly as many dated entries as it does at the merge base
with `origin/main`; and two line anchors cited by closed issues
(`FROZEN_LINE_ANCHORS`) still start with the text those issues quote.

An entry appended in the *old, correct* place satisfies every other assertion
the check makes — it lands above the gap list, leaves one heading, is at `## `,
and closes its fences. The pinned count is the only thing that notices, and
`--self-test` asserts both directions of that: the append is caught with
`expect_entries` set, and passes every pre-H58 assertion without it.

The anchors cover the defect the count cannot: **a line inserted near the top
changes no entry count and shifts every `history.md:NNNNN` reference below it.**
That is the promise this whole freeze rests on, and until the anchors existed
nothing enforced it — `ac-verifier` said so plainly and it was right.
`--self-test` asserts the gap itself, not only the fix:
`shape: and the pinned entry count alone does NOT catch it`.

**Relocated to the per-entry file**, because they were never really about one
80,000-line document — they were about the shape of an entry: the fence, the
H26 heading level, "no second `## Open items …` list", and the conflict
markers.

**New per entry file**, to make the directory's ordering a measured property
rather than a convention: the filename parses as
`YYYY-MM-DD-<ticket-id>-<slug>.md`, its date is a **real calendar date**
(`2026-13-45-…` matches the pattern and is not a date, and sorts after December
of its own year), and that date equals the date the entry's own heading claims.
A filename date disagreeing with the heading makes the ordering a claim rather
than a fact.

**New for the directory**: at least one entry file exists (every per-file
assertion is vacuous against an empty directory — "verify that it can PASS"),
the README is present, and no non-`.md` stray sits there being silently skipped.

**DELETED, with the reason, because deleting a guard needs one.**
`entries_problems` carried a directory-level
`[n[:10] for n in sorted(entries)] != sorted(...)` assertion claiming to catch
"lexical order is not date order". A fixed-width prefix of a lexically sorted
list is always sorted, so it was **true by construction and could not fire for
any input**. Its own comment claimed it would go red if somebody widened
`ENTRY_FILENAME`; `ac-verifier` measured that it would not — 200,000 random
names, zero findings, and replacing the condition with `if False:` left
`check:doc-merge` green. That is precisely the "two check-digit guards
validating arithmetic the code had just performed itself" entry in CLAUDE.md's
*Verify that a check can fail* list, written fresh. It is gone, and the
ordering property is now held by two assertions that CAN fire: the real
calendar date, and filename-date-equals-heading-date.

**CONDITIONAL, not dropped — and this is the honest version of a claim this
entry originally got wrong.** The live-file self-test case asserts that after
resolving a real two-sided change, `## Open items` is still the last `## `
heading. That is only meaningful for `history.md`, and a frozen file will never
see a two-sided change again. So the case now walks every attributed document
and the assertion is conditional on which one it found.

**It has not stopped running, and the first draft of this paragraph said it
had.** `history.md` is first in `ATTRIBUTED`, and branches cut *before* the
freeze still differ on it, so every run today still prints
`real docs/decisions/history.md … resolves` followed by
`` ok `## Open items` remains the last `## ` heading ``. It will stop, weeks
from now, when the last pre-freeze branch is gone — silently, because the case
skips rather than fails when it finds nothing. The skip message now names every
document it tried, which is the most this can do without inventing a conflict;
the decay is recorded here rather than claimed to be handled.

### What this cost, stated rather than glossed

**One greppable narrative.** CLAUDE.md's own first line sends every new reader
to `history.md` for full context, and a `grep` across one continuous document is
how the traps in it are actually found. The mitigation is two recipes, carried
in CLAUDE.md, in `history.md`'s own footer and in the directory's README:

```bash
cat docs/decisions/history.md docs/decisions/entries/*.md | less
grep -rn 'PATTERN' docs/decisions/history.md docs/decisions/entries/
```

That is a mitigation, not a replacement. `grep -r` over a directory is not the
same gesture: a match spanning two entries can no longer exist, because two
entries are no longer adjacent lines, so `grep -A20` across an entry boundary
now stops at EOF.

**The open-items list froze with the file.** Its own wording already scoped it —
it is the gap list *as of* 2026-12-22 — so freezing it is coherent rather than a
loss of the list, but it does mean there is no longer one place that answers
"what is open right now". An entry records what it leaves open in its own prose,
attached to the reasoning that produced it. If a single rolling list turns out
to be wanted, that is a ticket, not a thing to improvise into an entry.

**What was gained beyond the conflict, and it may be worth more**: the
`## Open items / known gaps as of this entry` anchor dance is over. For four
repairs CLAUDE.md explained how to insert before the *last* occurrence of that
string, because the file holds seven copies and only the last is a heading —
each repair adding another decoy by describing the trap. An entry in its own
file has no anchor to find and no decoy to be fooled by. The directory is also
*more* chronological than the file it replaces: `history.md` carries a
2026-09-30 entry below two dated 2026-12-22, and for most of 2026-12-29 its
LAST entry was dated 2026-09-15 while its NEWEST sat 400 lines above it.

### The rebase that happened mid-ticket, and what it demonstrated for free

While this was in flight `main` moved from `e0664ac3` to `eafd0217` — six PRs,
several of which appended to `history.md`. The rebase printed exactly what H18
said it would:

```
Rebasing (1/1)append-only merge: docs/decisions/history.md: both sides only
appended; kept both.
Successfully rebased and updated refs/heads/h58-entries-dir.
```

**That is H18's whole point, observed on the ticket that ends it**: the driver
resolved it locally, first try, and GitHub could not have, because
`.git/config` is not versioned. The pointer stayed at the bottom — git's own
anchor, not a heading this driver recognises — and the diff against the new
merge base is still 16 insertions and nothing else. The self-test now carries
both legs of that statement side by side: the same shared-file merge, same
repository, `WITH the driver registered, it resolves` and without it
`appending to one file still conflicts`.

**It also found a defect in this ticket's own check, which is the most useful
thing the rebase did.** The entry count started life as a pinned constant,
`FROZEN_ENTRY_COUNT = 707`. `main` then appended to `history.md` three times
while the branch was in flight — 707 to 708 to 710 — and each time the branch
needed a rebase **and a hand edit of the constant**. It went red correctly every
time:

```
- docs/decisions/history.md: 710 dated entry headings, expected exactly 708
  (frozen 2026-12-29, H58).
    An entry was added here. New entries are one file each under
    `docs/decisions/entries/`; nothing is appended to this file.
```

But a check whose upkeep is one manual edit per concurrent merge **is the H18
cost wearing a different hat** — worse than a conflict, in fact, because the
driver resolves a conflict and nothing resolves a stale constant. So the count
is now derived from the **merge base** with `origin/main`, which answers the
question actually being asked ("did this branch add an entry?") and needs no
upkeep at all. That is the pattern this repo already uses twice for the same
shape of question, and `check-tasks-integrity.py`'s `baseline_ref` already
contains the argument for the merge base over `origin/main`'s tip: a branch
merely BEHIND has added nothing, and comparing against the tip fails it for a
condition structurally incapable of harm. Both sibling checks also accept the
one blind spot this inherits — on a push to `main` the merge base is `HEAD`, so
the comparison is vacuous — and the line anchors are not blind to it.

**Any PR cut before the freeze that still appends to `history.md` will go red
the same way after this merges.** That is intended rather than collateral — the
finding names `docs/decisions/entries/` and the fix is to move the entry into a
file of its own — and it is the same accepted disruption as N149's
migration-numbering change, where a concurrent session mid-task is reading the
old rule and the cost was stated rather than hidden.

### Open questions this leaves

- **`docs/testing/functional-scenarios.md` still appends and still conflicts.**
  It is the other document every user-facing ticket edits, the driver still
  carries it locally and GitHub still cannot. The same move is available if it
  starts costing what `history.md` cost; nothing here presumes it will not be
  needed, and the driver's live-file case now watches that document instead.
- **A brief circulating on 2026-12-29 said `grep -c '^<<<<<<<'` answers 2 on a
  clean `history.md`.** Measured here, on this branch and at `origin/main`: it
  answers **1**, and so does each of `|||||||`, `=======` and `>>>>>>>` — four
  marker lines in total at 41623-41626, one of each kind, inside the N63 entry's
  code fence. `check:doc-merge` is fence-aware and does not report them; a raw
  `grep` is not. H50 (#1287) is the ticket; the number there should be 1 per
  kind.
- **Nothing stops a session appending to the frozen file before
  `check:doc-merge` runs.** The pinned entry count catches it in `verify` and in
  CI, which is as early as any check in this repo fires, but there is no
  pre-commit hook and this repo deliberately has none.
- **Byte-identity is not fully enforced, only the two directions that matter.**
  The merge-base entry count catches an appended entry; the two pinned line
  anchors catch a line inserted above line 17866 or 55733. **Rewording an existing entry's prose
  still passes**, and so does inserting a line between the anchors and the end.
  Pinning a hash of the whole file would close it and would also red on every
  legitimate typo fix, so it was not done; if the file is ever found drifting,
  more anchors are the cheap next step and a hash is the expensive one.
- **The live-file self-test case will go quiet on its own.** See the
  CONDITIONAL entry above. It skips rather than fails when no fetched branch
  carries a two-sided change to any attributed document, so the day the last
  pre-freeze branch disappears is the day that case stops asserting anything,
  and nothing will say so. A check that cannot succeed is the mirror of a check
  that cannot fail, and this one is half way there by construction.
