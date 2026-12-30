## 2026-12-22 — H51 (#1288): the EOL guard Trivy could not be, because an unknown version reads as supported

H49 (#1286) moved `backend/Dockerfile`'s runtime base off `alpine:3.20` — eight
months end-of-life — and established the mechanism that let it sit there
unnoticed: **an EOL Alpine branch goes quiet, not loud.** Alpine's secdb records
fixes only, so a vulnerability never fixed on a branch is absent from the feed
entirely; the Trivy step keeps printing zero while the packages age. H49 fixed
the base and filed this ticket for the missing guard, deliberately rather than
smuggling an unverified one into a verified fix.

**The candidate was Trivy's `--exit-on-eol`, and it was measured and rejected.**
This is the finding, and it is the reason the ticket was worth splitting out.
Measured live against `aquasec/trivy:0.70.0` — the exact version
`aquasecurity/trivy-action@v0.36.0` pins, from its own `version` input default:

| image | log line | exit |
|---|---|---|
| `alpine:3.20` | `ERROR Detected EOL OS` | 1 |
| `alpine:3.21` | (EOL) | 1 |
| `alpine:3.23` | (supported) | 0 |
| `alpine:3.24` | `WARN This OS version is not on the EOL list` | 0 |

The last row is the whole problem. Trivy v0.70.0's `eolDates` map in
`pkg/detector/ospkg/alpine/alpine.go` **ends at `"3.23"`**, and
`pkg/detector/ospkg/version/version.go`'s `Supported()` returns `true` for any
version missing from it, with a comment reading `// can be the latest version`.
So 3.24's exit 0 does not mean "supported" — it means **"Trivy has not heard of
this branch"**, and those two are indistinguishable from the outside. Against the
tag this repo actually ships, `--exit-on-eol` is **inert**, and it would have
exited 0 identically for a branch that went EOL last week but postdates the
pinned Trivy build. Wiring it up and reading its green as coverage would have
been exactly the apparatus failure CLAUDE.md's *Verify that a check can fail*
section is about — and worse than no check, because it would look like coverage.
The ticket predicted this trap; the measurement confirmed it rather than assuming
it either way.

A second, smaller reason, since the ticket asked how the action passes the flag
through: **`trivy-action@v0.36.0` declares no `exit-on-eol` input at all.** Its
`action.yaml` maps a fixed allowlist of inputs to `TRIVY_*` environment variables
and its `entrypoint.sh` runs a bare `trivy image <ref>` with no extra flags, so
reaching the flag means either a `TRIVY_EXIT_ON_EOL` variable surviving
propagation into a composite action's steps, or a `trivy.yaml` through the
action's `trivy-config` input. **An earlier draft called the env var "the only
route in", which was wrong** — review measured the config-file route turning
`alpine:3.20` into exit 1 locally, so both routes reach trivy. Neither was ever
the deciding factor, and this is why that correction changes nothing: whichever
route is used, 3.24 is still missing from the version table at the other end.

**What landed instead, after four rounds of review killed the obvious design**:
`scripts/check-base-image-eol.py`. It reads **the OS Trivy reports for the image
CI actually builds** (`Metadata.OS`) and compares that branch against a vendored
snapshot of `alpinelinux.org/releases.json` — the source H49 used for every EOL
date in that Dockerfile's comment, and one that *does* know about 3.24
(`"rel_branch": "v3.24"`, `"eol_date": "2028-06-01"`; contract verified live,
HTTP 200, 43,381 bytes).

So the split is: **Trivy's facts, Alpine's dates.** Trivy is excellent at saying
which OS an image is; it is only its hardcoded EOL table that lags. A partial
cross-check of the two date sets, stated as measured rather than as it first
read here: of the 31 overlapping branches the snapshot agrees with Trivy's map
on 29, including the non-nominal dates (3.16 → 2024-05-23, 3.17 → 2024-11-22,
3.18 → 2025-05-09), and differs on two — 3.21 (Trivy 2026-12-05, Alpine
2026-11-01) and 3.22 (Trivy 2027-04-30, Alpine 2027-05-01). **An earlier draft
of this entry claimed agreement on *every* overlapping branch; that was false,
and review caught it.** Recorded because it is the same class of mistake as the
one the ticket is about: a verification sentence that reads like a measurement
and was not one. The conclusion is unaffected — the branches that decide it are
3.24 and 3.25, which Alpine knows about and Trivy does not.

It fails when the branch is past EOL, when it is within 60 days of it, when it
is **unknown to the table**, when the artefact is not a container image, and
when the scan does not say what the base is at all. Treating an unknown branch
as supported is *precisely the Trivy behaviour being replaced*, so unknown is
loud here and surfaces as a red check naming `--refresh` rather than as silence.

### The part worth reading: nine parser divergences in four rounds, and the deletion

**The first four versions of this check parsed `backend/Dockerfile` for `FROM
alpine:<tag>`. Review found NINE ways that parser disagreed with Docker's own
lexer, across four rounds, and every round the fix was "handle that case too".**
In order found:

1. **A `# comment` could swallow a continuation**, so a later `FROM` vanished
   and a helper stage was judged as the shipping one.
2. **Comments and blank lines INSIDE a continuation** terminated it for this
   parser and not for Docker.
3. **`AS` aliases resolved forwards**, so a later stage's name could satisfy an
   earlier `FROM`.
4. **Trailing-backslash parity was wrong from three up** — Docker continues on
   one and stops on two, three and four (measured against a non-existent image,
   so `pull access denied` proves Docker saw the `FROM`).
5. **`str.splitlines()` breaks on separators Docker ignores** — U+2028, U+2029,
   U+0085, form feed and vertical tab all built clean for Docker; Python saw
   five extra lines.
6. **`Path.read_text()` translates newlines**, so a lone `\r` — which Docker
   rejects as a malformed line, not a line break — read as a break here.
7. **A bare `rstrip()` strips Unicode whitespace**, so `\` + U+00A0 continued
   for this parser and not for Docker.
8. **A U+FEFF BOM desynchronised the validator from the parser** about whether
   line 1 was an `# escape=` directive.
9. **`syntax=` directives were not refused** — including the `//` comment form
   BuildKit also accepts.

**Finding 9 is not a bug, it is a proof.** A `syntax=` directive tells BuildKit
to use a *different frontend*, with its own parsing rules this script cannot
know, now or ever. There is no amount of parser work that handles it; it can
only be refused. Which means parity-chasing **terminates nowhere** — and that
reframes the other eight. Nine findings in four rounds was never nine bugs. It
was **one design choice — reimplementing another program's lexer —
manufacturing them at a steady rate**, with no round at which anyone could know
they had found the last one. Four of the nine were genuine silent passes
demonstrated end-to-end: a Dockerfile shipping `debian:bookworm` that this
guard waved through with `exit 0, Alpine 3.24 supported`.

**So the parser was deleted rather than hardened**, and the version number comes
from `Metadata.OS` instead. Measured, `aquasec/trivy:0.70.0`:

```
alpine:3.24  ->  ArtifactType container_image, Metadata.OS {"Family":"alpine","Name":"3.24.4"}
alpine:3.20  ->  ArtifactType container_image, Metadata.OS {"Family":"alpine","Name":"3.20.10","EOSL":true}
```

The entire class — continuation parity, `splitlines`, newline translation,
Unicode whitespace, heredocs, BOM, `escape=`, `syntax=` — **stops existing**
rather than being handled, because the input is now a JSON field instead of a
language this script has to lex in competition with the builder. There is no
round five available to find.

**And it judges the right object, though the first draft of this entry
overstated by how much — review caught it, which is the second overclaim this
ticket has produced and so is recorded rather than quietly edited.** The claim
was that the scan reporting `3.24.4` where the `FROM` line says `3.24` means a
parser "would have been reasoning about the wrong object". That is wrong as
stated: the gate reduces `3.24.4` to its branch `3.24` before judging, so for a
pinned minor tag both designs reach the *same verdict*. The patch float does not
change the answer, because the EOL date is a property of the branch.

What reading the built image actually buys is narrower and still decisive: it is
correct for a tag that carries no branch at all (`alpine`, `alpine:latest`), for
a base substituted through an `ARG`, for a base swapped to another distro, and
for any stage arrangement at all — because it asks the finished artefact what it
is instead of deriving it. And it needs no parser, which is the whole of the
preceding section. The honest summary: **the parser was not wrong about the
version, it was fragile about finding it** — nine times over.

Note too that `EOSL: true` appears for 3.20 and is **absent** for 3.24 —
Trivy's own end-of-service-life flag reproducing the inertness measured at the
top of this entry, in the same field this check now reads. Reading `EOSL`
instead of the branch would have rebuilt the original bug inside the fix.

**Where it runs changed with it.** The gate needs a built image, so it moved
from the `Scripts (Python)` job to the `backend` job, immediately after
`docker build` and **before** the gating vulnerability scan — so an EOL base is
still reported when the scan is red. `pnpm run check:base-image-eol` remains in
`verify` as `--self-test`: the decision logic, offline, with no Docker, which is
all `verify` can honestly assert about an artefact it does not build.

**The unknown state is red, which is this ticket's own lesson applied to its own
fix.** If `Metadata.OS` is missing, if the family is not `alpine`, or if the
report is for a filesystem rather than an image, the check fails and says which.
A guard whose "I could not tell" reads as a pass is the H49 bug rebuilt one
level up.

**Mutation-verified in both directions, against real scan output rather than
fixtures.** Two images were built from the runtime stage's own recipe (`FROM
alpine:X` + the same `apk upgrade --no-cache`), omitting the Go build, which
OOMs this host's 2 GiB Colima VM — reproduced identically on `origin/main`, so
it is the host, not this branch:

| scan fed to the gate | result |
|---|---|
| built `alpine:3.24` + `apk upgrade` | **exit 0** — "Alpine 3.24, supported until 2028-06-01 (527 days)" |
| built `alpine:3.20` + `apk upgrade` | **exit 1** — "reached END OF LIFE on 2026-04-01 (265 days ago)" |
| real scan, `Metadata.OS` removed | **exit 1** — base could not be determined |
| real scan, family → `debian` | **exit 1** — not Alpine, no EOL source |
| real scan, `Name` removed | **exit 1** — base could not be determined |
| real scan, artefact → `filesystem` | **exit 1** — not a container image |
| real scan, `Name` → `3.26.0` | **exit 1** — NOT IN the table |

Every refusal was produced by altering **one field of genuine Trivy output**,
with an assertion that the alteration actually changed the report — a mutation
that does not apply is indistinguishable from one that was caught, which is the
apparatus trap this ticket exists to close.

**What review caught that the checks did not, besides the nine.** The guard once
passed while covering nothing at all (`FROM alpine:3.24 AS certs` followed by
`FROM debian:bookworm-slim` → `exit 0, Alpine 3.24 supported`); a mutation claim
in an earlier draft of this entry named a line the rewrite had already deleted;
and an earlier `--from-file` flag was silently ignored without `--refresh`,
reading exactly like a passing run. None of those were caught by `verify`, CI,
or the self-test. All three are the same shape as the bug the ticket is about.

### And then the wiring was worse than any of the nine

**The `--from-scan` rework produced ZERO new parser findings** — four rounds and
nine findings, then none, which is the measured outcome of removing the lexer
rather than a prediction about it. But the same review round found something in
`.github/workflows/ci.yml` more serious than any of the nine, and it was a
defect in **where the gate was wired, not in what it computes**:

**The new EOL gate sat immediately in front of the pre-existing
`Container vulnerability scan (Trivy)` step, and GitHub Actions skips later
steps when an earlier one fails.** So a failing EOL check switched the CVE scan
off — in the exact state that most needs it. An end-of-life base is one whose
vulnerabilities have become permanent and unreported; that is H49's entire
finding. The guard's response to detecting it was to disable the enumeration of
what it had just warned about, and on a `push` to `main` that is a cycle with no
vulnerability scan at all.

The job still goes red, so nothing merges — but **"the gate is red" and "the
gate ran" are different facts**, which is the distinction this repo has a whole
hard-rule section about. The sharper risk is the one the day's own history
argues for: **nine defects were found in this script in a single day, and a
tenth causing a spurious failure would have silently suppressed a working CVE
gate** rather than merely being wrong on its own. So: **a new gate must never be
able to disable an older one.** The build step now carries `id: docker_build`
and the CVE scan runs on
`if: ${{ !cancelled() && steps.docker_build.outcome == 'success' }}` — gated on
there being an image to scan, not on what the EOL check concluded.

**And checking the paths rather than assuming them found a live bug.** The
`backend` job sets `defaults.run.working-directory: backend`, so the gate's
`run: python3 scripts/check-base-image-eol.py ...` resolved under `backend/`,
where that file does not exist: `python3: can't open file`. **A non-zero exit
that proves nothing** — the precise apparatus failure this ticket is about,
sitting inside the ticket's own fix, and indistinguishable from a working gate
by exit code alone. It needed `working-directory: .`, which
`check-api-tests.py` in the same job already carries for the same reason. Note
`trivy-image.json` is written by a `uses:` step, which job defaults do not
touch, so it lands at the workspace root and is read from there — the two paths
needed opposite treatments, which is why "it resolves today" was not an answer.

**A new failure mode came with reading another step's artefact**, and it is red:
a missing report, invalid JSON, a truncated file, non-UTF-8 bytes, and a JSON
document that is not an object all exit 1 with a message naming the cause
(measured, five cases). Running the script with no report at all, or with
`--from-file` but no `--refresh`, exits 2 rather than succeeding vacuously.

`EXPECTED_CHECK_RUNS` is unchanged at 8 — verified rather than assumed, since a
step-level `if:` changes no check-RUN count: the job is still one check run.

### The last round: the gate's own exit code was never measured

Two independent reviewers found the same two defects, which is worth more than
either finding alone.

**The self-test never exercised `main()`.** Every case called `evaluate()`
directly, so the exit code CI actually reads was unmeasured — and a reviewer
demonstrated it by mutating the failing `return 1` to `return 0`, after which
`--self-test` still passed AND a real EOL report exited 0. **A gate that could
not fail, inside the gate about gates that cannot fail.** The self-test now
runs the script as a process across eight cases (supported → 0, EOL → 1,
missing/invalid/non-object report → 1, no mode → 2, `--from-file` without
`--refresh` → 2, `--self-test` with `--from-scan` → 2), with an environment
guard so a child cannot recurse.

**A comment claimed an assertion that did not exist** — that the table must know
about the branch this repo is on. Removing `3.24` from the table left the
self-test green. The claim was dropped rather than implemented, because knowing
which branch is current means reading the Dockerfile, which is the design this
check exists without; a missing branch fails at the gate, which is where it
belongs. In its place the table is now asserted to have at least one
future-dated branch, which catches a table nobody has refreshed.

**`--self-test --from-scan <path>` silently ignored the scan and exited 0** —
the same shape as the `--from-file` guard added earlier in this ticket, which is
how it was recognised. The three modes are now mutually exclusive in argparse.

**And moving the gate into the `backend` job silently removed its self-test from
CI entirely**, which nothing noticed because `check-verify-chain` only checks
the CI-to-`verify` direction, not the reverse. Restored as a step in
`Scripts (Python)`.

Re-mutation-tested after the fixes, baseline green first and the restore
confirmed by re-running rather than grepping: five mutations, five killed —
`main()`'s `return 1`, `days < 0`, the artefact-type refusal, the non-Alpine
refusal, and the unknown-branch refusal (that last one dies via a `TypeError`
before its assertion is reached; the suite goes red either way, but the
mechanism is a crash and is recorded as such rather than counted as a clean
kill).

### The wiring fix, measured in a real Actions run rather than argued

The `if:` above is a claim about GitHub Actions' behaviour, and this repo's own
rules do not accept a claim about apparatus. So it was measured the only way it
can be: a throwaway branch forced the gate red in CI (rewriting the scanned
branch to `3.20.10` between the report step and the gate), opened as a draft PR
(#1302), read, then closed and deleted.

With the EOL gate **failing** — `Base image EOL check FAILED: ... Alpine 3.20
... END OF LIFE on 2026-04-01 (266 days ago)`, exit 1, a check failure with no
traceback rather than a crash — the `Backend (Go)` job's step conclusions were:

| step | conclusion |
|---|---|
| Build Docker image | success |
| Trivy report for the base-image EOL check (JSON) | success |
| PROBE force an EOL branch into the report | success |
| Base image is still a supported Alpine branch | **failure** |
| Container vulnerability scan (Trivy) | **success** |

**So the CVE scan ran with the new gate red**, which is exactly the property the
`if:` was added for, and the state the default step ordering would have
suppressed.

And the passing direction, on this PR's own run (#1301, all 8 checks green): the
gate printed `image base: Alpine 3.24, supported until 2028-06-01 (526 days).`,
the CVE scan succeeded, and the self-test step in `Scripts (Python)` succeeded.
Both directions are therefore measured in CI, not only locally — which matters
because every local measurement in this ticket ran against a *simulated* runtime
stage, the real image being unbuildable on this host.

### Re-checked at the rebase: the gate held, its self-test had a date bomb

Rebased onto `main` on 2026-12-29, after the H58 freeze, which is why this entry is its own
file rather than an append to `history.md`. The base is still `alpine:3.24`,
the action is still `trivy-action@v0.36.0`, and the vendored table matched the
live `releases.json` (33 branches, no difference). Real `aquasec/trivy:0.70.0`
reports: `alpine:3.24` passes the gate, `alpine:3.20` and `alpine:3.21` fail it.
(Scanned with `--scanners license`, which needs no vulnerability DB. Only
`Metadata.OS` is read.)

**The self-test would have failed from April 2028 on its own.** Its
process-level "supported base exits 0" case judged a hardcoded `3.24.4` against
the vendored table and today's date, so it would have turned `verify` and CI
red once 3.24 entered the 60-day window, including after the base had already
been bumped. Confirmed by moving 3.24's date in the table: self-test exit 1.
Those cases now run a copy of the script beside a table of their own, with
dates that do not age. The gate itself still reads the real table and the real
date.

**Left open:** the gate runs on `push` and `pull_request` only. If `main` goes
quiet, nothing re-asks the EOL question until the next push (the gap H48 closed
for `govulncheck`). The 60-day window softens this but does not close it.
