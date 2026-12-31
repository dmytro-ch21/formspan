## 2026-12-31 — T12 (#1382): a typo in `ci:checks` reported a red CI run, because argparse exits 2

`scripts/check-ci-checks.py` publishes its exit code as its interface. CLAUDE.md's
"CI can run ZERO checks" section enumerates the codes, the fleet's merge loops
branch on them, and the file's own `EXIT_ERROR` comment already refuses to let
two different answers share one number: *"'I could not ask GitHub' and 'GitHub
says nothing ran' are different answers with different remedies, and giving them
one exit code would blur the single signal this script exists to produce."*

It parsed its arguments with stock `argparse`, **which exits 2 on any usage
error** — the number this script publishes as `EXIT_FAILED`, "the checks ran and
something is red".

Observed 2026-09-11 while merging #1115, and re-measured on this branch
2026-12-31 before changing anything:

```
$ python3 scripts/check-ci-checks.py -- --pr 1115
usage: check-ci-checks.py [-h] [--pr PR | --sha SHA] [--self-test]
check-ci-checks.py: error: unrecognized arguments: -- --pr 1115
$ echo $?
2
```

`pnpm run ci:checks -- --pr 1115` is the habitual form from every other pnpm
script, and pnpm forwards the separator to this script literally, so the typo is
one a caller makes by reflex rather than by carelessness.

### Why it is a trap and not a nuisance

Both readings available to a caller are wrong, and the second is worse:

- A loop that branches on 2 reads a typo as a red check, and goes hunting a
  failure that never existed.
- A wrapper that treats only 0 as pass records the run as checked-and-not-green
  **when nothing was ever checked**. That is this file's own subject — absence
  read as an answer — arriving in the one place that decides whether code ships.

Nothing about it was visible from the inside: the script printed a perfectly
clear `unrecognized arguments` diagnosis on stderr, and a human reading the
terminal has no problem at all. Only a caller reading the number is misled,
which is exactly the population this script was written for.

### What changed

`EXIT_USAGE = 64` — BSD's `EX_USAGE` from `sysexits.h`, picked because it
collides with none of 0–5 — and a `UsageExitParser(argparse.ArgumentParser)`
whose `error()` prints the usage and the message to stderr, as argparse does,
then exits that code. **Changing the code must not cost the diagnosis**: a bare
exit would leave a caller a number and no way to fix the call, so the self-test
asserts the usage line is still printed.

Three details worth stating, because each was a decision rather than a default:

- **`error()` is argparse's single funnel.** An unknown flag, a missing value
  and a mutually-exclusive pair all route through it, so one override covers
  every usage failure this parser can have. `exit()` is also overridden, to
  coerce a status of 2 — defense in depth for a path `error()` does not funnel.
  No such path exists in CPython's argparse today; a future one calling
  `self.exit(2, ...)` directly would restore the exact collision, silently and
  with a green self-test.
- **`--help` and `--version` exit 0 and are untouched.** Help is not an error.
  The remap is on 2 alone precisely so it cannot swallow them, and there is a
  vector for that, below.
- **`main` builds its parser through a `build_parser()` factory, the self-test
  calls that same function, and the self-test also drives `main` itself.** A
  vector that constructed its own `UsageExitParser` would prove the class and
  nothing about the script. Same wiring lesson as the `pr_facts`/`resolve_pull`
  check added for H29 (#1113), which exists because a `pr_facts` that went back
  to a single read left every vector above it green. Why `main` is driven too
  is the subject of "What the gate caught in this change" below — the factory
  alone was not enough, and the first draft said it was.

`EXIT_MEANINGS` maps every code to what it means to a caller, and the self-test
scans the module for every `EXIT_*` name and asserts their **values** are
distinct and documented — so a future code cannot be added on top of an existing
one, which is the bug this entry is about in general form.

### What the gate caught in this change

Both gaps below were found by `ac-verifier` on this change's own `/pre-merge`
run, by measurement rather than by reading, and both are instances of the
failure the change exists to fix. They are recorded here rather than quietly
fixed, because what is interesting is that a fix written *with* CLAUDE.md's
"Verify that a check can fail" section open still shipped two guards that could
not fail.

**Gap A — the factory caught a change inside itself and nothing caught `main`
ceasing to call it.** The vectors all went through `build_parser()`, so
reverting the class inside that function turned four of them red, as intended.
But `main` is free to stop calling the factory altogether: the verifier replaced
`args = build_parser().parse_args()` with an inline plain `ArgumentParser`
declaring the same three arguments, and **every vector stayed green while
`pnpm run ci:checks -- --pr 1115` went back to exiting 2.** The fix had been
un-wired at the one joint the wiring check did not cover, and the
`build_parser` docstring asserted coverage it did not have. So `self_test` now
drives `main` itself — `sys.argv` set to a junk argv, `main()` called, the code
read off the `SystemExit`, `sys.argv` restored in a `finally` — and a `main`
that *returns* instead of raising is a failure too, since that would mean it
accepted the junk. Re-measured after the fix: the same mutation now produces
exactly one named failure, `usage/main(): exits 2 (EXIT_FAILED, 'the checks ran
and something is red') — the T12 collision, expected 64`.

The first attempt to reproduce that mutation was itself worthless and is worth
recording: inlining a parser that declared *no* arguments made `--self-test`
an unrecognized argument, so the self-test never ran and the stock parser's own
exit 2 was the only output. It looked like a caught mutation and measured
nothing — an apparatus that failed before reaching the thing under test.

**Gap B — the distinctness assertion was true by construction.** It read
`len(set(EXIT_MEANINGS)) != len(EXIT_MEANINGS)`, and a dict cannot hold a
duplicate key, so that half could never fire; only the hand-written
`EXIT_USAGE in {...}` half did anything. The verifier added `EXIT_NEW = 2` with
its own `EXIT_MEANINGS` entry and the self-test stayed green. This is
CLAUDE.md's "two check-digit guards validating arithmetic the code had just
performed itself, so they were true by construction" — arriving inside the fix
for a collision, in the guard written to prevent the next one. It now scans the
module's own `EXIT_*` names and groups them by value, which refuses that
mutation by name: `usage: exit codes collide: {2: ['EXIT_FAILED', 'EXIT_NEW']}`.
The scan carries a positive control of its own — fewer than seven constants
found means it is reporting an empty world rather than a clean one.

**And the `exit()` coercion had no witness at all.** Removing it left the
self-test green, which makes it read as dead code; "the tests still pass
without it" is a persuasive argument for deleting something load-bearing, and
CLAUDE.md says a guard whose outcome is redundant still needs a test. It has
one now: `build_parser().exit(2)` must raise `SystemExit(64)`.

**One process note, since it cost twenty minutes.** Two of these fixes were
written while a gate agent still held the worktree, and its mutate-and-restore
cycle silently reverted two doc edits made in that window — producing a
self-test run that reported the override as missing while the file on disk
plainly contained it. That is N91 (#432) exactly: a reviewer is read-only about
*fixing* and not about *writing*. The base commit existed, so nothing was lost;
the reading that mattered was comparing the tree against `HEAD` rather than
trusting either the red run or the file.

### Mutation-checked, seven ways

Per CLAUDE.md's "Verify that a check can fail". Each mutation was asserted to
have actually applied to the file before anything was run (`assert t != before`),
because a mutation that never landed makes the pass that follows measure
nothing — and each produced a **named failure, not a crash**:

| mutation | self-test says |
|---|---|
| `UsageExitParser` → `argparse.ArgumentParser` in `build_parser` | ``usage/pnpm's `--` separator: exits 2 (EXIT_FAILED, 'the checks ran and something is red') — argparse's default, which is the T12 collision; expected 64 (EXIT_USAGE)`` ×4 |
| `error()` exits silently, dropping the usage line | ``usage/pnpm's `--` separator: printed no usage line, only ''`` ×4 |
| `--pr` given `choices=["nothing"]`, so the parser refuses every real value | `usage/valid parse: `--pr 1115` must parse, got exit 64 / None — the usage vectors above prove nothing against a parser that refuses everything` |
| `exit()` remaps EVERY status, not just 2 | `usage/--help: exits 64, expected 0` |
| `main` inlines an equivalent plain `ArgumentParser` (Gap A) | `usage/main(): exits 2 (EXIT_FAILED, ...) — the T12 collision, expected 64` |
| `EXIT_NEW = 2` added with its own `EXIT_MEANINGS` entry (Gap B) | `usage: exit codes collide: {2: ['EXIT_FAILED', 'EXIT_NEW']}` |
| the `exit()` coercion removed | ``usage/exit() coercion: `parser.exit(2)` gave 2, expected 64`` |

The third is the positive control, and it is the one that matters most: without
it, every other vector is satisfied by a parser that refuses *everything*, which
would be green and useless — this repo's recurring apparatus trap, which the
"Verify that a check can fail" section exists because of. The fourth is the
over-broad-remap case: it is the only thing standing between the `exit()`
defense-in-depth and a version of this fix that breaks `--help`.

The restore afterwards was **confirmed by re-running the self-test and the
failing invocation**, not by grepping the file — N91 (#432) is why: a `grep`
there returned the right answer about a moment that had already passed.

Seven usage-exit checks in total, counted in the self-test's summary line beside
H27's, H29's and L17's.

### Untouched, deliberately

- **H27 (#1099)**: every GitHub call still goes through `gh_rest`, and the
  self-test's source check — exactly one `gh` subprocess in the file, and it is
  `gh api <path>` — still passes. This change adds no subprocess.
- **H29 (#1113)**: `resolve_pull`'s `mergeable: null` window, its retry delays
  and the `pr_facts` wiring check are unchanged.
- **`EXPECTED_CHECK_RUNS`** and the workflow derivation are unchanged; the PR
  check count does not move.

### What it leaves open

- **Nothing asserts that CLAUDE.md's exit-code list agrees with the constants.**
  The list is prose, and prose in this file has lagged the code at every change
  it has been through — the check-run count did it twice, which is why H24
  (#1094) removed the numeral rather than correcting it again. The honest
  mitigation here would be a check that reads `EXIT_MEANINGS` and asserts each
  code appears in CLAUDE.md's list; it is not written, and 64 will drift the
  same way if another code is ever added.
- **The other `scripts/*.py` gates have the same collision wherever their own
  exit codes are contractual.** This change fixes the one script whose codes a
  merge loop reads. `check:python` only parses, so nothing would notice.
- **`pnpm run ci:checks -- --pr <n>` still fails** — it is now *legible* rather
  than misleading, not accepted. Swallowing the separator was considered and
  rejected: a script that silently ignores an argument it does not understand is
  a worse failure than one that refuses, and `--` could just as easily precede a
  real mistake.
