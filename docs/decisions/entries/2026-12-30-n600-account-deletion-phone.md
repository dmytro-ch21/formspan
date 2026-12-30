## 2026-12-30 — N600: deleting an account, on the phone (#1348)

Settings → Delete account says what is erased and what friends keep, asks once
more, and schedules it. From then the app shows one screen over everything:
restore, or sign out. After the date there is only sign out.

**Offline.** The last answer is stored on the phone, so a pending account stays
locked with no signal. A status that cannot be fetched never locks anybody out.
Asking and restoring both need a connection and say so when they fail.

**Not done: the copy on the phone.** Deleting the account leaves the local
database as it is, scoped to an id that can no longer sign in. Wiping it when
the request is made would lose unsynced work if the athlete restores; wiping it
later means acting on a date the phone cannot confirm, and another device may
have restored the account. The screen says to delete the app to remove it.

**The lock replaces the app.** The first version drew it over the top, which a
sheet, a modal, a deep link or Android's Back would all get past.

**The server's last sweep now waits 24 hours** after the sign-in is removed,
not 10 minutes: the token the app holds has a lifetime set in Clerk's
dashboard, and one still valid after the request closed could write rows nothing
would erase.
