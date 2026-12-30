## 2026-12-29 — N595: the year recap's fact cards, on the server (#1326)

`GET /v1/recaps/{year}` gains `mat`, `iron`, `game` and `promotion`, each null
when there is not enough logged. Gates are in `recap/facts.go`.

- **The lift is the most-trained exercise that rose**, not the biggest rise, so
  an accessory going 5 to 10 kg does not stand in for the squat.
- **Assisted pull-up and dip machines never count**: their weight is the help
  given, so a bigger number is a weaker lift. The calibration count uses the
  same rule.
- **Tonnage and time are History's rules** over finished sessions, checked
  against `History` itself in the test.
- A trailhead recap carries the promotion and no sport cards.
- `degree` is added to the plan's promotion shape, for black belts.
- **Reachable on a phone**: not yet. The app ignores these fields until N597
  draws them.

The thresholds are still the plan's, not measured: the calibration tool has not
run against real data.

After review: no card says zero (an iron card needs some weight lifted, a mat
card some time), mat minutes are floored as History shows them, and the tag
join carries the user id so it uses its index.
