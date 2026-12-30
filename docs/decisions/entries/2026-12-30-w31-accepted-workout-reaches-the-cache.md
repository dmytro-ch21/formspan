## 2026-12-30 — W31 (#1372): an accepted workout now reaches this phone

Accepting a shared workout opened `/workout/[id]` for the copy the server had
just made, and nothing wrote that copy to `workout_cache`. The detail screen
reads the cache, then the network, and shows the network answer without storing
it, so the plan looked right and every write to it matched zero rows: "This
workout no longer exists on this device." Offline it did not open at all.
`requestSync` pushes; it does not pull workouts, which the comment above the
old call got wrong.

Found by a code review of N606 (#1367), reproduced here before the fix: a test
on the real `sessionStore` and a real database fails on `origin/main`'s screen
with that exact message.

**Fix** (`app/shared/index.tsx`): after accepting a workout, one accept or
Accept all, `cacheWorkouts(userId, await listWorkouts(getToken, 'mine'))`
before anything opens. The whole list, because `cacheWorkouts` deletes cached
rows missing from it.

Three choices worth knowing:

- **The pull runs before `requestSync`.** A push landing between the list
  response and the cache write would leave a just-pushed plan marked synced and
  absent from the list, and the reconcile would delete it from the cache.
- **A failed pull does not open the plan.** The accept is reported as worked,
  and the screen says to open Workouts online, which fills the cache. Opening
  it would show a plan that cannot be saved.
- **No navigation if the athlete moved on** while the list was on its way,
  whether the screen was closed or another one was opened over it.

**Left open.** Calling `requestSync` after the pull only stops this screen
starting a push. A sync already running, or started by the foreground or backoff
timer, can still be acknowledged between the list response and the cache write:
`cacheWorkouts` then overwrites that edit with the older copy, or drops a
just-created plan until the next pull. It needs an owed plan change and an
overlapping sync, and the same window is in `workouts.tsx`, `session/start.tsx`
and `seed.ts`, so it belongs in `cacheWorkouts`, not here (F74). And
`app/workout/[id].tsx` still shows a fetched plan without caching it.
