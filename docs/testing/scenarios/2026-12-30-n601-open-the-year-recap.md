## Year recap switch — `GET`/`PUT /v1/admin/recap`, the admin Recap page, the phone

Happy path
- The page shows the saved choice for the current year. Default: Opens on 1 January.
- Save "Live now" in December: `GET /v1/recaps/{this year}` answers with the
  year so far, and a phone on the new build shows the card within an hour.
- After New Year the same year is still served, and the next year is not.

Edge cases and errors
- "Off": every year answers 404, including finished ones.
- Back to "Opens on 1 January": the running year answers 404 again.
- This replaces "before 1 January: 404" for a year an admin has opened.
- A page left open over New Year and then saved: 400, nothing changes.
- A failed save changes nothing, keeps the chosen option on screen, and does not
  say "Saved". Saving again sends the chosen option.
- Dismissing the early card does not hide the card announced after New Year.
- Offline, the phone keeps showing the recap it last received.
- A phone on an older build never shows an early recap.

Auth and security
- A signed-in non-admin: 403 on both routes. No token: 401.
- The page shows "not authorized" to a non-admin, and posting its form action
  directly writes nothing.
