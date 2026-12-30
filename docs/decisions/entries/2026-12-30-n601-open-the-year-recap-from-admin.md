## 2026-12-30 — N601: the year recap is opened from the admin app

The admin app has a Recap page with one choice for the current year: Off, Opens
on 1 January (the default) or Live now. It writes through `PUT /v1/admin/recap`,
behind `RequireAdmin`.

"Live now" is stored as a per-year switch (`year_recap_early_2026`), so choosing
it in December cannot open the next year's recap on 2 January. The request also
names the year on screen, and a stale page is refused.

The phone asked only for the finished year, so it now asks for the current year
first. Phones without that change never show an early recap. A year opened early
holds only the sessions so far.

Gap: not tried against a deployed admin app or on a phone.
