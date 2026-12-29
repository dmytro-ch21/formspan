# Ridgeline: implementation plan

N588 (#1317). Dated 2026-12-29. Merges [design.md](design.md), [mockup.html](mockup.html) and three reviews: [psychology](feedback-psychology.md), [neuroscience](feedback-neuroscience.md), [design](feedback-design.md).

The reviews are AI opinion, not user testing. Nothing here has run on a phone or against real athlete data. No tickets have been created. N588 requires the design to be approved before it is split into tickets, so section 2 comes first.

## 0. The plan in short

- **Keep** the concept: your weeks as a mountain, a shape name instead of a rank, evidence behind each claim, badges only when earned.
- **Fix** what is untrue or unreliable before anything ships (section 1.1).
- **First release:** eight cards, built in two slices, so a smaller version (mountain, poster, share) can go out if the rest is late.
- **Server computes, phone draws.** One new read-only module. No migration and no new native dependency.
- **Early January** is possible only for a reduced release, and I cannot promise a date (section 4.9).

## 1. The feedback, merged

### 1.1 What checking the claims turned up

These change the plan. Each was checked in the code, or computed.

| # | Finding | Evidence | Effect |
|---|---|---|---|
| 1 | **"The turn" fires on pure noise.** With no real change, the design's rule (15 per half, 15-point rise) passes for one position 15% of the time, and at least once across six positions about 63%. Psychology's 30 per half: 10% and 47%. Neuroscience's 25 per half with a 25-point rise: 3% and 18% | Exact binomial, independent positions and exchanges. A simulation with exchanges clustered by session (my assumption) is worse for every rule: the last one reaches 38% across six | Stricter gate, descriptive wording, release 2, calibrate first |
| 2 | **The turn's inputs are uneven.** `attempted` and `defended` exist only on technique-tagged rows; the live grid writes only `scored` and `conceded`. One exchange recorded in both places counts twice | `app/bjj/dictate.tsx`, comment in `bjj/positions.go` | Same |
| 3 | **A BJJ start time is when it was logged, minus the chosen duration**, unless the athlete corrects the end time | `app/bjj/log.tsx` | "Your hour" would report logging habits. Cut |
| 4 | **BJJ rounds are mostly defaults.** A new log starts at 5 rounds of 5 minutes (then last time's answers), and 60 minutes | `app/bjj/log.tsx`, `defaultDraft` | Drop the rounds and live-time lines. Hours stay, described as "as logged" |
| 5 | **A "drilled" tag can be written automatically** by a live attempt | `lib/bjjSession.ts`, `bumpTechniqueOutcome` | Say "worked on", not "drilled in 6 sessions" |
| 6 | **The badge and design.md's card 5 could name different techniques.** The existing query takes the earliest landing; the design takes the most drilled | `accomplishment/postgres.go` | One selection rule, used by both |
| 7 | **Every first is "this year".** VOLA's data starts in mid-2026, so, unless older sessions were back-dated, anyone with a tagged landing gets "First landing", at any belt | Repository age; `first_scored` is all-time | Wording and belt gate |
| 8 | **The strength correction prompt does not exist.** `EndTimeCorrection` is only on the BJJ log and BJJ session screens | Grep of `apps/mobile` | No prompt. Cap a session at 6 h in the recap |
| 9 | **Sound would play with the ringer off** | `lib/sounds.ts` sets `playsInSilentMode: true` app-wide | No sound in the first release |
| 10 | **Plate art assumes a barbell in kg.** The app has unit preferences, and the lift can be any weighted exercise | `lib/units.ts`; design's lift rule | Two proportional blocks, no plates |
| 11 | **"Largest percentage rise" favours tiny lifts.** A 5 to 10 kg raise (100%) beats a 110 to 132.5 kg squat (20%) | Arithmetic on the rule | Pick the most-trained lift that rose |
| 12 | **Monochrome mode makes all sports one grey**, so ridge layers would merge | `constants/Colors.ts`, `activeSportColors` | Seams and labels, not colour alone |
| 13 | **No app reads `/v1/flags`** | Grep of `apps/` | The server checks the flag and returns 404 |
| 14 | design.md says food entries are not pulled to the phone. **They are now** | `lib/foodLog.ts` backfill | The server still computes: a routine sync pulls 20 sessions, a fresh install at most 2,000 |
| 15 | The view-shot 6.1.1 README **says nothing about off-screen capture**. Its table lists `react-native-svg` as supported | Installed 6.1.1 README | Spike on a device first |
| 16 | Confirmed: the mockup draws the old round-stroke tick; Road on Bar is 1.36:1 and Mat on Bar 2.72:1; the month labels sit in the covered bottom band; the gi/no-gi tiles are assigned by formula | Mockup code, `assets/brand/README.md`, computed | Fixed in section 3 |

### 1.2 Where the reviewers agree

- The mountain and the shape name are the product. Make them bigger and give them the ending.
- "The turn" is the strongest card and the riskiest. Say "more of them went your way".
- A promotion deserves its own card.
- "The Early Summit" can read as "you peaked and fell".
- Put personal cards late, light facts in the middle, fewer totals.
- The cheapest useful test is showing the mockup to a few athletes, including one who was injured.

### 1.3 Where they conflict

| Question | Positions | Pick, and why |
|---|---|---|
| Name the shape on card 2? | design.md and mockup: yes. Neuroscience: hold it to the poster | **Hold it.** Costs only card order, gives the story an ending, easy to reverse |
| Guess your biggest week | Neuroscience: in release 1. Others: silent | **Release 2.** It competes with the tap zones, needs a VoiceOver alternative, and the evidence is from study material |
| Gate for The turn | 15, 25 or 30 per half | **Stricter than any of them.** At least 25 per half from at least 5 sessions each, below 50% to above 50%, a rise of 25 points or more that is also at least 2.4 standard errors. Noise still passes about 5% of the time across six positions, 18% with clustering. So calibrate, state the two counts and claim nothing about cause |
| Under the bar: what leads? | Tonnage (design.md), the lift (psychology, neuroscience) | **The lift**, with the total in one line below. No body-weight comparison. If no lift rose, the total leads |
| Poster numbers | Design: maybe shape only by default. Psychology: athlete chooses up to three | **Numbers on, one toggle, remembered.** You liked the results as shown. Choosing single numbers comes later |
| Food card | Cut (psychology), keep as comic relief (neuroscience), redraw (design) | **Release 2, ask before showing.** The ticket asks for nutrition facts, so cutting it is your call |
| Flood-colour cards | Design: dark base with a mini ridge. Others: silent | **Dark base for release 1 cards.** Little extra work before they are built. Flagged as a decision because you liked the displays |
| Haptics and motion per item | Neuroscience: a tick per tile, dot and badge | **One haptic per card at most, none scaled by count.** CLAUDE.md forbids motion that rewards frequency |
| First-run facts | Psychology: "Your game". Neuroscience: first session and its note | **Your game** in release 1. The first session note comes later |

### 1.4 Rejected

- Percentiles, rare or legendary tiers, locked slots, daily unlocks, share-to-unlock, nudges. All reviewers reject them too.
- Autoplay, counting numbers, loops, glow.
- "280 blue belt finals" and its replacements (finding 4). "3,100 training partners at 80 kg".
- "Your hour", including its redraw (finding 3). It could return for live-logged strength sessions.
- "Thirteen weeks" badge: it rewards unbroken attendance.
- "Back on the trail" for now: its own text mentions a gap, which the design's criterion 10 forbids.
- Per-card removal in release 1. Nothing leaves the phone without a tap, and food will ask first.
- "Your 2027 ridge has started".

## 2. Decisions for you

| # | Decision | Recommendation |
|---|---|---|
| 1 | Approve Ridgeline and the two-slice first release | **Yes** |
| 2 | Restyle cards 3 to 7 to a dark base with a small ridge, replacing the flood colours | **Yes** |
| 3 | Add "Your game" to the first release | **Yes.** It gives BJJ-only athletes a second personal card |
| 4 | "First logged landing" above white belt | **Hide it.** With no belt recorded, show it: the wording stays true |
| 5 | Food card: release 2 with ask-first, or cut | **Release 2** |
| 6 | Allow one read-only, counts-only query on staging data to set thresholds | **Yes.** It holds real athletes' data, so it needs your permission |
| 7 | First release reaches iPhone TestFlight testers only | **Accept.** Production is not buildable, and no Android distribution to testers is set up (docs/architecture/deployment.md, eas.json) |

Smaller items I assume unless you object: "Your hour" cut; "Thirteen weeks" and "Back on the trail" left out; "The Early Summit" renamed "The Strong Start"; free; direct Instagram posting (needs a Meta App ID) later.

Recommended but not blocking: show the mockup to two or three athletes first and ask which card they would post, which they would not want to see, and whether anything feels untrue.

## 3. The redesign

### 3.1 Rules for every card

- Dark base. Sport colour as a shape or number, never a flood. The cover is the one exception if you want one.
- The same lockup everywhere: current folded-check mark (`assets/brand/logos/source/vola-mark-color.svg`), "VOLA 2026", top at y 96 on the 360x640 artboard.
- A kicker, so a card shared alone explains itself.
- All text between y 96 and 510. Title and one number inside y 95 to 545, so a 4:5 crop still reads.
- A small ridge at the foot of cards 3 to 7, with the relevant weeks or sport lit.
- One thing moves at a time: title, number, explanation.

### 3.2 First-release story

| # | Card | Change from the mockup | Shown when |
|---|---|---|---|
| 1 | **Opening** | "22 weeks. One mountain. Yours." then "It has a name." Off-white or deep-shade silhouette on dark ground, lime only as an accent. No olive ground | 3+ sessions |
| 2 | **Your ridgeline** | **No name.** Kicker "Your biggest week", the date and time, a dot on that peak. Ridge 260 to 300 px high, month labels above y 510, seams between layers, direct labels | 12+ sessions and 6+ active weeks |
| 3 | **On the mat** | Hours and sessions. Tiles, rounds, finals and gi/no-gi removed; the mat layer of the ridge replaces them | 5+ BJJ sessions |
| 4 | **Under the bar** | The lift leads ("Back squat, 110 to 132.5"), in the athlete's units, as two blocks with the added part highlighted. Total in one line | 5+ strength sessions; lift needs 6+ sessions of it and a rise |
| 5 | **Your game** (new) | Technique name large, "landed N times across M sessions, from your notes" | Most-landed technique has 5+ landings in 3+ sessions |
| 6 | **What you earned** | 1 badge as a large hero, 2 stacked, 3 or more in a grid. No curved rim text. Larger discs. "Marked on the map" must fit at larger text | 1+ badge |
| 7 | **Promotion** (new) | The belt with its stripes (`components/Belt.tsx` as reference) and the date. Nothing else | `promoted_on` in the year |
| 8 | **Poster** | "Your mountain" kicker, then the **name, revealed here**. Ridge larger, ground about 56 px. Sport key. Up to three numbers, labels 16 to 17 px SemiBold, one toggle. Badge-outline flags on their weeks. Short year adds "August to December 2026" | Always |

**Trailhead** (under 12 sessions or 6 active weeks): opening, "Your log starts 9 December", badges or promotion if any, poster. Draw a full-width foothill from the real weeks, a dotted path, one start flag and faint uncoloured far hills. The mockup's flat wedge is replaced.

**The ridge itself**

- One or two faint ranges behind it for depth. Flat facets, no glow.
- One point per week, from the first session week to the **last** session week. No empty tail.
- Each mountain is scaled to its own highest week. This is a written rule: nobody's shared ridge is small beside a friend's.
- The phone blends weeks 1-2-1 for drawing. The biggest week must remain the highest drawn point, so its marker never sits below a neighbour.
- Shade only prominent peaks (15% of the maximum or more), with slanted faces.
- Any non-zero Road band gets a minimum height, noted in the info sheet.

**Shape names**, computed on the trimmed, blended series: Trailhead, High Plateau, Twin Peaks, Late Summit, **Strong Start**, Centre Peak. Thresholds as in design.md, checked by calibration.

### 3.3 Badges

Survey-marker shapes stay (circle, hexagon, diamond), built with the ridge's two-tone facets. All show a year. Redraw "First landing" (reads as a bell) and "New peak".

| Badge | Rule and wording change | Release |
|---|---|---|
| First logged landing | "First one in your log". Hidden above white belt | 1 |
| Drilled, then landed | A technique landed in a later session than the first it was worked on. Same pick as card 10: the most earlier sessions | 1 |
| Promoted | Now its own card. No disc in the grid; a flag on the ridge | 1 |
| New peak | Heaviest working set with an unassisted rep, above the best 28+ days earlier. Among qualifying lifts, the one trained in the most sessions | 1 |
| Took the light week | "A light week in the weight room" | 1 |
| The turn | Only when card 9 qualifies | 2 |
| One more rep, First logged 5K/10K/half | Reworded from "first" to "first logged" | 3 |
| Thirteen weeks, Back on the trail | Left out | none |

### 3.4 Later cards

| Card | Change | Release |
|---|---|---|
| 9 The turn | Both halves upright: position once, "Before: 8 of 33", "Since 17 October: 21 of 34", "From your round notes". No "used to beat you". Threshold as in 1.3 | 2 |
| 10 Drilled, then landed | Kicker, dates on the path, "worked on in N earlier sessions", path drawn on the athlete's ridge | 2 |
| 11 Both at once | Two woven ridge lines, not a helix. "Most weeks, you were two athletes" only when true | 2 |
| 12 House special | A single bowl or cairn with the count. Ask before showing, remember "no". No "nothing else comes close". "Share (private)", never "Unlock" | 2 |

### 3.5 Player, share and motion

- Close button (44 pt) and swipe down. Right tap advances, left goes back, buttons are real and labelled.
- The story lays out to the screen; 9:16 is only the export frame. On wide screens (iPad is supported) cap the card width.
- Poster has Photo and Numbers controls beside Share. Still two taps to another app.
- Export always renders the finished state, from a separate off-screen card, even mid-animation.
- Entrances finish within 1.1 s, the poster within 2 s; a tap completes them. Durations above 320 ms get named recap constants in `constants/Motion.ts`.
- Larger text settings apply to the story (not the export); nothing to be read is under 13 pt.
- One haptic on the name reveal; optionally one on the promotion. No sound.
- Reduce Motion: final state at once. While the setting is unknown (`null`), hold.

## 4. The build

### 4.1 Server or device

The server computes every fact and decides what was achieved. The phone draws, formats units and caches. The phone never infers a badge. It ignores unknown fields and badge kinds, so the server can get ahead of the app.

### 4.2 API

`GET /v1/recaps/{year}?tz=Europe/Berlin`, authenticated, the caller's data only.

`404 not_found` when the `year_recap` flag is off or missing, before 1 January of the next year in that zone, or with fewer than 3 sessions. The app shows no entry point on 404. A network failure is "couldn't load", never "nothing".

```json
{
  "year": 2026, "from": "2026-08-03", "to": "2026-12-27", "edition": "full",
  "ridge": {"shape": "late_summit",
    "weeks": [{"start": "2026-08-03", "bjj_min": 95, "strength_min": 120, "running_min": 0}],
    "peak": {"start": "2026-11-16", "minutes": 630}},
  "totals": {"sessions": 104},
  "mat": {"minutes": 5795, "sessions": 61},
  "iron": {"tonnage_kg": 248000, "lift": {"exercise": "Back squat", "from_kg": 110, "to_kg": 132.5, "session_id": "..."}},
  "game": {"technique": "Knee cut pass", "landed": 14, "sessions": 9},
  "promotion": {"belt": "blue", "stripes": 1, "promoted_on": "2026-12-19"},
  "badges": [{"kind": "new_peak", "achieved_on": "2026-11-19", "basis": "measured", "session_id": "..."}]
}
```

An absent card is `null`. Spec in `contracts/public.openapi.yaml`.

### 4.3 Data

No migration and nothing stored server-side. Sources: `sessions`, `session_sets`, `exercises`, `bjj_session_tags`, `techniques`, `bjj_promotions`. `sessions_user_started_idx` already covers the main scan.

Definitions:

- A session is owned by the caller, has `ended_at`, and `started_at` falls in the year in `tz`.
- A session counts for at most 6 hours.
- Weeks run Monday to Sunday, cut at the year boundary.
- Sets and weight use `session.SQLWorkingSet` and `session.SQLTonnage`.
- The sports are `strength`, `bjj` and `running`.

Progress counts sessions without an end time (with zero duration, but their sets count). The recap does not. So totals equal Progress only when every session in the range is ended and none exceeds 6 h. The info sheet and the tests say exactly that.

### 4.4 Phone

- `lib/recapApi.ts` and a `recap_cache` table (athlete, year, payload, fetched time). This bumps `SCHEMA_VERSION` in `lib/db.ts`. Read the `vola-offline-sync` skill first: rows are scoped by user.
- Read state uses the `reading()` union in `lib/progress.ts`, so loading never looks like "no recap".
- After one successful load the story and export work offline. Unsent sessions are mentioned ("2 sessions on this phone are not included yet").
- A deletion removes a badge at the next successful load, not while offline.
- Entry: a card on You, and one card on Today, dismissable for good.

### 4.5 Sharing and capture

- Generalise `lib/shareCard.ts` to take width and height. Keep the iOS points versus Android pixels rule for both, and the delayed temp-file release. The session card must not change.
- Render the export card off-screen, as `ShareCardHost` does, outside any `ScrollView`. Size it so native pixels are close to 1080x1920 to avoid upscaling on Android.
- `expo-sharing` 58.0.25 takes `mimeType`, `UTI`, `dialogTitle` and `anchor`. There is no caption, and one file per share.
- Own photo: move the picker and resize logic out of `SessionShare.tsx` into a shared hook.
- Fonts: Barlow and Barlow Condensed are already bundled.
- No direct Instagram route in this plan, so no `react-native-share`.

**Unverified:** off-screen capture of `react-native-svg` at 9:16 with this SDK; export sharpness; whether iPad needs `anchor`; transparency for a sticker (assume it is lost); memory use on an older phone. The main checkout has older packages installed (view-shot 5.1.0, sharing 57): run a fresh install before believing any local result.

### 4.6 Reuse and refactor

| Existing | Use |
|---|---|
| `internal/modules/profile` shape, `apihttp` | Pattern for the new module |
| `session.SQLWorkingSet`, `SQLTonnage`; `accomplishment.ParseZone` approach | Same rules as Progress |
| `accomplishment` (`first_scored`), `bjj` promotions and current belt | Evidence, without new vocabulary |
| `featureflag.Repository.Enabled` | Server-side gate |
| `lib/shareCard.ts`, `SessionShare.tsx` | Refactor as above |
| `useReducedMotion`, `constants/Motion.ts`, `lib/units.ts`, `useUnits.ts`, `activeSportColors` | Motion, units, colour modes |

### 4.7 Phases

| Phase | Contents | Exit |
|---|---|---|
| **0** | Your decisions; capture spike on a real iPhone (ticket A); calibration query (B) | A 1080x1920 SVG card reaches another app |
| **1a: the mountain** | Endpoint with ridge and shape (C), ridge drawing (D), story shell with opening, ridge, poster, Trailhead, cache, share (E, F) | Shippable alone |
| **1b: the facts** | Cards 3 to 7 and badges (G, H, I), own photo (J) | Same build if ready, otherwise the next |
| **2** | The turn, Drilled then landed, Both, House special, guess card, 9:16 session cards with remembered format | Thresholds checked against real logs |
| **3** | Explore your ridge, "Guess my mountain", sound, share a single badge, techniques added this year, choose a moment, one focus for 2027, belt on poster, 4:5 export, Instagram Stories and sticker, competition and curriculum badges, year-on-year, web | Each its own decision |

Cut order if 1b is late: own photo (J), badge artwork polish, Your game, Under the bar art.

### 4.8 Tickets and acceptance criteria

Letters are placeholders, to become ids after approval.

**A. Spike: 9:16 capture** (mobile; no dependency)
- A test screen exports an off-screen SVG-and-text card at exactly 1080x1920 on a real iPhone. NEEDS HUMAN EVIDENCE.
- Capture size is a pure function tested for both platforms. The square session card's output is unchanged.

**B. Calibration query** (backend script; needs decision 6)
- Read-only, prints counts only, no names or ids.
- Reports per rule how many athletes qualify: each card, shape and badge, and The turn under the gate in 1.3.

**C. Recap module: ridge and shape** (backend)
- 404 for flag off, before 1 January local, and 0 to 2 sessions. The clock is injected.
- Tests: 2, 3, 11 and 12 sessions; 5 and 6 active weeks; 31 December 23:30 and 1 January 00:30 in a non-UTC zone; a DST week; an unended session; a 7 h session counts as 6 h.
- One athlete can never receive another's data (integration test).
- No bodyweight, calorie, heart-rate, note, academy or location field.
- A fixture for each shape name. OpenAPI lints. `test:api:all` passes.

**D. Ridge drawing** (mobile; C's shape only)
- A pure function from weeks to geometry, tested with 3, 6, 12, 22 and 53 weeks, one sport only, a zero week, and a tiny running band.
- The peak week is the highest drawn point. No trailing empty weeks.
- Layers are distinguishable in monochrome mode.

**E. Story shell and entry** (mobile; C, D)
- Opening, ridge, poster and Trailhead. The name appears only on the last card.
- You and Today entries from a successful response only; Today's dismissal persists.
- Offline after one load works. Another account on the same phone never sees the cache.
- Close, swipe down, back and forward work. With Reduce Motion nothing animates.
- VoiceOver reads each card as one full sentence and can move, close and share. NEEDS HUMAN EVIDENCE.

**F. Share** (mobile; A, E)
- Share sheet in one tap from any card; exported PNG is 1080x1920, finished state, text inside y 96 to 510.
- Numbers toggle changes preview and export, and is remembered.
- Posted to Instagram Stories and WhatsApp from an iPhone: nothing covered, image sharp. NEEDS HUMAN EVIDENCE.

**G. Card facts** (backend; C)
- Mat, iron, game and promotion, each tested just below, at and above its gate.
- Lift pick: a 5 to 10 kg accessory does not beat a more-trained squat that rose. Assisted and warm-up sets are excluded.
- Fixtures where all sessions are ended and under 6 h give the same kilograms and time as History.

**H. Badges** (backend; C)
- Four first-release rules (promotion is a card, in G), each below, at and above threshold, each with its date and, where one exists, `session_id`.
- First logged landing is absent above white belt. Deleting the proving session removes the badge.
- Nothing in the response reveals an unearned badge.

**I. Cards and badge art** (mobile; E, G, H)
- Cards 3 to 7 as in 3.2. No card shows zero or an empty state.
- Badge SVG masters in `assets/brand`; layouts for 1 to 4; colours from tokens.
- Weights follow the athlete's unit setting.
- No copy mentions missed days, gaps, rankings or other athletes.

**J. Own photo** (mobile; F)
- Pick or take a photo behind the poster, ridge at full height, scrim behind labels; remove it again.
- Tested with a face in the middle and a bright background. NEEDS HUMAN EVIDENCE.

Release gate for N588: a recap from a real account with under five months of data is shared from a phone and reads correctly. NEEDS HUMAN EVIDENCE.

**Dependencies:** A, B and C can start together. D needs C's response shape only. E needs C and D. F needs A and E. G and H need C. I needs E, G and H. J needs F. C, G and H share one module and should run in sequence.

### 4.9 What can ship by early January

- Phase 0 starts with your decisions, and two of its steps need you (a phone run, permission for the query).
- The app has no `expo-updates`, so every change to it needs a new EAS `beta` build and TestFlight upload. Apple's processing or beta review is outside our control; which applies to your testers is unverified.
- Backend and phone work can partly run in parallel. Device checks cannot be done by an agent.
- **My judgement:** slice 1a in early January if decisions come now and the spike passes. 1b likely follows as a second build. Release 2 is not an early-January item.
- The recap has no end date. A later, correct one is better than a January 1 one with a false claim.

### 4.10 Process rules that apply

One ticket, one branch, one worktree. `pnpm run verify`, `pnpm run test:api:all` for backend work, `/pre-merge` with the reviewers and `ac-verifier`. `/review-animations` on motion diffs is yours to run. `pnpm run ci:checks` before merge; merging needs your go-ahead. A history entry in `docs/decisions/entries/`, scenarios in `functional-scenarios.md`, and the README for the new route. Web comes later: the recap is complete on a phone.

### 4.11 Risks

| Risk | Response |
|---|---|
| Capture fails or is soft | Spike first; fallback is drawing the card with fewer layers |
| Many athletes get only three or four cards | Calibration shows it early; "Your game" helps BJJ-only athletes |
| A false claim loses trust in every card | Gates, "from your notes" wording, evidence links |
| Old sessions entered late, or defaults left in place, distort hours | "As logged" in the info sheet; 6 h cap |
| A low or injured year hurts | No tail, no gap copy, self-scaled, numbers can be off, recap is offered and never pushed |
| Cache goes stale after corrections | Refetch on each open when online |
| TestFlight testers use the staging database with real data | The endpoint is read-only; the flag turns it off without a build |

### 4.12 Not verified

- Anything on a device, including export, share targets, motion, haptics and VoiceOver.
- Real data: how often any card, shape or badge qualifies, above all The turn. Its false-positive figures come from a model, not from logs.
- How many athletes use the `deload` intent or record `promoted_on`.
- Competitor claims and research citations in design.md and the reviews: not re-checked here.
- That testers have TestFlight access today, and what review a new build needs.
