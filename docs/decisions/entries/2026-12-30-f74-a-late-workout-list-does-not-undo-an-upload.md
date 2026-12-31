## 2026-12-30 — F74: a late workout list does not undo an upload

`cacheWorkouts` took the downloaded list to be newer than any clean row. A push
confirmed after the list was requested broke that: the row was clean again and
the list lacked the change, so an edit was undone, a new workout dropped, or a
deleted one brought back.

`listWorkouts` now notes, on the list it returns, how far uploads had got when
it was requested; the push notes each row just before marking it uploaded; and
the cache leaves those rows alone until a later list. The mark travels with the
list so no caller can forget it. A list built by hand has no mark and is treated
as fresh.

The same mark guards two screens the reviews found: the workout screen no
longer adopts a fetched copy older than an upload, and the start screen shows
what the cache kept rather than the downloaded list.

Found by reading (W31 review) and reproduced in a test; not seen on a device.
