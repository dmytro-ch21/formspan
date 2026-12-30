## 2026-12-30 — N606: programs and recipes on a profile page

A friend's page now lists their programs (their own workouts) and recipes.
Opening one shows what is in it, and **Save a copy** makes the viewer's own.

**What counts as theirs.** Everything of theirs except what somebody sent
them. A recipe already
recorded who sent it (`shared_by_user_id`); workouts did not, so a workout a
friend sent would have appeared on the recipient's page as their own. A commit
security review caught it. `workouts` now carries the same pair, set when a
workout is copied from somebody else, kept when the recipient duplicates it,
backfilled from accepted shares still on file, and anonymised on account
deletion. **A copy whose share row is already gone cannot be identified**, so it
is still listed.

**Not covered: a workout copied from a VOLA template or somebody's public
workout.** The phone makes that copy locally and records no origin, so it is
listed as the athlete's own, and stays copyable by their friends even if the
author later unpublishes it. The switch text says so. Excluding these needs the
phone to record where a copy came from; open for the owner to decide.

**A saved program is fetched into the phone's workout cache** before "Open your
copy" is offered, because a workout not in the cache cannot be edited. Saved
foods now re-reads when a sync finishes.

**Notes never leave**: neither shown nor copied. They are written to oneself.

**Same rule as the page** for opening and copying: friend, switch on, switches
saved, flag on; every refusal is one 404.

**Older builds** save five switches. The server does not turn the two new ones
on for a client that never showed them, so an athlete who already saved has
both off until they switch them on in the new build. Someone who has never
saved gets both on, per the owner's "all but weight".

A saved recipe is made on the server, so the phone forgets its last food pull
and syncs; a saved program opens straight from the server.
