## 2026-12-29 — W29: a rep range's floor no longer raises a suggested target (#1313)

Three reps at 335 lb could come back as "335 x 8" (or x12 for endurance): the
weight was chosen from what was lifted, then `clampReps` raised the reps to the
floor of the range.

**Decided:** the range caps a target from above and never raises it from below.
A target can now sit under `rep_range.low`; the contract's "always inside
`rep_range`" is narrowed to say so. No rep target at all when nothing was done
unaided. A deload after reps below the floor keeps those reps at the lighter
weight instead of jumping to the top of the range.

**Not chosen:** a "far below the floor" threshold (any number would still invent
reps just inside it), and declining to give a target (it drops the half of the
advice that usually moves).

Both engines, so this is live for everyone on deploy.
