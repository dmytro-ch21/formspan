## 2026-12-29 — N587 (#1304): a place for food shared with you, and why it could not be found

The report was that food a friend sends cannot be found after accepting it.
N532 had shipped provenance and a "Recently shared" section, and the ticket read
this as a window that needed to become a place. It was also two bugs.

**The phone held only the first 50 saved foods.** The pull called
`GET /v1/nutrition/foods` with no limit, the server's default is 50 ordered by
name, and `cacheFoods` then deleted every synced row not in the answer. A
shared food whose name sorted past the fiftieth never reached the phone, and an
athlete with a long list lost the tail of it locally (the server kept it all).

The endpoint now pages: `cursor` in, `next_cursor` out (null on the last page).
The cursor carries the sort pair `(lower(name), id)` by value. A by-id cursor
would break if that food were deleted between pages: the next page would be
empty, read as "you have everything", and the client would delete the rest. The
phone walks every page, and **deletes only after seeing the whole list**. A
server without `next_cursor` (a new client against an old deploy) counts as
whole only when its page was short.

**Accepting landed on "not saved on this device".** The copy is made
server-side and the app navigates to it before the pull finishes; that screen
read SQLite once. It now reads again when a sync moves, and only while it has
nothing to show, so a reload cannot undo typing.

**The place** is `food/saved/shared`, linked from Saved foods and from the
Sharing inbox (where "Accept all" leaves you). It reads SQLite, so it works with
no signal, and shows 20 at a time (`SHARED_FOODS_PAGE_SIZE`). "Show more"
re-reads from the top with a larger limit rather than by offset, so a share
arriving between taps cannot drop or repeat a row. "Nothing has been shared"
and "that is all of them" are only said once a whole pull has succeeded
(`PREF_FOODS_PULLED_AT`) and no sync is running; accepting a shared food on
this phone clears that mark until a whole pull that started afterwards. A share
accepted on the web or another phone does not, so "that is all" means as of the
last pull.

A migration fills `shared_by_user_id`/`shared_at` for food accepted before N532,
from the accepted `shares` rows. A share the recipient cleared has no row left
and stays out of this list; the food is still in Saved foods.

**Left open.**
- A food renamed on another device while the pages are being walked can be
  returned by neither page. That pull drops it from the phone and the next
  restores it. It needs over 200 foods and a rename within the pull.
- The web recipes pages still read one unpaged answer (the same 50) and filter
  it, so a recipe past the fiftieth food is missing there. Not changed here.
- Nothing here has been seen on a device.
