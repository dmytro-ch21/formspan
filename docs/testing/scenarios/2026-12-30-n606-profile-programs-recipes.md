## Programs and recipes on a profile page (N606)

**Happy path**
- A friend's page lists programs and recipes; opening one shows exercises with targets, or ingredients and macros.
- **Save a copy** puts it in the viewer's workouts or foods.

**Edge cases**
- A workout or recipe somebody sent the owner, or the owner's duplicate of it, is not listed.
- The owner switches the section off while a friend has one open: reopening says it is no longer shared.
- An owner who saved their switches before this has both off.

**Auth/security**
- A stranger, or a friend with the switch off, gets 404 opening or copying by id.
- Neither the response nor the copy carries notes.
