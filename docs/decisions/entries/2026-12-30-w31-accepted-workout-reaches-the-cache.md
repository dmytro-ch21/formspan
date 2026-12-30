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
- **No navigation if the screen was left** while the list was on its way.

**Left open.** `app/workout/[id].tsx` still shows a fetched plan without caching
it, so a plan that reaches that screen without being cached first would fail the
same way; the share paths now cache before opening. The window where a push
already running races a `cacheWorkouts` from another screen is unchanged.
