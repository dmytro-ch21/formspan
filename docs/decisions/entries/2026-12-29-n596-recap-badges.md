## 2026-12-29 — N596: the year recap's badges, on the server (#1327)

`GET /v1/recaps/{year}` gains `badges`: `first_landing`, `drilled_landed`,
`new_peak` and `light_week`, each with its day, its basis and the session that
proves it. Only earned ones are listed. A promotion stays a card. Nothing is
stored, so deleting the proving session removes the badge, or moves it to the
next session that proves the same thing.

Choices the plan did not settle:

- **A claim of "first" or "best" looks at all history**, including earlier years.
  Only a finished session in the year can prove a badge, but an unfinished or
  older one can disprove it. The first landing is the same session the
  accomplishment list calls `first_scored`; if that one was never finished there
  is no badge.
- **New peak** is the year's heaviest set of an exercise, above everything before
  it, not merely above what was lifted 28 days earlier. A heavier set from last
  year, or from two weeks before, means it is not a peak.
- **Drilled, then landed** is per technique the first landing ever in a later
  session than one it was worked on in. One completed in an earlier year is not
  this year's. A drill tagged in a session never finished does not count.
- **A light week names its first session**, and the first such week is used.
  `light` intent does not count, only `deload`.
- **Above white belt** means any recorded promotion past white, dated or not.
- The technique and exercise names are not in the response. The card that draws
  these can add them as a new field.

`cmd/recapcalibrate` now counts the four badges through the endpoint's own
queries instead of its own SQL, which had already drifted from these rules.

- **Reachable on a phone**: not yet. The app ignores the field until N597.

Still unmeasured: how often each applies to real athletes.
