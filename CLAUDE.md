# VOLA — instructions for Claude Code

VOLA is a unified training and nutrition platform for BJJ athletes who also strength train and track nutrition — one athlete profile and calendar connecting BJJ, strength training, and nutrition, with deterministic, explainable cross-sport recommendations.

**Start here for full context:** the project narrative, in two halves — [docs/decisions/history.md](docs/decisions/history.md) (every entry up to 2026-12-29, **frozen**) and [docs/decisions/entries/](docs/decisions/entries/) (everything since, one file per entry). Read or grep both at once: `cat docs/decisions/history.md docs/decisions/entries/*.md | less`, `grep -rn 'PATTERN' docs/decisions/history.md docs/decisions/entries/`. New entries go in the directory and **never** in the frozen file — see "Keep the history log current". `docs/architecture/*.md` hold the current-state detail this file only summarizes.

## Repo map

- `backend/` — Go modular monolith, stdlib `net/http` (no web framework, deliberately). `cmd/api`, `cmd/migrate`, `cmd/seed`. `internal/modules/*` per domain, `internal/platform/*` for cross-cutting concerns (`auth`, `database`, `apihttp`, `llm`). Deep-dive on the `llm` platform package's provider/sentinel design: `docs/architecture/apps.md`.
- `apps/web/` — Next.js customer app, Clerk auth (prebuilt `<SignInButton mode="modal">`), Tailwind v4. Full Clerk/styling/routing detail: `docs/architecture/apps.md`.
- `apps/mobile/` — Expo + Expo Router, development build (`expo-dev-client`) since 2026-08-09, Clerk auth hand-built on the headless hooks, offline-first activity logging. Full architecture (auth flows, `AUTH_ROUTES`, offline sync): `docs/architecture/apps.md`.
- `apps/admin/` — Next.js admin console, same Clerk instance as `apps/web`, it writes shared content (`/content`), removes avatars (`/users`) and switches the year recap (`/recap`). Full ownership-model and write-path detail: `docs/architecture/apps.md`.
- `apps/mobile/lib/__tests__/` — jest (`jest-expo` preset), pure-logic + real-SQLite fixture tests, deliberately not component tests. Full test-execution mechanics (jest worker-count tuning for CI vs. local, the lint ratchet, fixture conventions): the `vola-testing` skill.
- `tests/functional/` — Playwright functional test suite (user-authored, in progress — evolving, don't assume its current shape without checking).
- `docs/testing/scenarios/` and `docs/testing/functional-scenarios.md` — recommended functional test scenarios per feature, meant to be translated into `tests/functional/` (or mobile's equivalent). New ones are one file each in `scenarios/`; the single file is frozen to additions (H61). Not `tests/functional/` itself — safe to update even when the test suite's own shape is uncertain.
- `contracts/public.openapi.yaml` — hand-maintained OpenAPI spec (not generated).
- `railway/*.toml` — per-service Railway config. **Only exists for services with real code behind them** — don't create a config for a service that has no binary/app yet.
- `docs/architecture/` — current-state docs (deployment, API conventions, per-app architecture in `apps.md`). `docs/decisions/history.md` + `docs/decisions/entries/` — the project narrative, frozen file plus one-file-per-entry directory (H58).
- `assets/brand/` — the VOLA brand kit, and the **source of truth** for brand identity: logos, app-icon and splash masters, 25 UI icons, and `design-tokens.json`. All SVG — the rasters in `apps/mobile/assets/images/` were *exported* from these by hand, and there is no generator script, so edit the SVG and re-export, never the PNG. `pnpm run check:brand-rasters` (in `verify` and CI) holds that: each raster's bytes are pinned, and each must still depict its master within a measured tolerance. `scripts/brand-rasters.json` lists every raster, its master, and the re-export steps. UI icons use `currentColor`, so recolour via CSS/props rather than by forking the file.

## Which platform gets a feature (hard rule)

**MOBILE FIRST. Everything must be manageable on the phone. Web is the
complementary surface where some of it gets richer.**

**Set by the user 2026-08-19, and it REPLACES the rule this section used to
open with** — "an in-progress session is a phone thing, the web app is for
planning and analysis". Their words: *"we have to have the mindset of mobile
first, we target people using only phones and have a complimentary web app that
is a bit more advanced. but everything should be managable on the phone."*

The old rule read as a **split**: some jobs belonged to the phone and others to
the desk. That is now wrong in one direction and still right in the other:

- **Wrong**: nothing may be phone-*impossible*. An athlete who never opens the
  web app must be able to run the whole product. If a job can only be done at a
  desk, that is a gap, not a design.
- **Still right**: the phone gets the version that answers the question in the
  moment, and web may carry a richer one. Deeper analysis, wide tables, side-by-
  side comparison and bulk authoring can be *better* on web — they may not be
  *only* on web.

The test changed accordingly. It used to be "which of the two is this?" It is
now: **"can an athlete with only a phone do this at all?"** If no, build the
phone version — however reduced — before or alongside the web one.

**What produced it**: `nutrition-design.md` §5 put target-setting on "one web
screen". So a user looking at a 2,700 kcal target on their phone had the
derivation in front of them and **no way to disagree with it**, because manual
entry existed only on web. That is the failure this rule now forbids: the
reasoning was reachable and the action was not.

**Consequence for §5 and anything like it**: a doc that assigns a capability to
web *exclusively* is superseded on the exclusivity, not on the design. §5's
three sections are still the right three sections; "one web screen" is now "one
screen on each, and the phone's may be smaller".

- `scripts/generate_sounds.py` — the **sonic** identity, same relationship to the app that `assets/brand/` has: the sounds are synthesised, not sampled, and the script is the source of truth. It renders a 17-sound family (F# pentatonic, four struck voices — `glass`/`bell`/`marimba`/`pad`) but the app bundles only the ones listed in `BUNDLE` (eight so far), under the filenames `apps/mobile/lib/sounds.ts` already `require`s. The rest go to a gitignored `assets/audio/` for auditioning; adding one to the app is three lines (`BUNDLE`, `SOUND_NAMES`, and the matching `require` in that file's `SOURCES` — `SoundName` derives from the array and `SOURCES` is keyed on it, so extending one without the other fails typecheck). **This is the one script that is not stdlib-only** — it needs numpy and ffmpeg, which is what buys the convolution room and per-partial voicing. Nothing in CI or `verify` imports it, so that is not a pipeline dependency — `check:python` only `ast.parse`s. **`--check` needs numpy and ffmpeg too**: it re-renders every sound and byte-compares rather than hashing against a manifest, and it reports drift without ever failing. Levels are intentionally unequal (−19 dBFS for a tap, −4 for rest-over); do not "fix" that by normalising them together.
- **Mobile** owns live logging: recording sets mid-workout, the rest timer, swapping an exercise because the rack is taken. These are done standing up, one-handed, with 20 seconds between sets.
- **Web** owns authoring and review: building templates (two-pane, catalog always visible), reading history back, and the analytical surface. It can also start, review and correct a session — those are desk activities — but it does **not** get in-workout affordances. A rest countdown on a desktop you are not standing next to is decoration.

~~This was re-litigated per feature for a while; it isn't open.~~ **Superseded by the mobile-first rule above.** The two bullets remain a good description of where each surface is *strongest* — a rest countdown on a desktop is still decoration, and a two-pane template builder is still better with a keyboard. They are no longer a licence to make something phone-impossible. When adding to the session flow, say in the history entry how it is reachable on a phone.

**One carve-out, added 2026-08-17 for N5, and it is narrow on purpose.** A
*trend you read in three seconds to decide something* is not analysis, it is
decision support — and the decision it supports is usually made away from a
desk. "Am I losing weight fast enough" is answered in a supermarket, not in a
spreadsheet. So a small read-only chart may live on mobile when **all** of these
hold:

- it answers ONE question, with no metric picker;
- the decision it informs is made while away from a computer;
- the comparable, exportable, correlate-it-with-training-load version still
  lives on web, and this is not a step toward moving that.

`apps/mobile/app/checkin/trend.tsx` is the first and currently only instance.
The test is the three bullets, not "is it a chart" — the moment one grows a
second metric or a **date-range picker** it has become the web screen and
belongs there.

**AMENDED 2026-08-19, by the user, and the reason matters more than the
change.** The first bullet used to forbid **axes to read values off, tooltips
and zoom** as well. Those three are struck. The rule was written to keep
*analysis* off the phone and it did something else: `trend.tsx` is 105 lines
with no axis labels, no value labels and no point labels at all, and the user's
verdict on it was "pretty much useless". A chart you cannot read a number off
does not answer one question in three seconds — it answers none, and the
athlete goes to a desk anyway, which is the outcome the carve-out existed to
prevent.

So a mobile trend chart **may** now carry: value-readable axes, a label on the
first and latest points, a dashed projection to a dashed goal line, a delta
against a stated period, and a list of the entries behind it. **What still
disqualifies it is unchanged and is the whole rule**: a second metric, or a
date-range picker — a control that lets the athlete choose a start AND an end,
which is comparison, and comparison is still the web screen's job. Preset
windows that all END TODAY (`1W 1M 3M 6M 1Y All`) were always allowed and still
are; that paragraph below was already explicit and is unchanged.

The other two bullets — the decision is made away from a computer, and the
comparable exportable version still lives on web — are untouched and still
both have to hold.

**A fixed zoom toggle is not a date-range picker**, and the distinction has to
be stated or the first instance fails the rule that blesses it: week / month /
year are three preset windows that all END TODAY, which is one question asked at
three depths. A picker is one that lets the athlete choose a start and an end —
that is comparison, and comparison is the web screen's job.

Logging and authoring are unaffected; this changes nothing about where a session
is run from.

## Backend module pattern

Every domain module follows the shape of `internal/modules/profile/` — read it as the reference implementation before adding a new one:

- `<name>.go` — domain struct(s) + a `Repository` interface (`Get`/`Create`/`Update`/etc.)
- `postgres.go` — the Postgres-backed implementation. Domain errors (`ErrNotFound`, `ErrAlreadyExists`, `ErrInvalidInput`) get translated from Postgres constraint violations (`pgconn.PgError` codes) — never let a raw SQL error escape the repository.
- `handler.go` — HTTP handlers using `internal/platform/apihttp.WriteJSON`/`WriteError` for every response. Never hand-roll JSON writing or error shapes here.
- A migration in `backend/migrations/` (plain versioned SQL, `golang-migrate` — `NNNNNN_description.up.sql` / `.down.sql`).
- **Adding a column to `exercise`'s `updateWithin` has silently blanked data three times.** `load_mode` (migration 000052), `implements` (000057) and `note` (000061) each added the column to the SET clause, which made `Restore` overwrite an authored value with an empty one — and `writeWithRevision` then recorded the wipe as a legitimate revision, so the damage looked like history rather than a bug. **All three were caught in review; none was caught by the suite**, and the guard documenting the mechanism was sitting right there each time. Nothing structural prevents a fourth: if you add a column to that function, write the restore-path test before the migration.
- An integration test (`postgres_test.go`) gated on `TEST_DATABASE_URL`, skipping gracefully if unset. **Gotcha:** if the test needs `pool.Close()`, register it via `t.Cleanup`, not `defer` — and register it *before* any other `t.Cleanup` that still needs the pool open (`t.Cleanup` runs LIFO, strictly after all `defer`s in the function have already fired; a `defer pool.Close()` closes the pool before any `t.Cleanup` gets a chance to use it).
- Wired into `cmd/api/main.go` under `/v1`, and a matching entry in `contracts/public.openapi.yaml`.

## REST / OpenAPI conventions

Full detail: [docs/architecture/api-conventions.md](docs/architecture/api-conventions.md). The essentials:

- Every route is prefixed `/v1`.
- Every error response is `{"error": {"code": "...", "message": "..."}}` — codes are part of the contract (`invalid_input`, `unauthorized`, `not_found`, `already_exists`, `internal`); messages are not (don't pattern-match on them). Unmapped/unexpected errors log server-side and return a generic message only — **never leak raw internal error text (e.g. database errors) to the client.**
- JSON is snake_case, matching Postgres columns 1:1. Timestamps are RFC3339.
- Any new endpoint needs an entry in `contracts/public.openapi.yaml` (validate with `pnpm run lint:openapi`).

## Git / PR workflow (hard rule)

Every change goes on a feature branch — **never commit directly to `main`.**

**One agent, one branch, one worktree, and a clean tree at both ends. Always —
not only when the primary checkout looks busy.** This used to say "if the
primary working directory has uncommitted changes that aren't yours to touch,
use a worktree instead", and a conditional rule is one every session gets to
talk itself out of. Measured on 2026-08-08: **nine trees, four of them dirty,
carrying 39 uncommitted files between them** — including the primary checkout,
sitting on somebody's feature branch with 18 uncommitted files in it. Nobody
decided that; it is what "share the tree when it seems fine" adds up to.

So, every time:

1. **`git fetch origin` first, and branch from `origin/main`** — never from
   whatever HEAD happens to be. A branch cut from another session's
   half-finished work inherits it, and you will not notice until the diff is
   full of changes you cannot explain.
2. **Work in your own `git worktree`** under `.claude/worktrees/<short-name>`,
   never in the primary checkout. The primary is shared: other sessions read
   it, and it is the tree device builds are normally run from, because it is
   the one that has `apps/mobile/.env.local` (a worktree needs that copied in
   first — see the `EXPO_PUBLIC_*` trap below). Leaving it dirty or parked on
   a feature branch therefore breaks somebody else's work, not yours.
3. **Start clean and finish clean.** `git status --short` should be empty
   before you begin and after you are done. Commit your work or discard it;
   do not park it in a shared tree for later.
4. **Touch only what your task is about.** Shared config — `.claude/*`,
   `docker-compose.yml`, another app's files — is not yours to edit in
   passing. If you genuinely must (a temporary preview entry, say), restore it
   and *verify* the restore rather than assuming it.
5. **Every NEW migration is versioned by a UTC timestamp, not the next
   sequential number.** `YYYYMMDDHHMMSS_description.up.sql` /
   `YYYYMMDDHHMMSS_description.down.sql` — 14 digits, UTC, to the second, e.g.
   `20260907143022_add_biometric_note.up.sql`. Generate it fresh, right before
   you write the migration — `date -u +%Y%m%d%H%M%S` — never reuse one from an
   earlier session or a stale branch.

   **This replaced sequential numbering (N149, #553) because two agents
   branching from the same base could independently claim the same "next"
   number** — this repo lost an afternoon to exactly that once (see the
   `000043` account below, kept as history). A shared counter needs
   coordination; a timestamp needs none — every agent's own clock is already
   enough, and this repo now runs several agents on the board at once (see "At
   most three at once" above).

   **Existing sequential migrations (`000001` through roughly `000095`) are
   UNTOUCHED — this is not a renumbering and never will be.** Renumbering
   history would break every already-applied database's `schema_migrations`
   row, for zero benefit. New work simply stops extending the sequence and
   starts using timestamps instead.

   **The two schemes coexist correctly, in the same directory, forever, with
   no transition logic — because golang-migrate compares versions as a plain
   integer, never as a filename.** Verified directly against the vendored
   source (`golang-migrate/migrate/v4@v4.19.1`), not assumed: `Migration.Version`
   and `Migrate.Version()` are Go `uint` (64-bit on every platform this repo
   builds for), `source/parse.go`'s own filename parser extracts the version
   with `strconv.ParseUint(_, 10, 64)`, and the Postgres driver's
   `schema_migrations` table declares `version bigint` (signed 64-bit,
   comfortably wider than any 14-digit value). A 6-digit sequential version
   tops out at `999999`; a 14-digit timestamp version starts at
   `10000000000000`. The smallest possible timestamp version is therefore
   always larger than the largest possible sequential one, so the very next
   migration ever created — timestamp-based — is automatically "highest",
   continuing the exact directional guarantee the old rule provided. This
   repo's own `migrateguard` package (`backend/internal/platform/migrateguard`)
   already parsed filenames with `strconv.ParseUint(digits, 10, 64)` before
   this change, so nothing there needed editing either — it was 64-bit-safe by
   construction.

   **The silent-skip trap is UNCHANGED, and this paragraph is not weakened by
   any of the above.** A migration numbered below the database's current
   version is still SILENTLY SKIPPED, and `migrate up` still prints `done` and
   exits 0. golang-migrate tracks one integer and applies only what is
   strictly above it; the filenames look like a list, the tool sees a number.
   Measured 2026-08-19 on a database migrated from `main`: version 66, add a
   `000065`, run `up` → `"migrate: up: done"`, exit 0, **version still 66, the
   new columns absent**. No error, no warning, no dirty flag — the one output a
   deploy checks says it ran. **Re-measured 2026-09-07 against the NEW scheme,
   live, with the real `golang-migrate` CLI and a real Postgres**: apply
   `20260907120000_init` (version recorded: `20260907120000`), add
   `20260907110000_add_column` — a genuinely earlier timestamp, the shape a
   hand-typed or clock-drifted version would take — run `up` again →
   `"no change"`, exit 0, version still `20260907120000`, the column never
   added. Structurally identical to the 2026-08-19 measurement; a timestamp
   makes landing below the current version far less LIKELY by accident (`date
   -u` is always "now"), but does not make it impossible, and this is why: the
   guard has to be about the number, not the format. See N149's
   `docs/decisions/history.md` entry for the full transcript.

   **The `Backend (Go)` CI job still cannot catch this** — it migrates a
   throwaway database that starts at zero and applies everything in order, so
   a too-low version is invisible there and stays green forever, exactly as
   before. **What newly catches the mistake, before merge, is a separate
   check: `scripts/check-migration-versions.py`** (`pnpm run
   check:migration-versions` — in `verify` and in the `Scripts (Python)` CI
   job, not the `Backend (Go)` one). For every migration file new in a branch
   (absent at the merge base with `origin/main`), it asserts the version is
   STRICTLY ABOVE the highest version already at that merge base — which is
   precisely "would this be silently skipped" turned into a question askable
   before anything is deployed. It also refuses an unpaired
   `.up.sql`/`.down.sql`.

   **Two DIFFERENT residual risks need two DIFFERENT mechanisms, and they must
   not be conflated — an earlier draft of this section did, and review
   (`ac-verifier`) caught it.** The merge-base check above is a genuine
   pre-merge gate, but it is blind, BY CONSTRUCTION, to one case: two PRs,
   each adding a migration under a DIFFERENT filename, whose 14-digit
   versions happen to collide (the one mode a timestamp does not close — two
   agents in the same wall-clock second). Neither PR's own diff contains a
   duplicate on its own, two different filenames merge into git with **no
   textual conflict**, and this repo has no merge queue and no branch
   protection requiring a branch be up to date before merging (verified via
   the GitHub API — no `required_status_checks`, no `mergeQueue`) — so
   nothing forces either PR to re-check against the other's content before
   landing. **CLAUDE.md's "CI can run ZERO checks" section's rebase-forcing
   mechanism does NOT cover this case** — it fires on a git-level conflict,
   and two distinct filenames never produce one. Relying on it here would
   have been the same "asserted, not verified" mistake this file's own
   "Verify that a check can fail" section warns about, and was caught the
   same way that section recommends: by trying to reproduce the failure
   live rather than trusting the argument.

   **What actually closes this gap is `ci.yml`'s pre-existing `push:
   branches: [main]` trigger**, which every job — including the `scripts` job
   this check lives in — already runs under, with no per-job restriction to
   `pull_request` only. `check-migration-versions.py`'s duplicate check scans
   the WHOLE `backend/migrations/` directory unconditionally, not just a
   branch's new files. So the instant the SECOND colliding PR merges to
   `main`, that push retriggers the same CI job, and it goes red immediately,
   naming both files — not "before merge" in the literal sense the ticket
   asks for (nothing can be, without a merge queue this repo deliberately
   didn't build), but the closest available equivalent: caught within the
   same CI cycle the merge itself triggers, before Railway's pre-deploy
   `migrate up` would ever run against that commit. Verified live,
   2026-09-07: two branches off one base add `20260907120000_add_foo` and
   `20260907120000_add_bar` respectively (colliding version, different
   names); merging both sequentially is git-clean, no conflict; the
   merge-base check alone reports nothing (confirming the blind spot above),
   but the SAME script's whole-directory scan reports the collision by name
   the moment it is run against the merged state — i.e., on the very next
   `push`-to-`main` CI run. N149's history.md entry has the full transcript.

   **This is a disruptive documentation change, on purpose, and the cost is
   accepted rather than hidden.** Other sessions in this repo's fleet may be
   reading the OLD sequential-numbering rule right now, mid-task, while this
   change is in flight. That is not a bug this change causes: a sequential
   migration a concurrent agent branched before this merged still applies
   correctly after this merges (sorted correctly, per the numeric-coexistence
   argument above) — it is only that agent's *next* migration, after it
   rebases past this commit, that should use the new scheme.

   **A gap in the OLD sequence is still not free space**, for exactly the
   reason it never was: it is a number only a database that has not yet
   reached it can ever apply. `main` still has a permanent harmless hole at
   `000065`; leave it there. (The new scheme has no equivalent notion of a
   "gap" — a timestamp is never claimed out of a shared, ordered list, so
   there is nothing to leave a hole in.)

   **Historical, kept for the reasoning it carries:** two branches once picked
   the same sequential number, `000043`. golang-migrate does not resolve that
   — it refuses to start at all, breaking CI, local dev and every deploy — and
   the collision was **invisible in `git diff origin/main...HEAD`**, because a
   three-dot diff uses the merge base, which predates the other branch; it
   only existed in the merged tree. This is the exact failure mode timestamps
   were adopted to make astronomically unlikely rather than merely
   discouraged, and `check-migration-versions.py`'s duplicate check is what
   now catches it mechanically if it ever happens again, under either scheme.
6. **Clean up after the merge**: `git worktree remove <path>`,
   `git worktree prune`, `git branch -D <branch>`. Stale worktrees pin stale
   branches, hide dirty state, and make `git worktree list` useless as a
   picture of what is actually in flight.

Before every push, run the checks your change can affect — **one command**:

```bash
pnpm run verify:affected
```

**Set by the user 2026-12-29:** *"decrease the tests run only to those that
actually affect and test an area affected."* It reads what changed since
`origin/main`, runs the matching links of `verify`, only the mobile tests that
reach your files (plus the ones that scan source from disk), and only the Go
packages that import what you touched. A file it has no rule for, a lockfile or
a workflow runs the whole chain.

**A pull request runs at most 100 tests** (2026-12-30, the user: *"lets drill
down to 100 max most important"*). `scripts/bat.py` lists them by name and fails
if one is renamed, removed or skipped, or if the list passes 100; type checks
and app builds are unchanged, lint runs once, and the server's Docker image is
built and scanned nightly, and on a pull request only when the image's inputs
change. Everything else, including web, admin and engine
tests, runs nightly on `main` (`.github/workflows/full-suite.yml`), which opens
an issue when it fails. So a break outside the list merges and shows up the next
morning. A check with no rule in `scripts/verify-affected.py` runs on every
change; add a rule there only to let it be skipped. The full `pnpm run verify`
below stays for when you want it.

`verify` stops at the first failure, which is the point. Running them as separate
lines has twice let a **failing typecheck scroll past and the commit happen
anyway** — once on the test-runner PR, once on PR4a — because a newline is not
a dependency. If you run individual checks while iterating, still run `verify`
before pushing.

Deliberately not included — each is slow or needs setup, and CI covers them:

```bash
pnpm run test:api:unit                                 # skips gracefully without TEST_DATABASE_URL
pnpm run test:api:integration                          # needs TEST_DATABASE_URL — FAILS (not skips) if unset, see #546
pnpm run test:api:all                                  # test:api:integration + fails on any unexpected skip; nightly CI runs this
pnpm run build:web && pnpm run build:admin             # slow; CI runs both
docker build -f backend/Dockerfile backend             # if Docker/Colima is available
```

**Three backend test gates, not one, since N169 (#546).** `go test ./...`
against a package whose `TestMain` routes through `internal/platform/testdb`
looks IDENTICAL whether every Postgres-backed test genuinely ran or every one
of them silently skipped for want of `TEST_DATABASE_URL` — same `ok`, same
exit 0. That has never bitten a human contributor, because CI has always
provided a database; it is exactly the trap an autonomous run cannot see past
if it only reads the exit code. `test:api:unit` is the old `test:api`,
renamed, unchanged, and still deliberately silent about a missing database.
`test:api:integration` fails immediately, naming `TEST_DATABASE_URL`, if it is
unset — no `go test` invocation even starts. `test:api:all` is that plus a
parse of `go test`'s own `-json` skip events: the backend suite has exactly
one legitimate skip (`TestLiveComplete`, gated on `LLM_LIVE=1` because it
spends real money), and any OTHER skip — a renamed or newly-disabled
integration test, say — fails the gate rather than reading as green. **Any
agent or automated run doing backend integration work must call
`test:api:all`, never a bare `go test ./...`.** `scripts/check-api-tests.py`
is both scripts' implementation; `backend/internal/platform/testdb`'s
`RequireEnv` (`REQUIRE_TEST_DATABASE`) is the same "fail rather than skip"
enforced a second time, from inside `TestMain`, as defense in depth if a
future caller invokes `go test` directly with that variable rather than going
through the wrapper. None of the three belongs in `verify`, for the same
reason `test:api` never did — see the reasoning already given for it just
above this list, which the `check:verify-chain` script now checks for.

**`typecheck:mobile` starts a Metro dev server first, and that is not a
mistake.** `pnpm run routes:mobile` (`scripts/generate_route_types.mjs`) boots
Expo, waits for `.expo/types/router.d.ts`, and stops it — 3–6s (3.5s local, 5.5s measured on a CI runner). Expo
Router's typed routes are what make `router.push('/nope')` a type error, and
they are GENERATED by the dev server into a gitignored directory: without this
step a clean checkout type-checks route literals against a loose `Href` and
passes everything, which is how a button pointing at a route that never existed
shipped (N32). There is no `expo typegen` in SDK 57 and `expo export` does not
write them — both measured. If the step fails, `typecheck:mobile` fails; a
generator that quietly produced nothing would restore the silence it exists to
end.

**Two sessions can run it at once, as of N45 (#333)** — it used to pin port
8099 and the second concurrent `verify` died. It now binds port 0 and reads the
assignment back, so the kernel picks; `EXPO_TYPEGEN_PORT` pins one anyway for a
run you need to find in `lsof`, and a pinned port is never retried. Worth
knowing if you ever see it fail: the symptom was never the `EADDRINUSE` it
looks like — Expo notices the busy port and asks `Use port 8100 instead?`, then
dies because `CI=1` makes it non-interactive, so grepping the logs for
`EADDRINUSE` finds nothing. Measured both ways: two concurrent runs of the old
script still reproduce it, two of the new one both pass on adjacent
kernel-assigned ports.

**A new check is one `package.json` script, and nothing else** (H61, #1345).
Name it `check:`, `lint:`, `typecheck:`, `test:`, `fmt:`, `vet:` or `build:`
and put it **in its alphabetical place** in `scripts`. `verify` is
`scripts/verify.py`, which runs every script so named; a plain-Python check also
joins CI's `Scripts (Python)` job without an edit to `ci.yml`
(`verify.py --python`). A check that needs Node or Go still needs a step in the
CI job that has that toolchain. **Never hand-list checks in `verify` again**:
that one line made any two branches adding a check conflict.

`check:verify-chain` fails when a gate stops running: a gate at the merge base
with `origin/main` that is gone (retire one by naming it in `RETIRED_GATES`
with the reason), one the runner skips, a `verify` script that is anything but
the runner, or `scripts` out of order. A gate kept out of `verify` goes in
`ALLOWED_OUTSIDE` there, with a reason, and CI must run it. And note `fmt:api`
has to *test* gofmt's output: `gofmt -l` prints offenders and still exits 0.

**What `check:verify-chain` covers, and what it could not see until H46
(#1276).** It asserts that every gate declared as a `package.json` script is
run by `verify` — which is a real invariant. What it read was `ci.yml` **and nothing else**, so three gates
that are standalone PR-triggered workflows were structurally invisible to it:
`Dependency review`, `Secret scan (Gitleaks)` and `Ready PRs contain work`.
A green local `verify` therefore said less than it read.

That hid a HIGH npm advisory on #1275: pinning `eas-cli@24.8.0` pulled in
`joi@17.11.0` transitively with two of them, local `verify` was green on
everything the branch touched, and the failure appeared only as a red check in
CI — noticed because somebody read the checks rather than trusting the local
run. (`main` has no `required_status_checks`, verified via the API, so a red
dependency review blocks nothing mechanically either; it needs a human to
look.)

Now the check reads **every** workflow, finds every job that produces a check
run on a pull request, and requires each to be either part of `ci.yml` or
listed in `CI_ONLY_JOBS` with the reason it cannot be run locally. Adding a
fourth PR-triggered workflow without doing one or the other fails it. Two
things about how it decides, because both are easy to get wrong:

- **It cross-checks `EXPECTED_CHECK_RUNS` in `scripts/check-ci-checks.py`
  against its own parse.** The two derive the PR check count from different
  places, so a disagreement means one of them is stale and neither can be
  trusted until it is resolved. A new PR job therefore reds this check until
  that constant is bumped in the same commit — the same deliberate cost
  `check:ci-detector` already imposes.
- **Its workflow reader is line-based and therefore fragile**, because these
  Python checks are stdlib-only on purpose (`verify` needs no Python toolchain
  and the CI job needs no `setup-python`). So it carries a positive control:
  three jobs it MUST find, or it reports the reader as broken rather than
  reporting an empty world. Without that, a reader that silently matched
  nothing would make the whole section vacuous — *this file's own
  absence-reads-as-answer failure, relocated into the check written to close
  it.*

**`check:new-advisories` is the local half of `Dependency review`, and it is a
DIFF gate for a measured reason.** The obvious fix — `pnpm audit
--audit-level=high` in `verify` — was measured against `main` and reports **54
high and 6 critical**, every one transitive through Expo's own toolchain
(`@expo/cli` → `node-forge` and friends) and none of them anything this repo
chose. A gate that is red on `main` the day it ships is one somebody deletes
within a week, taking the problem with it, and the deletion looks like
unblocking. `actions/dependency-review-action` avoids that by comparing the
PR's base to its head and reporting only what the PR *introduces*, so the local
equivalent does the same: it diffs `pnpm-lock.yaml` against the merge base and
checks only the packages the branch adds. Pre-existing advisories on the base
are deliberately not counted. It is an approximation of the CI job, not a
replacement — npm only, and it needs the registry, so it fails rather than
passing when the advisory source is unreachable.

**`scripts/*.py` is parsed now** (`check:python`, plus a `Scripts (Python)` CI
job) — it was not for a long time, and *nothing* in the repo read a `.py` file:
no CI step, no `verify` link, no ruff/pyproject config anywhere. The content
pipeline is Python and the importer is run rarely, at exactly the moment being
wrong is expensive. This is only a **syntax** floor, and the distinction
matters: `scan-library.py`'s corpus double-count survived for months and a
parse check would not have caught it, because that was behaviour, not syntax.
Anything about what a script *does* needs a check that runs the script.
Stdlib-only on purpose, so `verify` needs no Python toolchain and the CI job
needs no `setup-python`.

Then: `git push -u origin <branch>`, `gh pr create`, watch CI with `gh run watch <run-id> --exit-status`.

### CI can run ZERO checks, and that looks exactly like passing (hard rule)

**Count the check runs. Never read the absence of failures.**

```bash
pnpm run ci:checks          # the current branch's PR; --pr <n> or --sha <sha> also work
```

It must report every check run it expects and exit 0. **How many that is is
deliberately not written here.** The command's first line prints
`check runs on this commit: N (expected M)`, and `M` is however many jobs the
workflows declare today, which the script derives rather than assumes: it
cross-checks the derived set against `EXPECTED_CHECK_RUNS` in
`scripts/check-ci-checks.py` and **fails loudly if the two disagree**, so adding
a CI job means changing that constant in the same commit rather than discovering
later that the bar quietly moved. `M` is therefore the constant, or the tool
refuses. (The numeral used to live in this sentence, and it lagged the code at
**every** change it went through — 5 to 6 at the 2026-08-20 probe-PR #401
correction below, then 6 to 8 by N166 (#543), which this sentence did not follow
until H18 noticed the gap on 2026-09-11. The one part that survived both drifts
was the instruction to read it from `EXPECTED_CHECK_RUNS` itself rather than
trust a numeral in prose — so H24 (#1094) kept the instruction and removed the
numeral. Do not put it back: nothing checks prose against the constant, and the
tool already tells you the number at the moment you need it.)
A count of **0** satisfies "no failures"
trivially: `gh pr view` shows nothing red because there is nothing at all,
`statusCheckRollup` is an empty list, and `mergeStateStatus` does not
distinguish the two either. This is the absence-reads-as-answer failure landing
in the one place that decides whether code ships, so it gets its own command
rather than a habit.

**The cause is known, as of 2026-08-20 (N65, #368).** A `pull_request` workflow
does not run on your branch — it runs on `refs/pull/N/merge`, the commit GitHub
builds by merging your head into the base. **If the PR conflicts with its base,
that merge commit cannot be built, so no NEW workflow run is created**, with no
failure, no annotation and nothing anywhere saying so. Your branch is not broken
and CI is not down; the pull request is simply unmergeable and GitHub declines
silently.

**"No NEW run", not "no runs" — and the difference is a trap of its own.**
Existing check runs are never withdrawn, so a PR can show a **full set of green
checks while conflicting**. Measured on #395: six runs started `14:40:33Z`, the
merge that created its conflict landed `14:40:52Z` — nineteen seconds. Those
checks are real and they passed, but they describe a merge commit that **no
longer exists**; GitHub will refuse the merge, and rebasing re-runs all of them.
Every GitHub surface calls that state ready to merge. `ci:checks` exits **5**
on it (`GREEN, BUT STALE`), which is the only thing that will tell you.

So **if a PR shows zero checks, this is the first thing to do, not the last**:

```bash
git fetch origin && git rebase origin/main && git push --force-with-lease
```

It costs nothing when CI is healthy and it is the fix when it is not. Note the
trap in the shape of it: a long-lived branch is *fine* until `main` happens to
touch a line it also touches, and then it goes quiet — so the branches this
bites are the ones that have been open longest and had the most pushed to them.
Files that every task appends to are why this used to recur daily.
`docs/decisions/history.md` was the worst of them until H58 froze it and moved
new entries to one file each under `docs/decisions/entries/`; H61 did the same
for functional scenarios (`docs/testing/scenarios/`) and derived `verify`'s
chain from the script names. `docs/TASKS.md` was a fourth until 2026-08-20 archived it, and it was
the one that wedged the branch in #368. Each removal takes away one source of
this, never the mechanism.)

Measured, both directions, on one throwaway PR with the same one-line diff and
only the base changed: conflicting head → **0** check runs, `mergeable:
CONFLICTING`, `mergeStateStatus: DIRTY`; rebased head → **5** runs within two
minutes, `mergeable: MERGEABLE`. Draft status is not involved — a clean draft
PR gets its five.

`pnpm run ci:checks` reads the PR's **`headRefOid`**, not the newest run on the
branch, because `gh run list --branch` will hand you a green run for a commit
two pushes ago. It also prints `CONFIRMED CAUSE` when `mergeable` is
`CONFLICTING`. `check:ci-detector` in `verify` (and in CI) is its offline
self-test, not a check of any PR.

Exit codes are distinct on purpose: **1** nothing ran, a declared check is
missing, or one was **skipped**; **2** something failed; **3** still running;
**4** could not ask GitHub; **5** green but the PR is CONFLICTING, so the green
is about a merge commit that no longer exists; **64** you called it wrong, so it
checked nothing and claims nothing. A *skipped* check is counted as
not-checked rather than passed — five jobs behind a job-level `if:` are five
check runs with the right names and a green tick, which is the same absence
wearing better camouflage.

**64 exists because argparse's default collided with 2** (T12, #1382). Every
usage error — an unknown flag, a missing value, `--pr` and `--sha` together —
used to exit **2**, the code this script publishes for *a check went red*.
Measured 2026-09-11 while merging #1115 and again 2026-12-31: `pnpm run
ci:checks -- --pr 1115` forwards the `--` literally, prints `unrecognized
arguments`, and exited 2 — so a merge loop that branches on the code hunts a red
check that never existed, and a wrapper treating only 0 as pass logs the run as
checked-and-not-green **when nothing was ever checked**. 64 is BSD's `EX_USAGE`
and collides with none of 0–5; `--self-test` asserts the codes stay pairwise
distinct, and that `--help` still exits 0.

**Pass arguments straight after the script name — `pnpm run ci:checks --pr <n>`,
never `-- --pr <n>`.** pnpm forwards the separator to the script here.

One deliberate tolerance: `mergeable` is `UNKNOWN` for a few seconds after every
push, and `ci:checks` prints a note and still exits 0 there rather than crying
wolf on healthy PRs. **If you see that note, run it again** — the second call is
when GitHub has an answer. Observed on #395: `UNKNOWN` then `CONFLICTING`,
seconds apart.

**A conflicting PR is also labelled on its own page now (N199, #635).**
`.github/workflows/conflict-label.yml` runs on every push to `main` and every 30
minutes. It labels any open PR that GitHub reads as `CONFLICTING` with
**`needs-rebase`**, comments the rebase command once, and removes the label once
the PR merges cleanly. It reads `mergeable` only, never checks, and leaves
`UNKNOWN` alone. **The label is a prompt, not a check:** `pnpm run ci:checks` is
still the gate. A missing label does not show a PR is mergeable, because the
label can be up to one cycle behind.

**Marking a PR ready for review is gated.** `.github/workflows/pr-has-work.yml`
fails a PR that is **ready** while its three-dot diff against its base is
**empty** — the state #355 reached at 5/5 green and `MERGEABLE` with one
`--allow-empty` commit in it, green precisely because there was nothing in it to
fail. A **draft** is exempt, always: an empty draft is a branch pushed early.
It is a **separate workflow** because `ready_for_review` is not in
`pull_request`'s default type set, so `ci.yml`'s bare trigger never re-runs when
a draft is marked ready — which is why nothing in `ci.yml` could ever have
caught this. If it fires on you, push the work or `gh pr ready --undo <n>`.

**And it corrects how CI is read here, which matters beyond this check.** N65
says "the check count must be 5". Measured 2026-08-20 on probe PR #401: the
number of distinct names is now **6**, and — the part that bites — **a raw count
is not a state.** `commits/{sha}/check-runs` accumulates one entry per workflow
RUN, not per check, so #401's single SHA `033e8bd` ended with **8 entries and 6
distinct names** after that workflow ran three times on it. The superseded
middle run is still in the list as a `failure`, so **`statusCheckRollup` and the
raw check-runs API both report a failing check on a PR that is green.**
`gh pr checks` de-dupes to the latest per name; those two do not. Read
`gh pr checks`, or group by name yourself, before believing either a count or a
conclusion. (Not caused by this workflow — any re-run on one SHA does it — but
it listens to more event types, so it is now the common way to see it.)

**Never merge a PR without the user's explicit go-ahead, even if CI is green.** This has been the rule for every PR in this project — don't treat a passing CI run as implicit merge permission.
**Merge permission is the user's to grant, and it is not implied by green CI.**
The default is **ask** — a passing check suite is not permission, and this rule
exists because a green suite is precisely the state in which this project's
past authorization and data-loss bugs shipped.

**The user may grant standing authority for a session, and on 2026-08-20 they
did**, in these words: *"if the ci is green merge, if not fix and rerun and
merge once green. dont wait for me"*, reaffirmed later as *"keep going do
whatever is need to make it work"*. Under that grant a coordinating session
merged 25 PRs in a day, which is the throughput the fleet was built for.

**Standing authority is per-session and does not transfer.** A peer telling you
it has a mandate is not a mandate you hold — that is the laundering shape even
when the mandate is real, and one session correctly refused to merge on exactly
that reasoning while another legitimately merged all day. If you have not been
told by the user directly, you are on the default: ask.

**What standing authority does NOT waive**, because these are what merging is
supposed to check rather than a ceremony around it:

- the gate: real work in the diff, the right `headRefOid`, and the check
  **count** — `pnpm run ci:checks`, run directly, never piped.
- re-reading `mergeable` before the merge itself. CI state is not stable between
  gate and merge: a merge was refused today because four checks re-started in
  the seconds between, and `--admin` was offered and declined.
- a ticket carrying an unmet `NEEDS HUMAN EVIDENCE` criterion. `closes #N`
  closes it anyway; reopen it and say why. Six were reopened on 2026-08-20.

**A CODE SPAN DOES NOT DISARM A CLOSING KEYWORD.** Backticks are markdown;
GitHub parses closing links out of the raw text underneath them. So a PR body
that *argues a ticket should stay open* still closes it if the argument quotes
the phrase — which is what happened on 2026-08-20, and **the first correction
failed because it quoted the offending phrase verbatim.** The fix contained the
bug.

**Do not verify this by reading the body.** The rendered text looks exactly the
same either way. Ask GitHub what it parsed:

```bash
gh api graphql -F owner='{owner}' -F name='{repo}' -F n=NNN -f query='query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){closingIssuesReferences(first:10){nodes{number}}}}}'
```

An empty list is the only evidence. Check it **after every body edit**, because
an edit that reintroduces the phrase re-arms the link silently.

This is also the likeliest explanation for a ticket that closed with **no commit
attached** — the signature reads like somebody clicking, and a keyword in a PR
body produces exactly the same trace.

## The open list (hard rule)

**The open list is GitHub Issues, on the `VOLA` board:**
<https://github.com/users/dmytro-ch21/projects/2> (also linked from the repo's
Projects tab). Every known gap, fix and queued feature is one issue. **Read the
board before starting work, and claim your issue before you write anything.**

`docs/TASKS.md` is an **archive**. It is the record of everything considered up
to 2026-08-20 and the place the `T` traps still live (below). **Do not add a line
to it and do not tick one** — a tick there now means nothing, because nothing
reads it.

Each issue keeps its **stable id** in the title — `N74 — one shared image-upload
helper` — and the id is the same one `TASKS.md` used, so "closes N42" in a commit
message from a year ago still resolves. The prefix is the section:

| Prefix | Means |
|---|---|
| **W** | Wrong on screen right now — contradicts itself or overstates what the athlete did |
| **T** | A trap: compiles, passes its tests, and is wrong |
| **F** | Worth fixing |
| **N** | New work |
| **L** | Recorded, low |
| **H** | Housekeeping |

Labels carry the same thing (`section: N`, `priority: high`, `area: mobile`) so
the list is readable from `gh issue list` without the `project` scope. The board
adds `Status`, `Priority` and `Section` columns on top.

**Ids are never reused.** Allocate the next one by scanning **all** issues, open
and closed, **and open PR titles** — a claim PR can hold an id whose issue does
not exist yet:

```bash
gh issue list --state all  --limit 500 --json title -q '.[].title'
gh pr list    --state open --limit 100 --json title -q '.[].title'
```

Take the highest number for that prefix and add one. **Never fill a gap below
it** — a gap records an id that was allocated and abandoned, not free space.

**Detail belongs in the history narrative** — a new file under
`docs/decisions/entries/`, never the frozen `docs/decisions/history.md`. An
issue is an index entry with acceptance criteria, not a narrative.

**The `T` section of `docs/TASKS.md` is still live and still load-bearing.** Those
are traps — changes that compile, pass their tests, and are wrong. They are not
tickets: nobody claims one, nobody closes one, and they are read *before* you
touch the area they describe. They stayed in the repo deliberately, because their
value is that a `grep` in your working tree finds them. If your work touches one,
read it first — every entry there was found by review after the check suite went
green.

### Merged is not done: the evidence latch (hard rule)

**`closes #N` fires on merge, and for a ticket carrying a `NEEDS HUMAN EVIDENCE`
criterion that is the wrong answer** — the code has landed and the evidence has
not. That is not an edge case. It is the normal end state for device-reported
work, which is most of what the athlete actually notices.

On 2026-08-20 six tickets closed that way and were reopened by hand (#414, #365,
#406, #434, #444, #388), and **five more closed the same day and were not** —
#388, #402, #409, #433, #446 — because nobody was watching those merges. A closed
ticket is the one state nobody re-reads, so its outstanding criteria go with it.

**You do not have to do anything differently.** Keep writing `closes #N`. GitHub
still closes the issue, and `.github/workflows/evidence-latch.yml` reopens it
within seconds, labels it `evidence-outstanding` and comments the outstanding
checks. The label **is** the state — *merged, awaiting evidence* — and the board
view filtered on it is the list of what is owed.

**To finish one, say what you saw**, in a comment on the issue:

```
/evidence ran it on the 15 Pro, both belts, expanded and collapsed — labels stay
above the keyboard
```

That ticks the evidence criteria, drops the label and closes the ticket. Ticking
the boxes by hand works too. The observation has to read like a sentence — at
least three words — because `/evidence xxxxxxxx` is the tick-box again.

**If a ticket is not going to happen, close it as `not planned`.** That is left
alone. Closing it as *completed* with evidence outstanding is what reopens it.

**The observation is required, and a bare `/done` is refused on purpose.** Do not
add one later as a convenience: a ticket asserting that evidence exists without
saying what was seen is exactly the tick-box this replaced.

Two things about how it decides, because both are easy to get wrong:

- **The marker has to be a LABEL, not a noun.** It counts when it opens the
  checkbox (the common form) or when a `:`/dash follows it mid-line. It does not
  count when the phrase is the *subject* of a sentence — "a ticket whose
  `NEEDS HUMAN EVIDENCE` criteria are outstanding" is a mention. Both errors are
  real and both were measured: a naive substring rule reopens every ticket that
  merely discusses this feature (#456 is one), and a purely positional rule
  misses #410's genuine device check, which is the original bug with the sign
  flipped. `--self-test` holds live lines of each kind.
- **Only someone with write access can release the latch.** This repo is public,
  and the workflow lends its `issues: write` token to whatever a comment says —
  so without that check a stranger's `/evidence` would tick the maintainer's
  criteria, rewrite the issue body and close the ticket. Unauthorised attempts
  are ignored silently rather than answered, so the bot cannot be used as a
  comment amplifier.
- **The silent majority stays silent.** An issue closing with no unticked
  evidence criterion is not touched, not labelled and not commented on. Closing
  as `not planned` is likewise left alone — that is a decision, not a slip.

The board's `Status` field does carry an `Awaiting evidence` option (and a
`Blocked` one) — but CI never writes either. Writing a Projects v2 field from
CI still needs a long-lived PAT, and that credential is still the board
owner's call to make, so the reasoning that kept this out of automation holds.
`Status → Awaiting evidence` is a manual value, set by hand the same way
`Status → Done` is (see the `vola-ticket-sdlc` skill's pipeline checklist,
step 12) — typically right after the evidence latch reopens a ticket. The
`evidence-outstanding` label remains the thing CI itself actually writes;
the Status option is a hand-set convenience layered on top of it, not a
substitute for it.

**The zero-credential version of that state is still a saved board view
filtered on `label:evidence-outstanding`** — ten seconds in the Projects UI,
no secret, and it makes "merged, awaiting evidence" readable at a glance even
for a ticket whose `Status` hasn't been updated by hand yet. Not done here
because it is a UI action on somebody else's board, not a change to this repo.

**Never post a comment containing `/evidence` at the start of a line unless you
mean it.** The latch reads column zero only, and stamps its own comments with a
sentinel it refuses on the way back in — both guards exist because the latch
once attested to its own instructions and re-closed three tickets it had just
reopened. Quote the gesture indented or inline, as this file does.

### At most eight at once (hard rule)

**Eight agents in parallel. Eight tickets `In Progress`. Raised from three by
the user on 2026-09-08, in these words:** *"increase the allowed agents from 3
to 8."* The original cap was set on 2026-08-25: *"we need at most 3 agents
working on parallel with 3 tickets at most in parallel. I dont want this flood
of tickets 12 in progress doesnt make any sense."* — the number moved; the
reasoning below did not, and it binds harder at eight than it did at three.

Recorded machine-readably in `.vola-agent/policy.json` as
`max_parallel_agents` and `max_tickets_in_progress`, so the number lives in one
place and this section does not go stale quoting it. **Read the number from
there, not from this heading.**

**What produced it.** On 2026-08-20 roughly thirty PRs merged in a day across a
dozen concurrent sessions, and the cost was not throughput — it was that
**nothing could be followed**. Four days later the board carried **17 assigned
issues behind 5 worktrees**: a dozen claims with nothing behind them, which is
precisely the failure the claiming convention above was rewritten to prevent,
returning at scale the moment the fleet grew.

**A ticket `In Progress` is a promise that somebody is on it right now.** Twelve
of those is not twelve times the work; it is a board that lies, twelve times.

**The consequences, so this is not merely a number:**

- **Do not dispatch past the cap.** Queue it. A queued ticket stays `Todo` and
  unassigned, which is true, rather than `In Progress`, which would not be.
- **Interlocking work is a sequence, not a fan-out.** A workstream where each
  ticket assumes the last is a batch, then the next batch — and the next batch
  is dispatched when the first lands, not when it is *nearly* done. The cap is
  a ceiling on independent work, not a target to fill with dependent work.
- **A bigger cap makes stale claims worse, not better.** Measured 2026-09-08,
  the day the cap rose: **63 of 65 assigned tickets were already merged** and
  sitting in `evidence-outstanding`, still assigned because nobody unassigned
  after the merge. At three that is a nuisance; at eight, "assigned" stops
  meaning anything unless the unassign-after-merge step in the
  `vola-ticket-sdlc` pipeline is actually performed, every time.
- **This binds the coordinator hardest.** The pressure to start one more comes
  from wanting the board to look busy, and a busy board that nobody is reading
  is worth less than a short one that is true.

### Claiming (hard rule)

The board is ordered by what an athlete would notice, so every session that opens
it independently picks the same top line. Two full rounds of work were lost that
way in a single afternoon — W2, then W4 — both times with the checks genuinely
run.

**A claim is one server-side write, and it is visible the moment you make it:**

```bash
gh issue list --state open --json number,title,assignees \
  -q '.[] | select(.assignees|length==0) | "\(.number) \(.title)"'   # what is free

gh issue edit <n> --add-assignee @me                                 # claim it
gh project item-edit ...                                             # Status -> In Progress
```

Assigned, or `Status` past `Todo`, means taken. Unassigned and `Todo` means free.

**`In Progress` means DISPATCHED — a session is actually on it. Nothing else.**
Set it at the moment work starts, together with the assignee, and never earlier.

Two different facts live on the board and collapsing them breaks it:

- **Board position is PRIORITY** — what we believe is most valuable next.
- **`Status` is WHAT IS HAPPENING** — who is on it, right now.

Prioritising a ticket is not claiming it. Marking something `In Progress` because
it is important next tells every other session to skip a ticket nobody is
working, which is **a claim with nothing behind it** — the exact failure the move
off `docs/TASKS.md` was meant to end. It happened within an hour of the move, to
the session that did the move, on two tickets, because a user asked for them to
be prioritised and prioritising felt like claiming.

To raise something's priority, move it up the board and leave `Status` alone. If
you cannot staff a ticket you have claimed, **un-claim it** — `Todo`, unassigned,
position untouched — rather than leaving the board asserting something untrue.

Then open your PR with **`closes #<issue>`** in the body, so merging closes the
issue. **The board's `Status` does NOT follow — set it to `Done` by hand after
the merge.** This line used to promise the move happened "without anyone
remembering to"; measured on N187 and N188 (2026-08-26), both issues closed
while the board still said `In Progress`, and the review that caught the
discrepancy queried the board live: the built-in "Item closed" workflow on
Projects board 2 is **disabled** (`enabled: false`). Until someone deliberately
enables it, a closed issue at `In Progress` is the normal post-merge state, not
somebody's mistake — the by-hand mutation is `updateProjectV2ItemFieldValue`
(the `vola-ticket-sdlc` skill carries the recipe).

**And note `docs/TASKS.md` is an ARCHIVE**, not the list — do not tick a line
there to record any of this. The full account is in *The open list* above; it is
restated here because this is the section somebody jumps straight to, and three
sessions in one afternoon learned it from a colleague rather than from the repo.

**Why this replaced the empty-commit-plus-draft-PR convention.** That convention
existed for one reason: *a check cannot see work that has not been pushed*, so a
claim had to be pushed to exist. It worked, and it cost an empty commit, a
branch and a draft PR before any thinking had happened — and **it still lost W2
and W4**, because the window between deciding and pushing stayed invisible.
Assigning an issue closes that window: there is nothing local about it, so there
is no unpushed state to be blind to.

Three things it also fixes, all of which bit:

- **A claim is no longer a `[claim] …` PR title that has to be edited later.**
  `gh pr edit` fails outright in this repo on a deprecated Projects-classic
  GraphQL query and silently changes nothing, so a title still reading
  `[claim] …` after an apparent success was that, not a typo. Use `gh api -X
  PATCH repos/{owner}/{repo}/pulls/<n>` if you must retitle a PR;
  `gh pr ready` and `gh pr create` are unaffected.
- **A new id is visible immediately.** `gh pr list` shows titles, not diffs, so a
  new id filed inside an open PR's `TASKS.md` used to be invisible to every other
  session until that PR merged — two sessions allocated **N19** the same
  afternoon that way. An issue exists the moment it is created.
- **A tick can no longer lag its fix.** Migrating the list on 2026-08-20 found
  **three** tasks marked open whose work had already merged — N68 (fixed in #353,
  ticked a day later in #362), N73 and N70. Each was a separate file edit that a
  feature PR had not made. `closes #<issue>` is not a separate edit.

**What it does not fix.** Nothing enforces any of this. Claim *early* — an issue
can be assigned before there is anything to show, which is the whole point.

**And treat silence as ambiguous.** An unassigned issue is not proof nobody is
working on it, only that nobody has said so; an empty query result is not an
empty world. That is the same rule as *Verify that a check can fail* below, and
it applies to the board exactly as it applies to CI — see **absence is not
evidence** there.


## Keep the history log current (hard rule)

The project narrative lives in two halves, and **new entries only ever go in
the second one**:

- **[docs/decisions/history.md](docs/decisions/history.md)** — every entry up
  to 2026-12-29, ~80,000 lines of it. **FROZEN as of 2026-12-29 (H58, #1306).
  Do not append to it, ever.** (No entry count is written here on purpose: a
  numeral in prose lags the thing it describes, exactly as the check-run count
  did twice. `pnpm run check:doc-merge` prints the live figure.) Nothing in it has moved, so every `history.md:NNNNN`
  reference in the issue corpus still resolves.
- **[docs/decisions/entries/](docs/decisions/entries/)** — everything after
  that, **one file per entry**. `docs/decisions/entries/README.md` carries the
  naming scheme, the entry template and the reading recipes.

Whenever a PR lands (or right before merging one) that represents a material
decision or a notable chunk of work — a new module, a new convention, an
infrastructure change, a bug found and fixed, a provider/tooling choice —
**write a dated entry as a new file**, in the same style as the existing ones:
what was decided/built, why, and any open questions or gaps it leaves behind.
Do this as part of finishing the work, not as an afterthought someone has to
remember to ask for.

```
docs/decisions/entries/YYYY-MM-DD-<ticket-id>-<slug>.md
docs/decisions/entries/2026-12-29-h58-new-entries-move-to-a-directory.md
```

Date first, so a plain glob sorts chronologically; ticket id next, lowercase,
so `ls` is readable. The heading inside is `## YYYY-MM-DD — <ID> (#<n>): …`,
one per file, exactly the form `history.md` used — so the two halves
concatenate into one document with one outline. `pnpm run check:doc-merge`
asserts the filename parses, that its date matches the heading's date, that
there is exactly one dated heading in the file and it is at `## ` (H26 — at
`###` an entry parses as a subsection of the one above it), that no code fence
is left open, and that no entry opens a second `## Open items …` list.

**Reading the whole narrative is now two paths, not one, and that is the cost
this change paid.** The recipes:

```bash
cat docs/decisions/history.md docs/decisions/entries/*.md | less
grep -rn 'PATTERN' docs/decisions/history.md docs/decisions/entries/
```

Skip the entry only for truly trivial changes (typo fixes, formatting) that
don't represent a decision anyone would need to know about later.

### What the freeze retired, and the one trap that outlived it

**The `## Open items / known gaps as of this entry` anchor dance is over.** For
four repairs this section explained how to insert *before the last occurrence*
of that heading — `s.rindex` in Python, `grep -n … | tail -1` in shell, never
`index`, never the first hit of an editor's find — because the file holds seven
copies of the string and only the last is a heading, every repair having added
a decoy by describing the trap. An entry in its own file has no anchor to find
and no decoy to be fooled by. **That is the single biggest thing H58 bought,
and it is worth more than the conflict it was aimed at.**

The gap list froze with the file, which its own wording already scoped: it is
the list *as of* the last entry written before the freeze. **Record what your
change leaves open in your own entry's prose**, where it stays attached to the
reasoning that produced it.

**The trap that outlived the freeze.** `history.md` still contains literal
conflict markers in its prose — lines 41623-41626, the N63 entry quoting a real
diff3 hunk, one marker of each of the four kinds — so
`grep -c '^<<<<<<<' docs/decisions/history.md` answers **1** on a perfectly
clean file, and the same for `|||||||`, `=======` and `>>>>>>>`. (Measured
2026-12-29, both on this branch and at `origin/main`. A brief circulating that
day said 2; it is 1 per kind, 4 lines in total.) `check:doc-merge` does not
report them because they sit inside a code fence and it is fence-aware; a raw
`grep` is not. So if you ever hand-resolve anything in that file, count markers
*after* line 41626 rather than across the whole file. H50 (#1287) is the ticket
on that.

**And `check:doc-merge` asserts the frozen file holds exactly as many entries
as it does at the merge base with `origin/main`** — i.e. that your branch added
none. An entry appended in the *old, correct* place (above the gap list, at
`## `, fences closed) satisfies every other assertion the check makes; this is
the only one that notices. It is derived from the merge base rather than pinned
as a constant, for the reason written out in `check-tasks-integrity.py`'s
`baseline_ref`: a branch merely BEHIND `main` has added nothing, and a pinned
number would need a hand edit every time `main` appends.

**It also pins two line anchors** — `history.md:17866` (cited by #537) and
`:55733` (cited by #869) — because the entry count is blind to the worse edit: a
line inserted near the TOP shifts every `history.md:NNNNN` reference below it
and changes no count at all.

**If you are on a branch cut before the freeze and it appends to `history.md`,
that check will go red, by design.** Move the entry into its own file under
`docs/decisions/entries/`; the finding says so and names the directory. This is
the same accepted disruption as N149's migration-numbering change — a
concurrent session mid-task is reading the old rule, and the cost is stated
rather than hidden.

### The append conflict, and why the directory ended it (N63 → H18 → H58)

**Appending to one file guaranteed a conflict between any two open PRs.** 17 of
20 commits on 20 Aug touched `history.md`, 9 of 10 on 26 Aug — so a PR open
across one merge cycle conflicted with all the rest, and **a conflicting PR
gets zero check runs**, which reads exactly like nothing failing. That is the
"CI can run ZERO checks" section above, arriving on schedule, every day.

`.gitattributes` routes `history.md` and `docs/testing/functional-scenarios.md`
through `scripts/append-only-merge.py`. It resolves **one** case — both sides
inserted at the same anchor and neither changed or deleted anything, so git's
diff3 base region is empty and concatenation is the only loss-free answer — and
leaves every other conflict with markers. You have to do nothing except
`pnpm install` once: the driver definition lives in `.git/config`, which is not
versioned, and `postinstall` writes it. If it was never installed, git falls
back to the built-in merge — you get the conflict, never a wrong resolution.

**And that unversioned `.git/config` is why the driver only ever fixed half the
problem.** GitHub never sees it, so the server-side merge that builds
`refs/pull/N/merge` cannot run the driver. Your `git rebase` printed
`append-only merge: … kept both` and succeeded; GitHub had no such option and
was never wrong to refuse. H18 (#983) named that and accepted the cost, with a
written trigger for revisiting:

> if a single PR needs four or more rebase cycles again, or a week's PRs
> average more than one, take the entries-directory option.

**Both halves fired on 2026-12-29 and the repo owner approved the move.**
`main` moved four times in 25 minutes (#1185, #1247, #1250, #1300);
`.git/vola-conflict-cycles.log` recorded four distinct conflicting heads for
#1299 alone, #1297 was rebased four times in the same window and #1301 recorded
three — six PRs and well over a dozen rebase-plus-CI cycles in one day, every
one `mergeable=CONFLICTING` / `mergeStateStatus=DIRTY` with zero check runs.

**One file per entry removes the conflict instead of resolving it**, and it
does so server-side, because two branches writing entries write two different
paths. **Measured, not argued**: `--self-test` builds two branches off one
base, one entry each, **with the driver removed from `.git/config`** so the
merge is the one GitHub performs, merges them sequentially with no rebase, and
asserts git reports nothing unmerged and both entries survive byte for byte.
The control in the same case appends both entries to one document instead and
still conflicts — without it the case would prove nothing about the change.

The one thing git does still conflict on in the directory is **two branches
choosing the same filename**, which needs two entries for the same ticket on
the same day. Git reports it as an add/add conflict, visibly, and the fix is to
rename one. A merge driver must **not** resolve it by concatenation: two
entries in one file is itself a finding.

**H61 (#1345) made the same move for functional scenarios**, the other document
every user-facing ticket appended to (30 of 60 commits): new ones are a file
each in `docs/testing/scenarios/`. `check:doc-merge` fails on a new section in
the old file. A branch that appended to it before the freeze conflicts once
more; move its section into a new file.

**Do not swap the driver for `merge=union`.** That is the obvious answer for an
append-only file and it silently keeps both sides of an edit to the same line,
and silently reverts a deletion the other side reworded. Both cases run against
git's real union driver in `--self-test`.

**L17's conflict-cycle counter is unchanged and still useful.** `pnpm run
ci:checks` records every (pull request, head commit) it sees `CONFLICTING` in
`.git/vola-conflict-cycles.log` (git's common directory: every worktree shares
it, nothing versions it) and prints `conflict cycle N`; at four distinct heads
it prints **H18 REVISIT TRIGGER REACHED**. It counts any conflict, not only
this one, and the weekly-average half is still honour-system because a local
log cannot see other sessions' pull requests. H58 removed the dominant term,
not the counter.

`package.json`'s `verify` chain was the other file every task edited. It is
derived now (H61), so a new check is one line in its alphabetical place; two
branches conflict only if their new names are neighbours. See "A new check is
one `package.json` script" above.

## Keep functional test scenarios current (hard rule)

Whenever a new module or user-facing feature lands — a new backend endpoint, a new web route/page, a new mobile screen — **add its recommended scenarios** (happy path, edge cases & errors, and auth/security where relevant) as part of finishing that work, **as a new file** `docs/testing/scenarios/YYYY-MM-DD-<ticket-id>-<slug>.md` (its README has the shape). Do not append to [docs/testing/functional-scenarios.md](docs/testing/functional-scenarios.md): it takes no new sections (H61). A scenario that no longer matches the app is corrected or deleted where it is, in either place. Don't write the actual Playwright/test code yourself unless asked — `tests/functional/` is the user's own in-progress suite; these are the reference list they (or a future session) translate into real tests. Skip it only for changes with no user-facing or API-surface behavior (refactors, docs, CI tweaks).

## Review before every PR (hard rule)

**Run `/pre-merge` before opening or updating any PR.** It is one gate that
runs the CI-equivalent check suite, the **acceptance-criteria check**, and the
review subagents in `.claude/agents/`:

- **`ac-verifier`** — the branch against the acceptance criteria of the issue
  it closes. **Every criterion must be `MET`, or carry a stated reason, before
  the PR goes ready-for-review** — that is exactly what moving the issue to
  `In Review` on the board asserts. It returns four verdicts, and
  `NEEDS HUMAN EVIDENCE` is the one that matters: a criterion saying *seen on a
  device*, *verified against the live provider*, or *mutation-check the suite
  and confirm it goes red* **cannot be upgraded to met by code that looks
  right** — reading the code is the thing those criteria exist because it
  fails. Produce what evidence you can yourself, then **hand the remainder to
  the user as a numbered checklist and wait** — they run these deliberately, to
  catch bugs early, and the issue does not move to `In Review` until they
  report back.

- **`backend-reviewer`** — for `backend/**` or `contracts/**`. Security
  (authorization gaps/IDOR, information disclosure, secrets/PII in logs),
  correctness, performance (N+1s, missing indexes, unbounded lists), and
  adherence to the module pattern above.
- **`frontend-reviewer`** — for `apps/**`. Security (server/client boundary
  leaks, client-only authorization), correctness (Server vs Client
  Components, `useEffect` deps, error states), performance, accessibility,
  and design-token/convention adherence.

All three are **read-only diagnostics** — they report, they don't fix. Resolve
or explicitly justify every `[blocking]` finding *before* opening the PR;
`[suggestion]` items are judgment calls.

**If launching any of the three returns `Agent type '<name>' not found`, that
is a stale session registry (#410), not a skipped gate.** Stop and report it
loudly rather than continuing as if that gate had passed, and use the
`general-purpose`-agent workaround instead of restarting — see the
`/pre-merge` skill's "A gate that fails to launch is not a gate that passed"
section for the exact procedure.

**"Read-only" means they will not FIX anything. It does not mean they never
write to your working tree — and the difference cost a pushed commit on 2026-08-20
(N91, #432).** A criterion like *mutation-check the suite and confirm it goes
red* can only be answered by mutating the code and running it, so a reviewer
edits a file and restores it. That is correct behaviour. What it makes unsafe is
**`git add -A` while a reviewer is running**: `ac-verifier` had removed the
`try`/`catch` under test and had not yet restored it when a `commit --amend`
swept the tree, so the branch was force-pushed carrying **the mutation instead
of the fix** — the crash the PR existed to prevent, shipped by the machinery
built to prevent it. Nothing failed loudly: the amend succeeded, the rebase
carried it forward, and the push was clean.

Two rules follow, and the second is the general one:

- **Do not stage or commit while a review subagent is working in your worktree.**
  Launch them, wait for every one to report, *then* touch git. If you must
  commit first, commit before you launch.
- **A restore is confirmed by re-running the thing that fails — never by
  grepping the file.** A `grep -c "try {"` returned the right answer here, at a
  moment when the file really was fine, and the file changed afterwards. That is
  the apparatus trap from *Verify that a check can fail* pointed at your own
  undo: the check was real, it was just answering about the past.

What did work, and is the reason this is a story rather than a defect on `main`:
the branch's own regression test went red on it in `verify`, in CI, and in both
reviews independently.

**Hand the acceptance criteria to the reviewers too, not just to
`ac-verifier`.** They already ask for design intent, and the criteria are that
intent already written down — it is the cheapest handover available.

**Why one command and not two rules:** it used to be two, and the check
suite got run while the reviewers got skipped — repeatedly, over several
PRs — because running the checks feels like having verified the change. It
isn't. The checks prove it compiles. The reviewers are what caught the
cross-user ID-enumeration bug (twice, in two modules) and the `completed`
flag that was written but never read back, which zeroed every session's
volume and would have erased real data through the mobile sync cycle. All
of those had a green check suite.

Give the reviewers the design intent along with the diff — they find far
more when they know which properties are load-bearing.

## The interface bar: motion and Apple's design principles

Eight skills vendored from [emilkowalski/skills](https://github.com/emilkowalski/skills)
(MIT) live in `.claude/skills/` and carry the bar for anything an athlete
looks at. `.claude/skills/ATTRIBUTION.md` records what each is and the upstream
commit. They **complement** `vola-design-system` and `vola-athlete-ux` rather
than replacing them: those two say what VOLA's interface must be, these say
what a good interface is generally. **Where they disagree, the `vola-*` skills
win** — the no-glow ruling, the no-streak mechanics and the mobile-chart
carve-out are this product's decisions and are not up for re-litigation by a
general rubric.

| Use | Skill |
|---|---|
| Building or reviewing any screen's feel, depth, typography, gestures | `apple-design` |
| Writing animation in `apps/mobile` | `animate-expo` |
| Writing animation in `apps/web` or `apps/admin` | `animate` |
| Reviewing a motion diff (**`/review-animations`**, user-invoked) | `review-animations` |
| Auditing motion across an app and planning fixes | `improve-animations` |
| Asking whether something *should* animate | `find-animation-opportunities` |
| Naming an effect precisely before asking for it | `animation-vocabulary` |
| Choosing a frontend library (**`/pick-ui-library`**, user-invoked) | `pick-ui-library` |

**Two of them never fire on their own.** `review-animations` and
`pick-ui-library` are `disable-model-invocation: true` upstream, preserved
deliberately. `/pre-merge` step 4 is the one place `review-animations` is
required, and **it is yours to run, not the agent's** — an agent reaching a
motion diff should stop and hand you the command. It may not call the skill;
the call is refused by design. An unrun motion gate is **unmet**, not passed:
see that skill for why a motion diff that skipped it still looks fully
reviewed, and H23 (#1077) for the wording bug that made step 4 briefly
instruct an impossible action.

**The bar these encode was measured against this repo on 2026-09-09**, and the
result is in `docs/design/motion-audit-2026-09/`: three independent audits,
~50 findings collapsing to 16 units of work, filed as N556–N561, F38–F46, L14
and H22. Read the merged document's **"Do NOT do these"** section before adding
motion anywhere — it is the part a later enthusiasm pass will otherwise undo.
Two lines from it are load-bearing enough to restate here:

- **Nothing on the set-logging path may grow a duration.**
  `apps/mobile/app/session/[id].tsx` contains no animation at all, and that is
  the feature, not an omission. Press *feedback* is the single exemption, and
  only because it is 0ms on the way in.
- **No motion that rewards frequency.** A pulsing sync chip, a throb on a
  logged day, a glow that intensifies with a run — each is streak pressure
  moved into the motion channel, and each would pass a copy review while
  violating `vola-athlete-ux` in mechanics.

## Keep the README current (hard rule)

[README.md](README.md) is the first thing anyone (human or AI) sees — it drifted stale once already (still described a two-app, four-endpoint repo well after `apps/mobile`/`apps/admin` and several backend modules existed) because, unlike the two rules above, nothing required it to be updated. Whenever a new app, a new top-level backend route, or a new "how do I run this locally" step lands, **update README.md's "Current state" and "Run it locally" sections** as part of finishing that work. It should always be accurate enough that "how do I start X" never needs to be answered from outside it.

## Scratchpad files are shared, not per-session (hard rule)

**The scratchpad handed to a session or agent reads as private and is not.**
It is shared with whatever else is concurrently running under the same parent
session or the same fleet worker. Two agents writing to the same bare path —
`scratchpad/body.md`, `scratchpad/pr.md` — silently clobber each other, and
the failure is invisible in both directions: the writer overwrites with no
warning, and the reader gets a file that looks exactly like its own draft and
is somebody else's work. **This already happened**: two concurrent agents each
staged a PR body at the same path, the second write clobbered the first, and
the first agent then `PATCH`ed its own PR with what was now the other ticket's
body — for about a minute one PR carried another's description. A PR body is
the one artefact nobody re-reads after posting, so the swap survived until a
human noticed the mismatch by hand.

**Do not fix this by being careful with filenames.** The incident above
happened to a session that was being careful — a generic name (`body.md`,
`pr.md`, `history.md`, `scenarios.md`) is the natural thing to reach for under
task pressure, and "remember to pick a unique one" is a rule every session
re-derives and re-forgets independently.

Instead, run **`python3 scripts/scratchpad_path.py <purpose> --root
$SCRATCHPAD_ROOT`** (substituting the actual scratchpad root you were given)
before staging anything you would be upset to lose to a collision — a PR body
draft, a history-entry or `functional-scenarios.md` insert staged before
editing the real file, anything more than a few seconds' work to redo. It prints a
path namespaced by the current git branch, creating that subdirectory if
needed, and does not touch the file itself. Because this repo's own worktree
convention already gives every concurrent unit of work its own branch (see
"Git / PR workflow" above), this reuses a uniqueness guarantee the repo
already enforces for an unrelated reason, rather than asking anyone to invent
and remember a second one. Run `python3 scripts/scratchpad_path.py --self-test`
to see the collision this prevents demonstrated directly — two branches, the
same filename, no clobber.

This does not, and cannot, change where the harness itself decides to put a
session's scratchpad — that assignment happens outside this repo entirely.
What it fixes is the one piece this repo controls: the filename a session
picks once it is there.

## Local dev setup

```bash
docker compose up -d                       # local Postgres on :5432 (Colima-backed Docker, not Docker Desktop)
cd backend && go run ./cmd/migrate up
cd backend && go run ./cmd/seed             # reference content (exercise catalog) — idempotent, safe to re-run
cd backend && go run ./cmd/exportcontent    # carry console-authored content into the seed files (techniques.json, exercises.json), then review the diff and commit
pnpm run dev:api                            # :8080
pnpm run dev:web                            # :3000
pnpm run dev:mobile                          # Metro on :8081 for the development build — first run (and any new native dep) needs `pnpm --dir apps/mobile run ios` to build/install it
pnpm run dev:admin                          # :3001 (or next available port — runs alongside apps/web)
```

**Backend Postgres tests run with `-p 1` and take a per-database advisory
lock** — the full mechanism (why both, the three ways `-p 1` alone still lets
concurrent worktrees trample each other, the fixture-ownership convention,
and the `vola_test` migration-conflict recipes) moved to the `vola-testing`
skill, since it only matters when you are actually writing or debugging a
backend test — load it then rather than paying for it on every agent spawn.

Env vars come from real files, never baked into images: `backend/.env` / `backend/.env.example`, `apps/web/.env.local` / `apps/web/.env.example`, `apps/mobile/.env.local` / `apps/mobile/.env.example`, `apps/admin/.env.local` / `apps/admin/.env.example` — all gitignored except the `.example` templates. `backend/.env.staging.local` holds real Railway `staging` Postgres credentials (gitignored, never commit).

The backend's CORS (`withCORS` in `cmd/api/main.go`) allows multiple comma-separated origins via `WEB_ORIGIN` (not just one) — needed once the Expo web preview (`:8081`) joined `apps/web` (`:3000`) as a second browser-based local client. Only matters for browser clients; native iOS/Android requests aren't subject to CORS at all.

## Verify that a check can fail (hard rule)

**Check that your apparatus can fail — that a mutation applied, that a filter
matched, that a run happened — before believing what it proves.**

This is one line because it has to be followable at the moment of temptation.
Everything below is why it earns a section rather than a bullet: on 2026-08-19
eleven separate instances of it were found in one afternoon, by six sessions, in
six different parts of the stack. None was a mistake in reasoning. Every one was
a piece of apparatus returning a confident result while measuring nothing.

- A `perl` mutation whose escaping never matched, so the "pass" measured nothing.
- A mutation that produced a **compile** error rather than a test failure —
  also a non-zero exit, also proving nothing about the test.
- A `-run` filter that silently matched no tests, because `Identification` does
  not contain `Identify`. Three tests believed run had not run.
- A downed Colima making every test fail in milliseconds, which is
  indistinguishable from a mutation being caught. **A red suite is only evidence
  once the baseline is green in the same session.**
- The related but distinct case: Colima **up but contended**, not down —
  `engine/internal/worker`'s egress-broker tests failing with "broker did not
  become ready" under the full package suite while passing instantly in
  isolation (N470/#799). Not a downed apparatus, and not the test's own logic;
  this host's Docker VM is small and shared by every concurrent session, and a
  slow-starting sidecar container reads exactly like a broken test until you
  check what else was running against the same daemon at the same time. See
  "Known gotchas" above and `docs/decisions/history.md`'s N470 entry.
- A `set -- $pair` in zsh, which does not word-split, so an ancestry check
  compared a two-SHA string against an empty one and "failed" every time.
- A test emptied by a legitimate change to the code it covers: tightening a
  filter left only two of five candidates, so the cap under test could never
  fire. Still green, no mistake anywhere.
- Nine guards mutation-tested, and the tenth **did not exist** — every test
  vector written was valid, and a guard is only exercised by the input it is
  meant to reject. Testing the guards you wrote says nothing about the one you
  did not.
- Two check-digit guards validating arithmetic the code had just performed
  itself, so they were true by construction.
- CI silently skipping pushes, so an absent run read exactly like a passing one.
  **Diagnosed 2026-08-20 (N65) — the cause is a merge conflict with the base,
  and the detector is `pnpm run ci:checks`. See "CI can run ZERO checks" in
  the Git/PR workflow section; this bullet is the symptom, that is the
  mechanism.**
- A build failing with `PluginError` and **exiting 0** while printing it.

**A stub built from an assumption cannot falsify it.** The sharpest instance:
every test of an external provider stubbed it with `httptest` returning 200,
because that is what the author believed the provider did. The suite was green,
thorough and mutation-tested, and confirming the wrong thing — and review could
not break the tie either, because the code and its tests agreed perfectly with
each other. Only a live call could. **Verify an external contract against the
real service at least once**, and record the measurement next to the code that
depends on it.

Three corollaries worth stating separately, because each was arrived at the hard
way:

- **Absence is not evidence.** No checks is not passing; no output is not
  silence; a grep that finds nothing has found nothing, not proven nothing is
  there. (`gh run list --branch` will hand you a green run for a stale commit —
  compare `headSha` against the PR's `headRefOid`.) **The sharpest instance is
  CI itself: count the check runs, never the failures — `pnpm run ci:checks`.**
- **A guard whose outcome is redundant still needs a test**, on its *message*
  if not its effect — otherwise a surviving mutation reads as dead code, and
  "the tests still pass without it" is a very persuasive argument for deleting
  something load-bearing.
- **A watcher pinned to a SHA must check the SHA still exists**, and this is the
  MIRROR of everything above: not a check that could not fail, but **a check
  that could not succeed, because its subject had ceased to exist.** Measured
  2026-08-20 on #400: a background poller was armed on `e3d148d` to wait for its
  check runs; the branch was then rebased and force-pushed, leaving that commit
  on no branch at all. The poller kept asking about it for fifteen minutes,
  found zero checks — correctly, there were none and never would be — and
  **exited 1 with "N65 reproduced"**.

  **A false red is worse than a false green here, for two reasons.** It is
  *self-corroborating*: it names a real bug that was really happening an hour
  earlier, so it reads as confirmation rather than as an error. And the timing
  is the trap — had it landed *before* the rebase finished it would have read as
  fresh evidence of a problem already fixed, sending you back to re-diagnose
  something solved. The same discipline as `gh run list --branch` above
  (`git branch --contains <sha>` returning nothing means your subject is gone),
  applied to anything that watches, polls or retries against an identifier that
  a rebase, a force-push or a cleanup can invalidate underneath it.

### And verify that it can PASS (hard rule)

**The same instrument, pointed the other way: before shipping a gate, check that
its exit gesture is one somebody actually performs.** A gate that never opens
gets ripped out within a week — and it takes the problem it solved out with it,
because the removal looks like unblocking rather than regression.

This is not symmetry for its own sake. It was measured on N456 (#456), whose
first design released a latch when somebody ticked the ticket's evidence
checkbox. That is the obvious gesture, it reads as free, and it would have
deadlocked every device ticket in the repo — because:

**0 of 415 acceptance-criteria checkboxes in this repository's entire issue
history have ever been ticked.** Not the evidence ones. *Any* of them.

Nothing about the code would have been wrong. The self-test would have passed,
the mutation testing would have been clean, and the mechanism would have been
unsatisfiable in production by a convention nobody had written down, because
nobody had noticed it. The exit became an attestation comment instead, which is
a gesture people already make.

So when a check, gate or latch has a *release* condition, ask the same question
you ask of its trigger: has this ever happened here? `git log`, the issue
corpus and the PR history all answer it, and the answer is occasionally zero.

## Known gotchas

**Everything about apps/mobile native builds — declared-but-not-installed
native deps, `app.json` permission traps, Release-build verification,
Simulator/device quirks, legacy Expo Go failure modes — moved to the
`vola-mobile-build` skill.** Load it before touching a native build issue in
`apps/mobile`; it was the majority of this section's bulk and none of it
matters to a backend/web/admin task, so it no longer costs every agent on
every spawn. The entries below are the ones general enough to stay here.

- **`secrets.txt`** may show up untracked in the repo root containing what looks like a live API key. Never stage or commit it — flag it to the user instead.
- This Next.js version renamed the `middleware.ts` file convention to `proxy.ts` (same `clerkMiddleware()` export, just a renamed file). Separately: `next dev --hostname 127.0.0.1` breaks when a `proxy.ts`/`clerkMiddleware()` is present — Next's Proxy runtime tries to self-fetch via `localhost` internally and fails (`ECONNRESET`, surfaces as a 500). Use `--port` alone when running concurrent dev instances; never pass `--hostname`.
- pnpm blocks native build scripts (`sharp`, `unrs-resolver`, etc.) by default — they need explicit `allowBuilds: true` entries in `pnpm-workspace.yaml` or installs fail.
- Railway: the real project is **still named `formspan`** — the VOLA rename covered the repo and code, not the external service accounts (Railway, Clerk). Don't "correct" it in docs until it's actually renamed in the Railway dashboard. Its `staging` environment runs `api`, `web`, `admin` and a real Postgres, all live, and the three app services auto-deploy on every push to `main`. Its `production` environment has no services — no production Postgres, no production API. Both verified 2026-09-14; `docs/architecture/deployment.md` has the table and a read-only re-verification recipe. Note that Nixpacks-built services (`web`, `admin`) need `NIXPACKS_INSTALL_CMD` set to bypass corepack — see `railway/web.toml`. An **unrelated pre-existing project, `dynamic-trust`** (service `medical-portal-api`), sits in the same Railway account — it is not ours; never touch it.
- **This host's Colima config shares only `$HOME` into its Docker VM, and a bind mount outside that comes back SILENTLY EMPTY rather than erroring** (N188/#604, `engine/internal/worker/sandbox.go`). Measured directly: `docker run -v /var/folders/.../some-temp-dir:/workspace alpine ls /workspace` — a real host directory with a real file in it — shows an empty `/workspace` inside the container, no warning anywhere. `/var/folders/...` is macOS's system temp directory, which is exactly what `mktemp -d` and Go's `t.TempDir()`/`os.MkdirTemp("", ...)` resolve to when given an empty base — so any code that bind-mounts a path built that way (rather than one under `$HOME`) silently sandboxes against nothing. The symptom downstream is a confusing "no such file" from whatever command runs inside the container, which reads as a bug in that command and is nothing of the sort. `engine`'s sandbox now guards this itself (`verifyMount` checks for a known-present file, e.g. `.git`, before running anything else, and fails with a clear message naming the cause) — but this is a property of THIS HOST's Colima config (`mounts: []` in `~/.colima/default/colima.yaml`, with the comment "Colima default behaviour: $HOME is mounted as writable"), not of Docker generally: Docker Desktop and native Linux Docker typically share any host path. If Docker ever moves off Colima here, or Colima's config changes, re-measure before assuming this constraint still holds.
- **This host's Colima VM is also small (2 CPUs / 2GiB — `~/.colima/default/colima.yaml`) and shared by every concurrent Docker use on the machine**, which per this repo's own worktree/parallel-agent convention routinely means several sessions' `engine` tests at once (N470/#799, `engine/internal/worker/egress.go`). `internal/worker`'s egress-broker tests each start a sidecar container that does a cold `go run .` compile (no persisted build cache), and under real contention from other concurrent sessions on this shared daemon that measurably took **30s** for a single isolated test with no local parallelism at all — confirmed live by watching `docker ps` show fresh, rotating `RunID`s that weren't this session's own. This is the "apparatus flakiness" class the "Verify that a check can fail" section already names for a downed Colima; a slow-but-up Colima under contention is the same category with a different symptom (a readiness timeout, not instant failure) — see that section and `docs/decisions/history.md`'s N470 entry for the fuller writeup, including a related cancellation-race bug in the same file that could leak the broker's own Docker network and was fixed alongside this.

## Where to look for more

- [docs/decisions/history.md](docs/decisions/history.md) + [docs/decisions/entries/](docs/decisions/entries/) — the full chronological narrative, frozen file then one file per entry. `cat docs/decisions/history.md docs/decisions/entries/*.md` reads both; `docs/decisions/entries/README.md` holds the naming scheme
- [docs/architecture/apps.md](docs/architecture/apps.md) — per-app architecture detail (Clerk auth flows, ownership models, the `llm` platform package) that the repo map above only summarizes
- [docs/architecture/deployment.md](docs/architecture/deployment.md) — environments, Railway topology, migrations
- [docs/architecture/repo-identity.md](docs/architecture/repo-identity.md) — which repository and board the tooling acts on, where those names live (`.vola-agent/policy.json` → `board`), and why each remaining literal stays
- [docs/architecture/api-conventions.md](docs/architecture/api-conventions.md) — full REST/OpenAPI conventions
- [contracts/public.openapi.yaml](contracts/public.openapi.yaml) — the wire contract
- [docs/testing/scenarios/](docs/testing/scenarios/) and [docs/testing/functional-scenarios.md](docs/testing/functional-scenarios.md) — recommended functional test scenarios per feature
- [docs/design/motion-audit-2026-09/](docs/design/motion-audit-2026-09/) — three independent audits of the interface against `apple-design` / `improve-animations` / `find-animation-opportunities`, merged into 16 units of work. Start at `00-merged.md`; its **"Do NOT do these"** list is the part worth reading before adding motion anywhere.
- [docs/testing/device-checks.md](docs/testing/device-checks.md) — the ranked script for what **no test can reach**: camera, microphone, keyboard, speaker, permission prompts, safe areas, a gym with no signal. Measured, not guessed — 44 of 93 mobile screens/components execute zero statements under the suite, and 0 of 40 web/admin pages have a test that renders them.
- **The open list — GitHub Issues on the [`VOLA` board](https://github.com/users/dmytro-ch21/projects/2)**: every known gap, fix and queued feature
- [docs/TASKS.md](docs/TASKS.md) — the archive of that list up to 2026-08-20, and the live home of the `T` traps
