## 2026-12-29 — N591: the year recap's ridge and shape (#1322)

`GET /v1/recaps/{year}` is the first piece of the year recap (N588, plan in
`docs/design/year-recap-2026/`). It returns minutes per week per sport and a
name for the outline, derived on read with no table and no migration.

- **One 404 for "no recap"**: flag `year_recap` off or missing, the year not yet
  finished in the athlete's zone, or fewer than three ended sessions.
- **All date arithmetic in Go**, so one time-zone database decides which week a
  session is in.
- `from`/`to` are the first and last session days, so a short year can say
  "Your log starts 9 December".
- The shape thresholds are design guesses until N590 counts them against real
  data.

Open: the flag is off everywhere; nothing shows to anyone until it is turned on.
No `year_recap` row exists and nothing writes one, so turning it on is an
`INSERT` into `feature_flags` (an `UPDATE` would change nothing).
The card facts (N595) and badges (N596) extend this response.
