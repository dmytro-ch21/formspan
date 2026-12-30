## 2026-12-29 — N593: the year recap on the phone (#1324)

The story (`app/recap.tsx`), its entry card on Today and You, and a
`recap_cache` table (`SCHEMA_VERSION` 46).

- **Offline after one load.** The server decides everything in the recap; the
  phone keeps the last answer. A 404 clears it, a failed request changes
  nothing, and a dismissal of Today's card outlives both.
- **The entry draws nothing without an answer from the server**, so before the
  new year, with `year_recap` off, or with under three sessions, neither screen
  changes.
- **No animation or haptics.** A card replaces the one before it, which also
  satisfies Reduce Motion and leaves no motion to gate. Swipe down is the
  modal's own.
- **The shape's name is on the last card only**, asserted in
  `recapStory.test.ts`.
- **Reachable on a phone**: it is a phone screen; web has none yet.
- **Tap zones are two zones laid over the card** (a third back, two thirds on).
  Reading `locationX` was wrong twice: it was compared with the wider scroll
  view, and it is relative to whatever child was touched.
- **The unsynced line counts its own rows** (finished, not deleted, that year),
  not the whole outbox: in January the outbox is mostly the new year.
- **Only a 404 with code `not_found` clears the cache**, so a gateway's 404
  cannot delete the offline copy.

Not done here: sharing (N594), the fact cards and badges (N595 to N597), and
any look at it on a device. **Behind the approved plan, to settle after a
device look:** no faint ranges behind the ridge, and no dotted path, start flag
or far hills on the Trailhead edition.
