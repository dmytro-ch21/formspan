## Accepting a shared workout on the phone (Sharing screen, W31)

**Happy path**
- Accept a shared workout: the copy opens. Add an exercise and Save, rename it,
  then delete a second accepted one. None says it no longer exists.
- Right after accepting, go offline and reopen the plan from Workouts: it opens
  with its exercises.
- Accept all with two workouts waiting: both are on the Workouts tab offline.

**Edge cases & errors**
- The accept succeeds and the connection drops before the workouts load: the
  screen says the copy is yours and to open Workouts when online, and does not
  open the plan. No error is shown for the accept.
- Press back while the accepted plan is still loading: the app stays where the
  athlete went.
- Workouts already on the phone, including one created offline and not yet
  synced, are all still listed after accepting.
