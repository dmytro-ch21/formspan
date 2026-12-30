## Account deletion (N600) — phone

Happy path
- Settings → Delete account lists what is erased; confirming shows the pending
  screen with the date 30 days out.
- Restore returns to the app with everything as it was.
- Signing in again, or on another device, during the 30 days shows the same screen.

Edges and errors
- Cancel on the confirmation sends nothing.
- With no signal: asking says nothing was scheduled; a pending account stays
  locked and Restore says it needs a connection; a normal account is unaffected.
- Restoring on one device unlocks another the next time it comes to the front.
- After the date there is no Restore button.

Auth
- One athlete's pending screen never shows for another on the same phone.
