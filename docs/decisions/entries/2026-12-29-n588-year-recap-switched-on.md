## 2026-12-29 — N588: the year recap is switched on (#1317)

The user asked for the `year_recap` flag to be on. Nothing could set it: the
`featureflag` module only reads, so it is a migration that upserts the row.

- **It applies to every environment that runs migrations**, not only staging.
  Production has no database yet; when it gets one, the recap starts on there.
- **Nothing shows before 1 January.** The endpoint answers 404 until the year
  is over, and for an athlete with fewer than three sessions that year.
- **TestFlight build 9 already has the screen and the Today card**, so it needs
  no new build. It draws the mountain and totals; the fact cards and badges
  wait for N597.
- To turn it off, set `enabled = FALSE` on the row.
