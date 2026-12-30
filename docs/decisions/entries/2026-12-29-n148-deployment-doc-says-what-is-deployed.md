## 2026-12-29 — N148 (#552), in part: deployment.md stops saying staging and the admin app do not exist, and says when each claim was checked

Written and first measured on 2026-09-14 (PR #1233). It did not land then; it was re-checked on 2026-12-29 before landing, and this entry says which facts are from which day.

**What was wrong.** `docs/architecture/deployment.md` contradicted itself and the live project in six places:

- its first paragraph said "no live staging/production services exist yet";
- its section heading said application services were "still not provisioned";
- its table said `web` and `admin` were "in progress", and that `admin-web` was "not built — no admin app exists yet", beside a `railway/admin.toml` that has been on `main` since 2026-07-28 (`f3f36dc5`);
- its `files` row said "no object storage usage yet", while the same file's *Exercise media* section describes the R2 bucket the API reads;
- its *Domains* paragraph put `postgres` on private networking, "never public", a few paragraphs after describing `DATABASE_URL_PUBLIC` through Railway's TCP proxy.

CLAUDE.md's Railway gotcha carried the same stale claim ("`web`/`admin` are in progress") and is corrected with it. So did a bullet in the *Open items* list at the end of `../history.md`, "No Railway `api` or `web` services exist yet, only Postgres". That file is now frozen (H58), so the bullet stays as written and **this entry supersedes it**.

**Why it was worth a ticket.** The dev engine hands `deployment.md` to a run as one of its two default documents when the run's diff matches no context-map entry (`DefaultDocs`, `engine/internal/devengine/contextbuild.go`), and the same file refuses CLAUDE.md and `history.md`. In the runs with the least other guidance, this file is read cold.

**Measured 2026-09-14**, read-only, with `railway status --json` and the public URLs: `staging` had `api`, `web`, `admin` and `Postgres` (the `postgres-ssl:18` template image on a volume); `production` had no service instances and one unattached volume, `postgres-volume-mMgH`; no service had a custom domain and the project had no Railway buckets.

**Re-checked 2026-12-29**, with `gh` and the public URLs only:

- `main`'s head, `5bca8a83`, has a successful Railway status for each of `api`, `web` and `admin`.
- `/v1/healthz` and `/v1/readyz` answer 200; the web and admin roots answer 200.
- GitHub has no deployment record for a `production` environment.
- **Not re-measured:** everything only the Railway project itself shows (the production volume, the Postgres image, custom domains, buckets). The doc dates those 2026-09-14.

**Also corrected on 2026-12-29**, because it had gone stale in the meantime:

- `backend/cmd` gained `recapcalibrate` (N590).
- The private R2 bucket also holds belt-promotion photos.
- The *Mobile distribution* section said runtime values never live in `eas.json`; `development` and `preview` set `EXPO_PUBLIC_API_URL` there.
- It said `submit:ios` would refuse to run until a real App Store release; `submit.production.ios.ascAppId` is now set, so its check passes.
- It ran `pnpm exec eas`, but `eas-cli` is not a dependency; the package scripts use `npx --yes eas-cli@24.8.0`.

**Not done, so the ticket stays open.**

- The `docs/architecture/current/` layer, `docs/adr/`, `docs/runbooks/`, and per-doc `Status`/`Owner`/`Last verified` metadata (criteria 1 and 2). A restructure nobody has decided on.
- `history.md` becoming archival rather than required reading (criterion 3). H58 froze the file and moved new entries to this directory, for merge conflicts; CLAUDE.md still sends every reader to both for full context. Changing that is the project owner's call.
- A process that stops current-state docs rotting (criterion 5). What shipped is a dated recipe and a stated cadence that nothing enforces. A check against deployed state needs Railway credentials in CI; a credential-free gate belongs to whatever layer criterion 1 settles on.
