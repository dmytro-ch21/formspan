## 2026-12-29 — N586: Back moves into iPhone Duo's side bar on the screens that draw their own header (#1280)

Reported: on the Duo's front screen the Back button and bottom menu should sit
on the right, as in other apps.

**What iOS already did.** On the current `main`, the native tab bar and every
native-header Back button had already moved into the side bar. Nothing was
needed for either.

**What it did not do.** Five screens hide the native header and draw their own
(`day`, `goals`, `library`, `phase`, `curriculum/[id]`). Their Back stayed at
the top left, beside an empty side bar. iOS only moves system bars.

**The change.** `lib/useRailBack.ts`: when `useVerticalBarEdgeIOS()` is non-null
the screen asks for an untitled, transparent native header and draws no button
of its own; the system's Back lands in the strip. Everywhere else the options
and the drawn button are what they were (one visible difference: the screen
pushed from a roadmap now has "Roadmap" as its back label, not the route name).
With no history to go back to, the screen keeps its own button. Using the system button rather
than positioning our own in the strip means no hardcoded geometry for a column
iOS owns.

**One thing only a screenshot found.** The root Stack paints every header
`vola.bg`, and iOS extends that paint over the top of the screen: the upper half
of our header's bell vanished while staying tappable. An empty bar must set a
transparent `headerStyle`.

**Seen** on the iPhone Duo simulator (folded: `goals`, `library`, `day`, tabs,
Back returns; open sideways: `goals`) and on an iPhone 17 Pro (`goals`,
unchanged). Signed out, with the sign-in redirect skipped in an uncommitted
build, so `phase` and `curriculum/[id]` were **not** seen — they rely on the
same hook and the guard test.

**Not done, and still #1280's:** the per-screen two-column layouts.
