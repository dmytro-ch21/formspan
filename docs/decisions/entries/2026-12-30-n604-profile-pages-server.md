## 2026-12-30 — N604 (#1365): profile pages, the server side

The owner asked for pages an athlete's people can visit: records, belts,
badges, posts, weight, programs, recipes. Decided with them the same day:

- **Accepted friends only.** Anyone else gets the name and photo, which the
  username lookup already gave.
- **A switch per section. All on except body weight**, which is health data.
- **Posts are automatic** (training, records, promotions, badges). Written
  posts need reporting and blocking before a public release (N607).

`GET /v1/users/{username}/page` plus `GET`/`PUT /v1/profile/page-settings`, in
a new module, `athletepage`, that holds the whole access rule in one handler.
The session read for a page lives in `feed` (`RecentOf`), so reads of somebody
else's sessions stay in one package.

**The sections are behind the `profile_pages` flag, off.** Defaults that are on
must not expose anything to somebody with no screen to turn them off; N605
builds that screen and turns the flag on.

**Friends see nothing until the athlete has saved their switches once.** The
recommended switches are the ones decided above, but the older
`share_training_with_friends` opt-in is off by default and the app says of it
"Off, and nobody sees anything". A page that filled itself would have broken
that for everyone who never opened the new screen, including older builds. N605
shows the screen with the recommended switches on and saves them.

**Records are the one set-level thing on a page**: the best set itself, without
the session, effort or notes. Pinned lifts first, else the most trained, six at
most. Badges are the BJJ firsts, not the year recap's, which has its own date.

Review found, and each is fixed with a test: a record could come from a workout
still in progress; the estimated 1RM let a friend work out the effort rating, so
a page does not carry it; records now give a date, not a time; and a viewer
whose own account is waiting to be deleted sees no section.
