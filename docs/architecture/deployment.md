# Environments & deployment

**Last verified: 2026-12-29 for what GitHub and the public domains can show** — deployments of `api`, `web` and `admin`, and an HTTP request to each. Facts that only the Railway project itself shows (what `production` holds, volumes, images, custom domains, buckets) were **last measured 2026-09-14** with `railway status --json` and have not been re-measured since. Both recipes are under *Re-verifying this section*, below. In this file, **built** means the code and config exist in this repo, **live** means it is running on Railway and answering requests, and **planned** means the agreed direction, not created anywhere yet. Nothing re-checks this automatically, so if that date is old, re-verify before acting on anything in the next section.

## Development — built

Runs directly on a developer's machine, no Railway environment:

```bash
docker compose up -d   # local Postgres on :5432
cd backend && go run ./cmd/migrate up
pnpm run dev:api        # Go API on :8080
pnpm run dev:web        # Next.js on :3000
pnpm run dev:admin      # admin console on :3001 (or the next free port)
pnpm run dev:mobile     # Metro on :8081, for the development build
```

Config comes from real env vars / `.env.local` (see `backend/.env.example` and `apps/web/.env.example`), not baked into images. `apps/web/.env.local` is gitignored and points `NEXT_PUBLIC_API_URL` at `http://localhost:8080`. Local Docker runs via Colima (CLI-only, no Docker Desktop) — see `docker-compose.yml` at the repo root for the Postgres service definition.

## Staging & production — staging is live, production is empty

Railway project `formspan` exists — still under its pre-rename name; the VOLA rename covered the repo and code, not the external service accounts. It has two environments, `staging` and `production` (no permanent Railway environment for local dev, that's the section above). **`staging` runs every service that has code behind it. `production` has no services at all** — on 2026-09-14 it held one volume, `postgres-volume-mMgH`, with no service instance attached, so there is no production Postgres and no production API. On 2026-12-29 GitHub still had no deployment record for any environment but `formspan / staging`.

Topology:

| Service (Railway name) | Public? | State |
|---|---:|---|
| `api` (`api.vola-fitness-platform`) | Yes | **live on `staging`** — `railway/api.toml`, Dockerfile build. `https://apivola-fitness-platform-staging.up.railway.app/v1/readyz` answers 200 |
| `web` (`web.vola-fitness-platform`) | Yes | **live on `staging`** — `railway/web.toml`, Nixpacks build. `https://webvola-fitness-platform-staging.up.railway.app/` answers 200 |
| `admin` (`admin.vola-fitness-platform`) | Yes, authenticated | **live on `staging`** — `railway/admin.toml`, Nixpacks build. `https://adminvola-fitness-platform-staging.up.railway.app/` answers 200 |
| `postgres` (`Postgres`) | No | **live on `staging`** — Railway's `postgres-ssl:18` template image on a volume (image measured 2026-09-14), migrated by `api`'s pre-deploy (see *Migrations* below). Shared for dev/staging testing purposes for now; no separate `production` Postgres yet. |
| `admin-api` | No | planned — no `admin-api` binary exists. The console's `/v1/admin/*` endpoints are served by `api` today. |
| `worker` | No | planned — no worker binary exists yet |
| `scheduler` | No, cron | planned — no scheduler binary exists yet |
| `redis` | No | planned — not needed yet |
| object storage | — | **not on Railway: Cloudflare R2.** A public-read bucket serves the exercise catalog's media (`MEDIA_BASE_URL`, see *Exercise media* below); a private bucket holds check-in photos, belt-promotion photos and avatars (`R2_*`, presigned by `backend/internal/platform/objectstore`). Whether `staging` has these variables set has not been checked — verification deliberately reads no service variables. |

(`backend/cmd` builds `api`, `migrate`, `seed`, `exportcontent`, `shadowreplay` and `recapcalibrate` — none of the planned binaries. `engine/`'s dev engine is not deployed either.)

**`api`, `web` and `admin` deploy automatically on every push to `main`.** Measured 2026-12-29: `main`'s head, `5bca8a83`, carries a successful Railway commit status for each of the three services, within about ten minutes of landing. Each deployment reads its config from the repo — on 2026-09-14 Railway recorded `/railway/api.toml`, `/railway/web.toml` and `/railway/admin.toml` — so a change to those files ships with the merge that contains it. There is no staging branch between a merge and `staging`.

The `staging` environment's Postgres credentials live in `backend/.env.staging.local` (gitignored, never commit). `DATABASE_URL_PUBLIC` works from anywhere (Railway's TCP proxy) — useful for manually running `migrate` against staging from local dev. `DATABASE_URL_INTERNAL` only resolves from inside Railway's network, for when the `api` service itself is deployed there.

Add each service's `railway/*.toml` and wire it into the Railway dashboard only once the corresponding code exists (`admin-api`, `worker`, `scheduler` binaries) — no point configuring a deploy target for a binary that doesn't exist.

### How `api`, `web` and `admin` build

All three are services on the same repo, with different root directories:
- `api` — root directory `backend/`, builds via `backend/Dockerfile` (Docker builder). One image; `go build -o /app/bin/ ./cmd/...` picks up every `cmd/*` binary automatically as more get added (`admin-api`, `worker`, `scheduler`, `migrate`), so the same Dockerfile will serve those services later without changes — only their `railway/*.toml` start command differs. Root directory is scoped to `backend/` (not the repo root) so the build context is just the Go module, not the whole monorepo.
- `web` — root directory repo root (a pnpm workspace member can't build standalone without the root lockfile), builds via Nixpacks (auto-detected Node/Next.js). The build command in `railway/web.toml` calls a pinned pnpm (`npx --yes pnpm@11.17.0 … run build:web`); the start command is `pnpm --filter web start`.
- `admin` — the same shape as `web`: repo root, Nixpacks, the pinned-pnpm `build:admin` / `pnpm --filter admin start`, healthcheck on `/`. Both Nixpacks services need `NIXPACKS_INSTALL_CMD` set on the service to get past corepack — `railway/web.toml` carries the detail.

### Account deletion needs a Clerk secret key

`api` removes an athlete's sign-in 30 days after they ask to delete their
account (N600), using Clerk's Backend API. Set `CLERK_SECRET_KEY` on the `api`
service to the secret key of **the same Clerk instance as `CLERK_ISSUER`**.
Without it the data is still erased, the sign-in stays, and the API logs an
error every hour.

### Domains (planned)

Today every public service answers on its Railway-generated `*.up.railway.app` domain (the three URLs in the table), and no custom domain was attached to any of them on 2026-09-14. The planned public names are `web.yourdomain.com`, `api.yourdomain.com` and `admin.yourdomain.com` (none registered yet — placeholders in `.env.example` files). `admin-api`, `worker`, `scheduler` and `redis` are planned to stay on Railway's private internal networking. **Postgres is not private in that sense today**: it has no HTTP domain, but `DATABASE_URL_PUBLIC` above reaches it through Railway's TCP proxy (not re-tested).

### Re-verifying this section

First, without the Railway CLI. These need only `gh` and the public domains:

```bash
git fetch origin
gh api repos/{owner}/{repo}/commits/$(git rev-parse origin/main)/status --jq '.statuses[] | "\(.context) | \(.state)"'   # the latest Railway status per service
gh api 'repos/{owner}/{repo}/deployments?per_page=100' --jq '[.[].environment] | unique'                             # which environments Railway has reported to GitHub
curl -sS -o /dev/null -w '%{http_code}\n' https://apivola-fitness-platform-staging.up.railway.app/v1/readyz          # 200: up, migrated, DB reachable
curl -sS -o /dev/null -w '%{http_code}\n' https://webvola-fitness-platform-staging.up.railway.app/
curl -sS -o /dev/null -w '%{http_code}\n' https://adminvola-fitness-platform-staging.up.railway.app/
```

That cannot see a service or volume that GitHub was never told about. For the rest of the topology, from a checkout linked to `formspan`, run `railway status` first: it names the project, and that name must be `formspan` — the same account also holds the unrelated `dynamic-trust`, which is never ours to touch.

```bash
railway status --json   # each environment's services, latest deployment status, deployed branch and commit, domains
```

None of these reads a service variable. **This is a recipe, not a check**: nothing runs it, so the dates at the top of this file are the only signal of how stale the rest is. Update them when you re-run it, and the table whenever the two disagree.

**When to re-run it:** in the same pull request as any change to a `railway/*.toml`; after a service or environment is added to or removed from Railway; and before any change that acts on what this section says is deployed. Nothing enforces those triggers yet — they are a stated cadence, not a gate.

### Migrations — tooling built, applied everywhere that currently has a database

`cmd/migrate` (golang-migrate, plain versioned SQL in `backend/migrations/`) runs today against: local docker-compose Postgres, CI's ephemeral Postgres service container, and the real Railway `staging` Postgres. On Railway it runs exactly once per deploy, as the `api` service's pre-deploy command — never independently from `worker`/`admin-api`, to avoid concurrent-migration conflicts.

That command is `/app/bin/predeploy`, a script baked into the image that runs `migrate up` and then `seed`. It is a **single token** deliberately. The previous value, `"/app/bin/migrate up && /app/bin/seed"`, ran migrations and silently never ran the seed: Railway executes `preDeployCommand` as argv without a shell, and discarded everything from `&&` onward. Migrations applied, the healthcheck passed, and staging served an empty exercise catalog behind a green deploy. Only counting rows in the deployed database surfaced it.

**`cmd/migrate` refuses to migrate a database it cannot vouch for** (added after the 2026-08-20 incident, issue #465). An unmerged branch's `000069`–`000071` were applied to the staging Postgres by hand; staging's recorded version went to 71 while `main` topped out at 70, and every subsequent `api` deploy died in this pre-deploy phase with `no migration found for version 71`. The API stayed up on its last container, so it failed as a *stale* environment rather than a down one, and nothing went red on a dashboard for forty minutes. CI could never have caught it: the `Backend (Go)` job migrates a throwaway database that starts at zero, so a collision against a real environment is invisible there and stays green forever.

The guard: `up` against a **non-local** database requires the migration files to be byte-identical to `origin/main`, and `down` against one is refused outright. **The Railway path needs nothing set.** `backend/Dockerfile` links the binary with `-X …/migrateguard.BuildChannel=deploy`, so the image attests to its own provenance and never looks for a git repository it does not have — if you ever replace that build line, keep the `-ldflags`, or every deploy will refuse to migrate. There is deliberately no environment variable that disables the guard: anything readable from a shell would be exported in a shell profile within a fortnight. `migrate status` is read-only and always allowed, and is the right thing to point at staging when you need to know its version. Detail in `backend/internal/platform/migrateguard`.

**Neither incident above would have flipped a healthcheck red, because `/v1/healthz` (the only one that existed) is liveness-only — no DB, no dependencies.** A failed or silently-skipped predeploy step left a stale environment serving with the process itself perfectly alive, which is exactly what a liveness probe cannot see by design. N163/#540 (2026-09) adds `/v1/readyz` (`backend/cmd/api/readyz.go`): it pings the database on a short bounded deadline and compares `schema_migrations`'s recorded version (and dirty flag) against the highest migration file embedded in the running binary, returning `503` on any mismatch. `railway/api.toml`'s `healthcheckPath` now points there instead of at `/healthz` — Railway's `[deploy]` block has exactly one healthcheck slot, so it gets the stricter of the two checks (a live-but-not-ready process must not receive traffic either). AI/LLM provider health is explicitly excluded from `/readyz` — see the comment on `readinessChecker` in that file, and the N163 history entry.

The seed is part of pre-deploy rather than a one-off because migration 000004 creates an empty `exercises` table; without it the API serves `{"exercises": []}` forever, which no healthcheck or error can distinguish from working. It is idempotent, so running it on every deploy is the intended usage.

### Exercise media — R2, and why replacing a picture is not enough

Assets live in a Cloudflare R2 bucket. Only the **storage key** is in Postgres (`exercise_media.storage_key`); the API assembles the public URL at read time from `MEDIA_BASE_URL`, so moving bucket or CDN is an env-var change rather than a data migration.

**Replacing the bytes at a key does not, on its own, reach anyone.** Storage keys are stable by design — an exercise's thumbnail is `.../thumbnail.webp` for as long as the exercise exists — so a re-upload leaves the URL byte-identical and every cache in the path keeps serving the old picture. Three layers, in the order they bite:

1. **`expo-image`'s disk cache on the phone.** Keyed by URL, and it **never revalidates**. A device that loaded the old image keeps it until the app is deleted. There is no in-app cache-clear. This is the one that makes the problem permanent rather than temporary.
2. **Cloudflare's edge.** Serves what it has for as long as it considers it fresh.
3. **No `Cache-Control` on the objects.** R2 returns only `ETag` and `Last-Modified`, so caches fall back to *heuristic* freshness — commonly ~10% of the age since `Last-Modified`, which lengthens as the file gets older and is unpredictable by design.

So the API versions the URL: `?v=<exercise_media.updated_at as unix seconds>`. New bytes become a new resource, which is the one lever all three layers honour. The bucket ignores the parameter and returns the object — verified against the live bucket, same `ETag`, HTTP 200.

**Clients must treat `url` as opaque.** Reconstructing it from `storage_key` throws the version away and reinstates the whole problem.

#### How to actually replace an image

**Preferred: change the storage key.** Put a content hash in the filename — `thumbnail.a3f9c1.webp`. The seed's upsert only writes when `(storage_key, content_type, width, height)` differ, so a new key bumps `updated_at`, touches the parent exercise's `updated_at` (which is what lets a delta-syncing client learn an image changed at all), and produces a new URL. No manual step, and it makes the stale-cache failure structurally impossible.

Storage keys are validated at seed time against `^[a-z0-9/._-]+$`. `?` and `#` are rejected rather than escaped because both break the assembled URL silently — a `?` truncates the path, and a `#` makes everything after it a fragment the server never receives, which turns cache-busting off for that one asset with nothing reporting it.

**If you must keep the filename**, uploading to R2 touches nothing in Postgres, and re-running `cmd/seed` will *not* help — its `IS DISTINCT FROM` guard sees identical values and suppresses the update. Bump both rows by hand:

```sql
UPDATE exercise_media SET updated_at = now()
WHERE storage_key = 'exercises/barbell-back-squat/thumbnail.webp';

-- The parent too. `upsertMedia` deliberately touches it whenever media
-- changes, because a client delta-syncing on `exercises.updated_at` would
-- otherwise never learn an image was swapped — the exercise row itself didn't
-- change. Bumping only the media row reintroduces exactly that blind spot.
UPDATE exercises SET updated_at = now()
WHERE id = 'barbell-back-squat';
```

(No client delta-syncs yet — mobile refetches the whole catalog — so today only the first statement is load-bearing. The second is what stops this runbook silently defeating the delta sync the moment one exists.)

To verify what R2 actually holds, bypassing every cache:

```bash
curl -sI "$MEDIA_BASE_URL/exercises/.../thumbnail.webp?bust=$(date +%s)" | grep -iE 'etag|last-modified'
```

#### Two things to fix before real users

- **`MEDIA_BASE_URL` currently points at an `r2.dev` URL.** That is Cloudflare's *development* endpoint: rate-limited, and — the part that matters — it has **no zone, so there is no cache-purge API for it**. Once the edge holds an object you wait it out. A custom domain on the bucket restores purge and `Cache-Control` control. Cloudflare documents r2.dev as development-only.
- **Set `Cache-Control` at upload time.** With versioned URLs the right value is `public, max-age=31536000, immutable` — cache forever is correct precisely because a given URL can never mean different bytes.

The per-sport placeholders in `defaultMedia` have no database row, so their version comes from the hand-maintained `defaultMediaRevision` constant. **Bump it when you replace a `_defaults/` asset**, or those are the one set of images that can never change.

### Which environment the console writes to

Content authored in the admin console is live immediately, so the operator has
to be able to see which database they are editing. Two variables, set together:

| Variable | What it does |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | **The actual switch** — which backend the console talks to. |
| `NEXT_PUBLIC_CONTENT_ENV` | **The label** — `local`, `staging` or `production`, shown as a badge in the masthead on every screen. |

**Currently staging**, because there is no production Postgres yet. Moving to
production is changing both, in whatever sets them for that deployment.

They are two variables rather than one derived from the other on purpose: a
badge that guessed the environment from the API hostname would be a rule that
holds until someone adds a domain, and being wrong is exactly what it exists to
prevent. The cost is that they can disagree — set them together, and note that
nothing yet asserts they match.

Unset behaves deliberately: against a `localhost` API it shows "Local" quietly,
and against a remote one it shows **"Unlabelled environment"** in red rather
than inventing a reassuring default.

### Content snapshots — the backup for console-authored content

Content written in the admin console is live immediately and lives **only in
that environment's database**. `//go:embed` seeds a fresh environment from
`techniques.json` / `exercises.json`, so a console-authored row is in neither
until it is exported. `.github/workflows/content-snapshot.yml` does that on a
schedule (04:00 UTC daily, plus `workflow_dispatch`) and opens a single
force-updated pull request.

**It is a backup, not a publish.** Athletes see a console edit the moment it
saves. The snapshot decides two other things: whether a *fresh* environment
would have the content, and whether it survives losing the database.

**Setup — one manual step, and until it is done the job skips.** Add a
repository secret named `CONTENT_DATABASE_URL` pointing at the environment where
content is authored (production once it exists; `staging` in the meantime).
Without it the workflow reports "not configured" and exits green, deliberately:
a red cron job every morning is how a backup job gets ignored.

Two things worth knowing before relying on it:

- **CI does not run on the PR it opens.** A pull request created with the
  default `GITHUB_TOKEN` does not trigger other workflows — GitHub blocks that
  to stop workflows recursing. The job therefore validates its own output
  (`TestSeedData_IsValid` over the written files) and refuses to open the PR if
  the export cannot seed. A PAT would restore normal CI, at the cost of a
  credential to manage.
- **The loss window is the schedule.** Up to a day of console authoring is
  unbacked at any moment. Fine for one author; the cron line is the first thing
  to change if that stops being true.

### PR / preview environments (planned, deferred)

Not set up yet. When added, they must use separate database/bucket instances from staging and production — never production data.

## Mobile distribution — EAS Build, and why TestFlight ships from `beta` not `production`

**The Expo project is `@dchobotar/vola`** (`owner` + `extra.eas.projectId` in
`apps/mobile/app.config.js`). `eas init` creates it server-side but cannot
write back into a dynamic config, so the id is committed by hand; without it
every build re-prompts and can silently create a second project.

**Build profiles** (`apps/mobile/eas.json`):

| Profile | Distribution | Environment | Used for |
|---|---|---|---|
| `development` | internal | development | the dev client, simulator included |
| `preview` | internal | preview | ad-hoc internal installs |
| `beta` | **store** | preview | **TestFlight** — extends `preview`, overriding distribution and turning on `autoIncrement` |
| `production` | store | production | the App Store. **Currently unbuildable, on purpose** |

**Why `production` is unbuildable, and why that is correct.**
`apps/mobile/package.json`'s `eas-build-pre-install` hook runs
`validate-production-config.mjs --build-hook`, which fails a production build
whose resolved `EXPO_PUBLIC_API_URL` is missing, a placeholder, or a staging
host (N132/#536). There is no production Postgres and no production API, so
the only real backend is the Railway `staging` one — which holds the actual
athletes' data. A production build therefore cannot honestly be produced yet,
and the guard says so rather than shipping a binary pointed somewhere wrong.

Measured 2026-09-30, on EAS's own machine: build `dfd18fd1` on the
`production` profile errored in the pre-install hook 44s in, with
`Application Archive URL: null` — it failed before producing an archive.

**`beta` is not an evasion of that guard.** The hook is gated on
`EAS_BUILD_PROFILE === 'production'` by its own design, so `beta` skips it;
and `beta` targets the existing API deliberately, because the alternative —
a fresh backend, or a production Clerk instance — gives every existing athlete
a **new user id and an empty account**. Clerk's development and production
instances are separate user directories; moving to `pk_live_` needs a planned
export/import plus a backend user-id remap, not a config edit.

**Consequence worth stating plainly: TestFlight testers read and write the
same database the existing users do.** That is intended while the testers are
the same handful of people, and it is the thing to revisit before the tester
list grows.

**Where runtime values live.** The committed `eas.json` sets
`EXPO_PUBLIC_API_URL` itself for `development` (`localhost`) and `preview`
(the staging API, which `beta` inherits). The `production` profile holds no
real value, and the validator refuses one: its API URL, like the
`EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` and `EXPO_PUBLIC_CLERK_JWT_TEMPLATE` for
every profile, comes from the EAS environment, registered with
`eas env:create` (now `eas env:set`). A build that is missing one does not
fail — it ships a bundle with an empty string, which is the
`EXPO_PUBLIC_*`-at-build-time trap, relocated to the cloud.

**Credentials** are managed by EAS (distribution certificate + provisioning
profile, Apple team `T5A46UDR5Y`). Creating them is interactive once; after
that builds run non-interactively. **Submitting** uses an App Store Connect
API key, deliberately **not** committed — an absolute machine-local `.p8`
path in a shared repo is a trap — so it comes from the environment:

```bash
export EXPO_ASC_API_KEY_PATH=/path/to/AuthKey_XXXXXXXX.p8
export EXPO_ASC_KEY_ID=XXXXXXXXXX
export EXPO_ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx

cd apps/mobile
npx --yes eas-cli@24.8.0 build  --platform ios --profile beta --non-interactive
npx --yes eas-cli@24.8.0 submit --platform ios --profile beta --latest
```

`pnpm --dir apps/mobile run submit:ios` is the **production** path, not the
beta one. It runs `--check-submit` first, which requires a numeric
`submit.production.ios.ascAppId` — and `eas.json` now has one, so that check
**passes and does not stop you**. Use `submit:ios:beta` for TestFlight.

## Why this split

Solo-developer constraint: local dev needs zero cloud dependency so iteration stays fast and free; staging/production need to exist to catch integration issues before users hit them, but only for services that actually have code behind them — provisioning a Railway service for `worker` before a worker binary exists would just be an empty box to maintain.
