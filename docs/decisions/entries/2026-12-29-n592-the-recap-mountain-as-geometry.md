## 2026-12-29 — N592: the year recap's mountain as geometry (#1323)

`apps/mobile/lib/recapRidge.ts` turns weekly minutes into polygons, with no
colour or rendering, so the shape rules are tested as numbers.

- Weeks are blended 1-2-1, except the biggest one, which is drawn as it is: a
  blend of the others can never exceed it, so the summit is always the real
  biggest week.
- A sport that happened is at least 3 units tall, taken from the band below so
  the column does not grow.
- Monochrome mode has one grey for every sport, so the mountain has its own
  three-step ramp (`ridgeColors`).

Nothing renders it yet; the story screen (N593) does.
