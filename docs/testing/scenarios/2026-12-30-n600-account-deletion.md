## Account deletion (N600) — server

Happy path
- `POST /v1/account/deletion` returns `pending` true and a `due_at` 30 days out;
  `GET` agrees; asking again keeps the same date.
- `DELETE` cancels; `GET` returns `pending` false and every record is still there.
- After the date, the athlete's data and photos are gone and they cannot sign in.

Edges and errors
- While pending, another athlete cannot find them by username, see them in
  friends or the feed, or open their public workouts and curricula. Cancelling
  restores all of it.
- A friend keeps foods and workouts received from them, with no name attached.
- Cancelling after the erasure returns 409.

Auth and security
- All three require a signed-in caller and act only on that caller; a user id in
  the query string or body is ignored.
