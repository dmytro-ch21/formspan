## 2026-12-30 — N600: deleting an account, server side (#1348)

There was no way to delete an account, which Apple requires of an app that
offers sign-up. This is the server half; the phone screens follow.

**Decided by the user:** copies friends received by sharing stay with them,
with the sender's name removed; public workouts and curricula are deleted; the
erasure happens 30 days after the athlete confirms it and can be cancelled
until then.

**How it works.** `/v1/account/deletion` (GET, POST, DELETE) records, reports
and cancels the request. An hourly job in the API erases due accounts: stored
photos first (their names come from the rows), then every row, in one
transaction, then the sign-in through Clerk. While the sign-in survives the
request is kept and the erasure repeated, so a second device's late upload goes
too. While pending, the account is hidden from username search, friend lists,
the feed and public workouts and curricula.

**The guard that matters.** The erasure is a list of statements naming the
columns each clears, and a test compares that list with the live schema. A new
table holding an athlete's id fails the build until it is added. A second test
puts a row in every such column, erases one athlete and checks the other's rows
are untouched. The test sees columns named `*user_id`, `*_by`, `user_a`,
`user_b` and `actor`; an id stored under another name would slip past it.

**Open.**
- `CLERK_SECRET_KEY` has to be set on the API service. Without it data is
  erased but the sign-in remains, and the API logs an error hourly.
- The Clerk call is taken from their docs and has not been run against the live
  service; the status for an unknown user is assumed to be 404.
- Server logs and database backups keep what they keep until they age out.
- Writes are not blocked while a deletion is pending; they are erased with the
  rest.
