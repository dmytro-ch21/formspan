## 2026-12-30 — N600: deleting an account, server side (#1348)

There was no way to delete an account, which Apple requires of an app that
offers sign-up. This is the server half; the phone screens follow.

**Decided by the user:** copies friends received by sharing stay with them,
with the sender's name removed; public workouts and curricula are deleted; the
erasure happens 30 days after the athlete confirms it and can be cancelled
until then.

**How it works.** `/v1/account/deletion` (GET, POST, DELETE) records, reports
and cancels the request; it can be cancelled only before the date. An hourly job
erases due accounts: stored photos first (their names come from the rows), then
every row in one transaction, then the sign-in through Clerk. The request is
closed on a later pass, after one more erase, so anything written with a token
that was still valid goes too. While pending, the account is hidden from
username search, friend lists, the feed, shares and public workouts and
curricula, and it cannot upload photos.

**What review changed.** The first version deleted a third athlete's share if
it was accepted during the wait; let a cancel "succeed" after photos were
already gone; erased the rows naming the photos when storage was unconfigured;
and counted Clerk's "no such user" as done, which a key from the wrong Clerk
instance answers for everyone.

**The guard that matters.** The erasure is a list of statements naming the
columns each clears, and a test compares that list with the live schema. A new
table holding an athlete's id fails the build until it is added. A second test
puts a row in every such column, erases one athlete and checks the other's rows
are untouched. The test sees columns named `*user_id`, `*_by`, `user_a`,
`user_b` and `actor`; an id stored under another name would slip past it.

**Open.**
- `CLERK_SECRET_KEY` has to be set on the API service, from the same instance as
  `CLERK_ISSUER`. Without it data is erased but the sign-in remains, and the API
  logs an error hourly.
- The Clerk call is taken from their docs and has not been run against the live
  service.
- A check-in or promotion photo whose earlier delete failed has no row left to
  name it, so erasure cannot find it. Closing that needs storage listing by
  prefix.
- A sign-in removed by hand in Clerk leaves the request open and logging until
  the row is deleted.
- Server logs and database backups keep what they keep until they age out.
- Other writes are not blocked while pending; they are erased with the rest.
