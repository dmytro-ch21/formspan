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
- **`main` builds its parser through a `build_parser()` factory, and the
  self-test calls that same function.** A vector that constructed its own
  `UsageExitParser` would prove the class and nothing about the script: `main`
  reverting to a plain `ArgumentParser` would leave it green. This is the same
  wiring lesson as the `pr_facts`/`resolve_pull` check added for H29 (#1113),
  which exists because a `pr_facts` that went back to a single read left every
  vector above it green.

`EXIT_MEANINGS` now maps every code to what it means to a caller, and the
self-test asserts they are pairwise distinct — so a future code cannot be added
on top of an existing one, which is the bug this entry is about in general form.

### Mutation-checked, four ways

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
