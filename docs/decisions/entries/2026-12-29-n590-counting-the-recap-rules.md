## 2026-12-29 — N590: a read-only count of who each recap rule applies to (#1321)

`backend/cmd/recapcalibrate` prints, for a year, how many athletes each card,
shape and badge rule applies to, and how many pass the gate for "the turn". It
runs in a read-only transaction and prints totals only, and takes edition and
shape from the same `recap.Build` the endpoint runs.

It was checked against a throwaway database. **It has not run on staging:** the
public proxy address in `backend/.env.staging.local` (dated 28 July) resets the
TLS connection, and reading Railway's variables for a new one was not done.
The thresholds therefore remain design guesses.

After review: fact cards are counted for the full edition only, the game card
gates on the most-landed technique, "First one in your log" is hidden above
white belt, assisted machines never count as a lift rise, errors print no
server text, and the "What you earned" card has its own count. A database test
puts one athlete on each side of each rule.
