# Ridgeline: VOLA's year recap

Ticket N588 (#1317). Research and design only, dated 2026-12-29. No app or backend code has changed.
The visual proposal is [mockup.html](mockup.html): open it in a browser. All its numbers are examples.

## 1. The proposal in short

**Every training week becomes a point on a mountain range.** Height is training time. The rock is layered by sport: mat, bar, road. No two athletes get the same mountain. A short tap-through story then says what changed during the year and shows the evidence, and the final card is the picture people post.

- **Name:** Ridgeline. Mountains are already VOLA's share-card imagery (`apps/mobile/lib/mountains.ts`), so this extends the brand. No trademark search has been done.
- **Free, complete and private.** It covers the whole year, opens on 1 January, and nothing leaves the phone until the athlete shares it.
- **Comparison is only with yourself.** No percentiles, rankings or friends' totals.

**The main constraint: nobody has a full 2026.** This repository's first commit is dated 2026-07-28. Unless they back-dated older sessions, an athlete has at most about five months. The 2026 edition must therefore look finished with 5 to 22 weeks of data, so the ridge starts at the athlete's first session, not in January.

## 2. What competitors do

| Product | What it has | What to learn |
|---|---|---|
| **Strava** | 2026: personas, year-on-year, friend matching, collectible cards with Rare (top 10%) and Legendary (top 2%) tiers, cards over your own photo [1]. Subscribers only, minimum three activities, each scene shared separately [2]. | It was free from 2016 to 2024. After the 2025 paywall, developers built free clones from users' data exports [3]. Critics called the paywall a step too far [4]. |
| **Spotify Wrapped** | The model for the genre. Over 300 million users and 630 million shares in 2025 [5]. | 2024 was called "cheap": favourite stats were removed and an AI podcast took their place [5][6]. People want specific, playful facts. The 2026 edition reportedly counts only to 15 November [7]. |
| **Garmin** | Year summary behind Connect+ [8]. | Complaints about the paywall, and about publishing with a month of training left [8]. |
| **WHOOP** | December to November window, year-on-year, share card at the end [9]. | A reviewer's activity hours tripled partly because of how activities were recorded [9]. Totals need context. |
| **Peloton** | "Victory Lap": first workout, "plot twist", an "Energy Sign" persona, goal card with card and sticker formats [10]. | A story structure is better than a list of totals. It was unclear which dates were covered [10]. |
| **Hevy** | Calendar, longest streak, personal records, share images. Needs ten workouts [11]. | The closest strength competitor. Useful, but mostly totals and a streak. |
| **Duolingo** | Learner styles, share card, share reward [12]. | In 2020 the top 10% of learners made over half of all shares. A personality card that did not depend on performance "significantly boosted" sharing [12]. |
| **Apple Fitness** | Awards, including a January one for closing all rings seven days in a row [13]. No native yearly recap [14]. | The gap has produced many third-party recap apps. |
| **Strong, MyFitnessPal** | No current in-app recap found. MyFitnessPal had a 2023 blog post. | Not proof that none exists. |
| **BJJ apps** | RollJournal: badges shared to Instagram and Facebook [15]. TapTrack: day streaks, XP, leaderboards [16]. | No yearly recap found in any BJJ app listing we searched. |

**The clearest warning is a week old.** On 22 December 2026 a Cycling Weekly writer described feeling he did not cycle enough after his Strava recap, in a year affected by illness and travel [17]. An earlier essay called such recaps "an invitation to perform" [18]. We found no published criticism of recaps that were empty because of too little data; our handling of that case is our own judgement.

### What is new here

1. **The picture is made of the athlete's own data.** Competitors put numbers on a designed background.
2. **A name for the shape, not the person's rank.** "The Late Summit" and "The High Plateau" are different, not better or worse. This applies Duolingo's lesson without a percentile.
3. **"The turn".** It finds a position where the athlete used to lose most exchanges and now wins most. Only a grappling log can produce it.
4. **Mat and bar in one story.** Weeks with both are drawn as two crossing strands.
5. **Evidence behind each claim.** Record, technique and badge cards open the session that proves them.
6. **A badge for resting.** A planned light week earns one.
7. **The whole year.** Late December counts.

## 3. The story

Up to eleven cards. Each has its own rule and disappears when the rule is not met. There is never an empty card, a zero, or a "log more to unlock" message.

Common definitions:

- *Session*: a `sessions` row owned by the athlete, with `ended_at` set, whose `started_at` falls in the year in the requested timezone.
- *Week*: Monday to Sunday, as in `startOfWeek`. The first and last weeks are cut at the year boundary.
- *Working set*: the existing `SQLWorkingSet` rule (completed, not a warm-up). Weight totals use `SQLTonnage`.
- *Exchange*: one count in `bjj_session_tags` with event `scored`, `attempted`, `conceded` or `defended`. Drilling is not an exchange.

| # | Card | Exact rule | Source | Too little data |
|---|---|---|---|---|
| 1 | **Opening** | Ridge as a silhouette | as card 2 | Always shown once there are 3 sessions |
| 2 | **Your ridgeline** | Minutes per week and sport, from first session to year end. Each point is blended with its neighbours (1-2-1). Text gives the unblended biggest week | `sessions.started_at`, `ended_at`, `sport` | Below 12 sessions or 6 active weeks: the Trailhead edition |
| 3 | **On the mat** | Total BJJ hours, sessions, and `sum(rounds)`. Live time is `sum(rounds * round_minutes)`, shown as six-minute blue belt matches | `sessions`, `bjj_session_details` | Needs 5 BJJ sessions. The rounds line needs rounds on at least half of them |
| 4 | **The turn** | Split the athlete's own period at its middle date. Per position, share won = (`scored` + `defended`) / exchanges. Show the largest rise where the first half is below 50%, the second above 50%, and the rise is at least 15 points | `bjj_session_tags.position`, `event`, `count` | Needs 15 exchanges in that position in each half |
| 5 | **Drilled, then landed** | A technique with a `scored` tag in a session later than its first `drilled` tag. Choose the one with the most drilling sessions before landing | `bjj_session_tags.technique_id` | Skipped if none. Tags without a technique cannot count |
| 6 | **Under the bar** | Total kilograms lifted. Lift: largest percentage rise from best working set in the first 28 days of that exercise to the best in the year | `session_sets`, `exercises` | Total needs 5 strength sessions. The lift needs 6 sessions, and is left out if there was no rise |
| 7 | **Both at once** | Count of weeks with at least one BJJ and one strength session. "Most weeks" appears only if true | `sessions.sport` | Needs 4 such weeks |
| 8 | **Your hour** | The most common local start hour | `sessions.started_at` | Needs 12 sessions and 25% of them in that hour |
| 9 | **House special** | Most-logged food by normalised name, counted once per meal entry | `nutrition_entries.name` | Needs 15 entries on 10 different days, with a clear winner. Module must be on |
| 10 | **What you earned** | Section 4 | Section 4 | Skipped with no badges |
| 11 | **The poster** | Ridge, shape name, up to three totals, flags on badge weeks | as above | Always shown |

Notes on honesty:

- Tags are the athlete's own notes, not a referee's. Cards 4 and 5 say "you won" and "you landed" from *reported* data, as `session/basis.go` defines it. The info sheet says so.
- `round_minutes` starts at 5 in the logging form, so live time is partly a default. The comparison is for fun and the info sheet says it is approximate. The six-minute blue belt match length should be checked against the current IBJJF rulebook.
- The start hour uses one timezone for the year. Travel will shift some sessions.
- A session left running overnight would create a false peak. The recap must use the same durations as Progress, so it does not hide it. If a session is over six hours, offer the existing end-time correction before the story starts.

### Naming the shape

Using the blended weekly series, take the first match:

| Name | Rule |
|---|---|
| **The Trailhead** | Fewer than 12 sessions or 6 active weeks |
| **The High Plateau** | Standard deviation divided by mean is 0.25 or less |
| **The Twin Peaks** | Two peaks at 80% or more of the highest, at least 6 weeks apart, with a low point of 60% or less between them |
| **The Late Summit** / **The Early Summit** | Highest week in the last / first third |
| **The Centre Peak** | Everything else |

These thresholds are a starting point. The mockup's two example shapes were run through the rule and got the names shown. Test it on real, anonymised series before release.

### Small and short years

- **0 to 2 sessions:** no recap and no entry point. Nothing says "you didn't train enough".
- **3 to 11 sessions, or under 6 active weeks:** the Trailhead edition. Three cards: opening, "you started on…", poster. A badge card is added if one was earned.
- **A new athlete with three months:** the full story, with whichever cards qualify.
- **Weeks off** are passes between peaks. No card counts missed days, weeks or gaps.

## 4. Badges

A badge marks something that happened once and that a row proves. This follows the rule in `backend/internal/modules/accomplishment/accomplishment.go`: no badges for volume, and nothing stored, so correcting a session also corrects the badge. The athlete sees only what they earned. There are no greyed slots, totals such as "6 of 10", or hints about others.

| Badge | Exact rule | Source | First release |
|---|---|---|---|
| **First landing** | The athlete's first `scored` tag ever is in this year | `/v1/bjj/accomplishments`, `first_scored` | Yes |
| **Drilled, then landed** | First time a drilled technique is landed in a later session, in this year | same, `first_drilled_scored` | Yes |
| **Promoted** | Promotion with `promoted_on` in this year. Highest one shown | `bjj_promotions` | Yes |
| **New peak** | Heaviest working set with at least one unassisted rep, above the best from 28 or more days earlier. Largest percentage gain shown | `session_sets.weight_kg`, `reps`, `assisted_reps` | Yes |
| **Took the light week** | A week with at least one strength session where every strength session has intent `deload` | `sessions.intent` | Yes |
| **The turn** | Card 4 qualifies | `bjj_session_tags` | With card 4 |
| **One more rep** | As New peak, for exercises recorded by reps | `session_sets.reps` | Later |
| **First 5K / 10K / half** | First run that contains the distance. Longest shown | `distance_records.go` standard distances | Later |
| **Thirteen weeks** (26, 52) | Consecutive weeks with a session, inside the year. Highest rung only, never a running count | existing ladder in `lib/milestones.ts` | Your decision |
| **Back on the trail** | 21 or more days without a session, then 4 sessions in the next 28 days. Private; not on shared pictures by default | `sessions.started_at` | Your decision |

A new athlete can earn First landing, Drilled then landed, or Promoted in the first week. New peak needs four weeks of history. If nothing qualifies, the badge card is skipped.

**Not possible yet:**

- *Competition badges.* The `contests` table and API exist, but a search found no contest screen in the mobile or web app, so athletes cannot enter results.
- *Curriculum completed.* Mastery is derived and has no date, so "completed this year" cannot be proved.

**Deliberately left out:** bodyweight, body measurements, calories, targets, sleep, heart rate and heart-rate zones. They are sensitive, easy to read as judgement, and incomplete for many athletes.

**Artwork:** survey markers, like the discs fixed to real summits. Circle for the mat, hexagon for the bar, diamond for the trail. Shape carries the meaning as well as colour.

## 5. Sharing

**Two taps from any card to the app you want:** Share, then the app. The first tap opens the phone's share sheet. The card on screen is the picture, so the separate preview used for session cards is not needed. The food card adds one confirmation, so its share sheet takes two taps.

- **Format:** 1080 × 1920 PNG. Text stays out of the top 250 px and bottom 340 px, which Instagram may cover. These are common designer guidelines, not an official Instagram specification [19]. Meta's advertising guidance is reported to reserve far more at the bottom, about 35%, but that is for ads with a button. The mockup can display the areas; a real post must confirm them.
- **Own photo behind the ridge:** `SessionShare.tsx` already picks and composites a photo for session cards.
- **Shape only:** the poster with numbers turned off.
- **The ridge is vector art,** so it avoids the limit in the mountain images' README: those files are too small for a full 9:16 card.

### What the libraries can do

| Need | Status |
|---|---|
| Capture a card to PNG | In the app: `react-native-view-shot` 6.1.1. Its README says off-screen views and `react-native-svg` work on iOS and Android [20]. `lib/shareCard.ts` captures squares only and needs a height option |
| Open the share sheet | In the app: `expo-sharing`. `shareAsync` takes one file and has no caption option [21]. One card per share |
| Straight into Instagram Stories | Needs a Meta App ID, plus `instagram-stories` in `LSApplicationQueriesSchemes` on iOS and the `com.instagram.share.ADD_TO_STORY` intent on Android [22]. Expo has no built-in call for it. `react-native-share` supports it [23] but is a new native dependency |
| Movable sticker on a Story | Only through that same Instagram route |

**Easier posting everywhere.** The session card is square and takes Share, preview, Share. Give it the same 9:16 layout, and remember the last format used. Keep its preview, because that card can show a calorie estimate from body data.

## 6. Privacy

- The recap endpoint returns only the caller's own data. It is not added to the friends feed and there is no public link.
- Sharing is always an explicit tap. The existing friend-sharing settings neither enable nor change it.
- The food card says it is private and asks before sharing. The poster never contains food.
- Posters contain no academy, partner, instructor, location, route or notes. The username is off by default.
- No AI-written text. Every sentence is a fixed template filled with checked values.
- Analytics, if wanted, need a separate decision. Never send card contents.

## 7. Architecture

**The server computes; the phone draws and caches.** The phone cannot compute it reliably: a routine sync pulls 20 sessions, a fresh install pulls at most 2,000, and food entries are pushed but not pulled. The rules for sets and weight also already live on the server.

- New module `internal/modules/recap`, following the standard pattern. It reuses existing SQL rules and the accomplishment repository. It stores nothing and needs no migration.
- `GET /v1/recaps/{year}?tz=Europe/Berlin`. Returns `404` before 1 January in that timezone, and for a year with fewer than 3 sessions. The spec goes in `contracts/public.openapi.yaml`.
- An absent card is `null`. The phone never decides whether something was achieved.
- The phone stores the response in a new `recap_cache` SQLite table keyed by athlete and year. After one successful load, the story and sharing work offline. Before that, it says a connection is needed once.
- Late uploads count, because the recap is recalculated on each load. If this phone has unsent sessions, it says "2 sessions on this phone are not included yet".
- Release behind the existing server feature flags, key `year_recap`. An unknown flag reads as off.

```json
{
  "year": 2026, "from": "2026-08-03", "to": "2026-12-31", "edition": "full",
  "ridge": {
    "shape": "late_summit",
    "weeks": [{"start": "2026-08-03", "bjj_min": 95, "strength_min": 120, "running_min": 0}],
    "peak": {"start": "2026-11-16", "minutes": 630}
  },
  "mat": {"minutes": 5795, "sessions": 61, "rounds": 336, "live_minutes": 1680},
  "turn": null,
  "drilled_landed": {"technique": "Knee cut pass", "drilled_sessions": 6,
    "first_drilled_on": "2026-09-08", "landed_on": "2026-10-14", "session_id": "…"},
  "iron": {"tonnage_kg": 248000, "lift": {"exercise": "Back squat", "from_kg": 110, "to_kg": 132.5, "session_id": "…"}},
  "both": {"weeks": 20}, "hour": {"hour": 18, "sessions": 38, "of": 104},
  "food": {"name": "Skyr", "entries": 71},
  "badges": [{"kind": "new_peak", "achieved_on": "2026-11-19", "basis": "measured", "session_id": "…"}]
}
```

**Motion.** The ridge draws once in about 0.9 s and text rises in 320 ms with the `out` curve. The ridge exceeds the 320 ms token maximum, which is acceptable for something seen once a year but needs a named token. No counting numbers, loops, glow, or larger effects for more badges. Tapping always skips ahead. Reduce Motion shows the final state. Cards do not advance by themselves, which also suits VoiceOver.

**Accessibility.** Each card is one labelled group with its full sentence. Previous, next and share are real buttons. Colour names are also written as words.

**Entry point.** A card on the You tab from 1 January, and one card on Today that can be dismissed for good. The recap stays available on You. No push message: the app deliberately has no push entitlement.

## 8. Releases

**First release, January 2027.** Cards 1, 2, 3, 6, 10 and 11, the Trailhead edition, the five badges marked Yes, 9:16 sharing, own photo, shape only, offline reopening. No new native dependency. It still needs a new app build, because `expo-updates` is not installed, and the store or TestFlight timing is not in our control.

**Second release.** Cards 4, 5, 7, 8 and 9, their badges, and 9:16 session cards. Card 4 needs a check against real logs first: many athletes may not have enough tagged exchanges.

**Later.** Direct Instagram Stories with a sticker, competition and curriculum badges, year-on-year (from the 2027 edition), a web version, and possibly a monthly ridge.

If the first release slips past January, ship it anyway. The recap has no end date, and someone who opens it in February should still get it.

## 9. Proposed acceptance criteria

1. With the 2026 recap flag on, an athlete with 12 or more sessions over 6 or more active weeks can open the story from You, on a phone, from 1 January local time.
2. An athlete with 3 to 11 sessions gets the Trailhead edition. One with 0 to 2 sees no entry point.
3. A test for each card and badge covers just below, at, and above its threshold. No card shows a zero or an empty state.
4. Only earned badges appear, and nothing reveals that others exist. Deleting the proving session removes the badge on the next load.
5. Hours and kilograms match Progress for the same dates and timezone.
6. One athlete cannot read another's recap (integration test). The response contains no weight, calorie, heart-rate, note, academy or location field.
7. From any card, the share sheet opens in one tap (two for food) and exports exactly 1080 × 1920 on iOS and Android.
8. After one load, the story opens and exports in airplane mode. Unsent local sessions are mentioned.
9. With Reduce Motion on, nothing animates. VoiceOver reads every card in full and can move and share.
10. No copy mentions missed days, gaps, rankings or other athletes.
11. NEEDS HUMAN EVIDENCE: posted to Instagram Stories and WhatsApp from one iPhone and one Android phone; text is not covered and the image is sharp.
12. NEEDS HUMAN EVIDENCE: seen with a real account that has under five months of data; the ridge looks finished.

## 10. Implementation tickets (proposed, not created)

| | Ticket | Depends on |
|---|---|---|
| A | Backend: `recap` module, endpoint, OpenAPI entry, shape rule, cards 1 to 3, 6 and 11 | none |
| B | Backend: five first-release badges with evidence | A |
| C | Mobile: 9:16 capture in `shareCard.ts` for iOS and Android | none |
| D | Mobile: ridge drawing from weekly data, as a pure tested function plus SVG | none |
| E | Mobile: story screen, cache, Trailhead edition, entry points, motion | A, D |
| F | Mobile: badge artwork as SVG in `assets/brand`, badge card | B, E |
| G | Mobile: share flow, own photo, shape only | C, E |
| H | Backend and mobile: The turn, Drilled then landed, Both, Your hour, House special | E |
| I | Mobile: 9:16 session cards, remembered format | C |
| J | Direct Instagram Stories and sticker | your Meta decision |

A to G are the first release. A, C and D can start together.

## 11. Decisions for the owner

1. **Concept and name.** Is Ridgeline the direction?
2. **First release.** Is the six-card version enough for January, with the more BJJ-specific cards after it? *Recommended.* The alternative is to wait for the turn and ship everything together.
3. **Food card.** Include it as private-by-default, or leave food out? *Recommended: include it in the second release.*
4. **"Thirteen weeks" badge.** VOLA already celebrates this in `milestones.ts`, but it still rewards unbroken attendance. *Recommended: leave it out.*
5. **"Back on the trail" badge.** Kind to someone returning from injury, or an unwelcome reminder? *Recommended: ask two or three athletes first.*
6. **Meta App ID.** Direct Instagram posting needs a Meta developer account. *Recommended: later; the share sheet already reaches Instagram.*
7. **Price.** *Recommended: always free.*

## 12. Not verified

- Nothing was run on a phone. Export quality, share targets and performance are untested. The mockup is HTML, not React Native.
- No real athlete data was examined. All thresholds are proposals, and how often The turn qualifies is unknown.
- Whether a transparent PNG stays transparent through the share sheet. Assume it does not.
- Whether `react-native-share` works with this app's Expo SDK 58 and React Native 0.88.
- The view-shot README read was the master branch, not specifically 6.1.1.
- The local checkout has older installed packages (view-shot 5.1.0, expo-sharing 57) than `package.json` declares. Check behaviour on a fresh install.
- Hevy [11] and Spotify's date window [7] are from search excerpts; those pages blocked direct reading.
- BJJ apps were checked through store listings and searches, not by using them.

## Sources

Read on 2026-12-29 unless marked.

1. [9to5Mac, Strava's 2026 recap](https://9to5mac.com/2026/12/11/strava-revamps-its-annual-fitness-recap-with-new-insights-collectible-cards-more/)
2. [Strava Support, Your Year in Sport](https://support.strava.com/hc/en-us/articles/22067973274509-Your-Year-in-Sport)
3. [Infobae, free clones of Strava's recap](https://infobae.com/tecno/2026/12/22/usuarios-clonaron-con-ia-el-resumen-anual-de-strava-que-la-app-ahora-cobra-a-suscriptores)
4. [T3, Dear Strava, we have a paywall problem](https://www.t3.com/tech/dear-strava-we-have-a-paywall-problem-thats-gone-a-step-too-far) (search excerpt)
5. [Fortune, Spotify Wrapped 2026](https://fortune.com/2026/12/02/spotify-wrapped-became-a-marketing-phenomenon-every-company-wanted-to-copy-now-it-must-get-the-ai-balance-right/)
6. [TechCrunch, disappointment with Wrapped 2024](https://techcrunch.com/2024/12/04/spotify-users-are-disappointed-by-an-underwhelming-wrapped-this-year/)
7. [Online Tech Tips, Wrapped 2026 features](https://www.online-tech-tips.com/spotify-wrapped-2026-nine-new-features/) (search excerpt; page blocked)
8. [Gadgets & Wearables, Garmin 2026](https://gadgetsandwearables.com/2026/12/02/garmin-year-summary/)
9. [Gadgets & Wearables, WHOOP 2026](https://gadgetsandwearables.com/2026/12/08/whoop-2026-year-in-review/)
10. [Pelo Buddy, Victory Lap 2026](https://www.pelobuddy.com/2026-victory-lap-year-review/)
11. [Hevy Help, Yearly Review](https://help.hevyapp.com/hc/en-us/articles/35700454899991-Discover-Your-Hevy-Training-Stats-with-the-Yearly-Review) (search excerpt; page blocked)
12. [Duolingo, Year in Review behind the scenes](https://blog.duolingo.com/year-in-review-behind-the-scenes); share reward from [Android Authority](https://www.androidauthority.com/duolingo-year-in-review-2025-3621782) (search excerpt)
13. [Apple Newsroom, January 2026](https://www.apple.com/newsroom/2026/01/stay-active-in-the-new-year-with-apple-watch/) (search excerpt)
14. [BGR, Apple Watch recap 2025](https://bgr.com/2052282/apple-watch-fitness-recap-2025-on-iphone)
15. [RollJournal, App Store](https://apps.apple.com/us/app/rolljournal/id6751984288)
16. [TapTrack BJJ, App Store](https://apps.apple.com/app/id6757373488)
17. [Cycling Weekly, 22 December 2026](https://www.cyclingweekly.com/news/my-strava-year-in-sport-made-me-feel-like-i-dont-cycle-enough-but-that-disappointment-will-spur-me-on-to-do-more-next-year)
18. [Nobody Cares About Your Strava Year](https://dasz.substack.com/p/nobody-cares-about-your-strava-year)
19. [Growthscribe, Instagram Story safe zones](https://growthscribe.com/instagram-story-size/) and, for the advertising figure, [Superprofile](https://superprofile.bio/guides/instagram-story-size)
20. [react-native-view-shot README](https://github.com/gre/react-native-view-shot)
21. [Expo Sharing, SDK 58](https://docs.expo.dev/versions/latest/sdk/sharing/)
22. [Meta, Sharing to Stories](https://developers.facebook.com/docs/instagram-platform/sharing-to-stories/)
23. [react-native-share, shareSingle](https://react-native-share.github.io/react-native-share/docs/share-single)
