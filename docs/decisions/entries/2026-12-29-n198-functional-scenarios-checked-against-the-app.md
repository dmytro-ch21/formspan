## 2026-12-29 — N198 (#630): `functional-scenarios.md` checked against the shipped navigation, and every stale scenario found marked in place

Written on 2026-09-12 (PR #1149). It did not land then, so every correction was re-checked against `main` on 2026-12-29 before it did.

**What #630 asked for.** A correctness pass over the scenario doc, not a rewrite. A stale scenario is a false regression report waiting to happen: someone translates it into a test, runs it against a correct app and files a bug.

**The two instances #630 named were already fixed by #585, and one had gone stale again.** "Mobile shell" had been corrected from the type-only, dot-above-the-label bar to an uppercase label with an underline. N504 (#876) then replaced the whole bar with `NativeTabs`, which has neither. N504 wrote its own new section and left the older ones describing the old bar. That is the pattern this pass kept finding: **a redesign ticket adds a section and does not revisit the sections it contradicts.**

**And the pass itself went stale the same way while it waited.** Its corrections said the bar read Today · Food · Progress · Plan · You. N580 (#1231) moved Today to the centre two days later and added its own section. A doc correction that is not landed has a short shelf life.

**How stale scenarios were found.**

- Every backticked source path in the doc was resolved against the tree.
- A search for names later tickets retired: `(tabs)/goals`, `OFF_BAR_ROUTES`, `href: null`, "Goals tab", "Train tab", "Library tab", "underline", "uppercase label".
- The navigation sections were read against `app/(tabs)/_layout.tsx`, `lib/tabs.ts`, `app/train.tsx`, `app/goals.tsx`, `components/ScreenHeader.tsx`, `app/library.tsx`, `app/(tabs)/workouts.tsx` and `app.config.js`.

**What was corrected.**

- **The tab bar:** native, not custom, and in N580's order.
- **Goals, Train and Library are not tabs.** Goals sections carry a location note. With nutrition off, Goals is reached from Progress's row or a deep link, not from Food.
- **The header's scroll-edge rule:** `Your day` draws it too, and there is no custom tab bar rule left for it to match.
- **You, Plan and Today:** units are off You, the row is "What you train", Plan's segment is `VOLA Workouts`, and Today's Recent list is now the Logged rows.
- **Outside navigation**, scenarios that would have failed against a correct build:
  - N459's "`UIBackgroundModes` must not contain `location`" (W21 added it), and its "no `NSMotionUsageDescription`" (App Store Connect requires it);
  - `NSHealthUpdateUsageDescription: false` (now a string, for the same reason; no write access is requested);
  - N132's corner environment marker (N529 moved it to Settings' footer);
  - N528's Today heart-rate card and strength/BJJ chips (W21 made live heart rate running-only).

**How edits were made.** In place. Corrected lines say what they used to claim, or sit under a dated N198 note. Nothing was deleted; retired checks are struck through. Headings are unchanged, so references by name still resolve.

**What this leaves.**

- Sections without an N198 note were not individually re-verified. The preamble says so.
- Two places outside this file still cite `NSHealthUpdateUsageDescription: false`: a comment in `apps/mobile/lib/healthkit.ts`, and the HealthKit "Failure looks like" paragraph in `docs/testing/device-checks.md`. The code comments about Goals being a tab that this pass found on 2026-09-12 were since fixed by H33 and H34.
- Nothing mechanical stops this recurring. No check reads whether an older section still describes the same screen.
