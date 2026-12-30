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

Not done here: sharing (N594), the fact cards and badges (N595 to N597), and
any look at it on a device.
