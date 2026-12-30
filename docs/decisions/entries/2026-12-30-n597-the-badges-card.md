## 2026-12-30 — N597: the recap's badges card and badge art (#1328)

The server already awarded badges (N596) and the phone ignored them. There is
now a "What you earned" card: one badge large, two stacked, three or four in a
grid, on screen and in the shared image. A badge this build has no art for is
left out, and with none earned there is no card and no hint that any exist.

Art masters are `assets/brand/badges/*.svg`: a circle for jiu-jitsu, a hexagon
for lifting, a diamond for the light week. Each path names its role and the app
colours it from the tokens. `generate_icons.mjs` turns them into
`components/ui/badges.generated.ts`. That generator's `--check` was in `verify`
but in no CI job, so a stale icon file could merge; the Admin job runs it now.

Two or more badges are headlined "Marked on the map", as the design has it; a
lone badge is headlined by its own name. With large text the grid becomes one
column, so names are not split mid-word.

Gaps: the card does not open the session that proves a badge, and the poster has
no flags on badge weeks.
