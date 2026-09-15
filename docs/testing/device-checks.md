# Device checks — what has never run on real hardware

A walkable script for the things this repo cannot test. Each item says **what to
do on the phone**, **what should happen**, and **what failure looks like**. You
should not need to read any code to run one.

This is the companion to [functional-scenarios.md](functional-scenarios.md), and
the split is deliberate. That file lists what a test *could* assert. This one
lists what **no test can reach**: a camera, a microphone, a keyboard, a real
photograph, a permission prompt, a notch, a speaker, a gym with no signal. Those
are not gaps in the suite — they are outside it.

**Related:** issue [#380](https://github.com/dmytro-ch21/formspan/issues/380)
(L1) is the standing list of surfaces built and never seen. This document is the
method for shrinking it.

---

## How to use this

- **Do the top five first.** They are ranked by expected harm × likelihood, and
  five is what fits in one sitting. The rest is a reference list, not a queue.
- **Build from the primary checkout, not a worktree.** A worktree build silently
  ships an app with no Clerk key and no API URL — see CLAUDE.md. Release build
  for anything you carry around; a Debug device build dies the moment your Mac
  stops serving it.
- **Confirm which build you are looking at** before trusting a screenshot. A dev
  client's launcher can be pointed at another Metro.
- **A Simulator cannot do most of this.** It has no camera, no dictation key, no
  ringer switch and no haptics. Every item below is tagged with where it can run.
- **File what you find as its own issue; don't fix it inline.** A device session
  that turns into a debugging session stops being a device session.

---

## How this list was built, and what each method found

Three methods, deliberately, because one grep has burned this repo repeatedly —
including on this ticket.

1. **Filesystem walk of the route trees** — 48 mobile route files under `app/`
   (45 addressable, plus three layout/scaffolding files), and 40 routed pages
   across `apps/web/src/app/**` (29) and `apps/admin/src/app/**` (11). This is
   the only method that can see a screen nothing references.

2. **Static import analysis of every test file** — which module does each test
   actually import, minus what it `jest.mock`s. **This method was wrong on its
   first run**: it resolved only relative specifiers, and this codebase imports
   screens as `@/components/...`. Four tests came back as covering nothing when
   they cover four real components. Corrected and re-run.

3. **A measured jest coverage run** over `app/**` and `components/**`, as the
   independent check on method 2. The two agree exactly: **44 of 93 screen and
   component files execute zero statements under the whole suite**, and all 31
   routes method 2 flagged appear in that list.

Method 3 also produced a false alarm worth recording: under `--coverage` two
suites failed, which looks like a red baseline. It is the instrumentation
pushing them past jest's `testTimeout`. **The plain suite is green in the same
session — 118 suites, 1757 tests, 16.3s** — so the failures measured my
apparatus, not the code. Do not go chasing them.

### The numbers this rests on

| | |
|---|---|
| Mobile statement coverage, `app/` + `components/` | **33.1%** |
| Mobile screens/components executing **zero** statements | **44 of 93** |
| Mobile routes with no test that renders them | **31 of 48** |
| Web + admin pages with a test that renders them | **0 of 40** |
| Web + admin tests that run in a browser-like DOM | **0** (both suites are `environment: "node"`; no jsdom) |
| Playwright specs committed to this repo | **0** (`tests/functional/` is not tracked here) |

The mobile suite's shape is a defensible choice — it covers concurrency and
state reconciliation, because that is what breaks. The consequence is simply
that **rendering is genuinely unverified**, and this document is the answer to
that rather than a complaint about it.

---

# The top five

Do these. If you do nothing else, do these.

---

## D1 — Photograph a gym machine to identify it

**Where:** iPhone only. The Simulator has no camera; this path cannot be reached
there at all.

**Do:** Start a strength session. Tap to add an exercise, then
**"Don't know its name? Photograph the machine"**. Allow the camera when asked.
Photograph an actual machine in an actual gym — from where you would really
stand, with the gym's own lighting, on the gym's own wifi. Then do it a second
time on cellular with one or two bars.

**Should:** The camera opens, the shot is accepted, and within a few seconds you
get a named candidate you can pick and add to the session. If it cannot tell,
it should say so and offer **"Take another"**.

**Failure looks like:** A spinner that ends in *"Try again when you have
signal"* while you are plainly on wifi with four bars. That is this screen's
signature bug — it shipped uploading a full 48-megapixel frame, blew the
server's 8 MB body cap and iOS's 60-second request budget, and reported the
timeout as *your* connection being bad. Also watch for the app dying outright
while the shot is being prepared, and for a candidate that is confidently the
wrong machine.

**Why it is first:** This is the only item on the list that has **already failed
on a real device** (N73). The fix landed and **has never been run on hardware
since**. It sits in the middle of a workout, so an athlete meets it while
holding a barbell, and its failure message actively sends them to debug the
wrong thing.

---

## D2 — Sign in with "Continue with Google"

**Where:** A real build on a phone or Simulator. **Not Expo Go** — the login
comes back through the app's own `vola://` link, which Expo Go cannot deliver.

**Do:** Sign out completely. On the sign-in screen tap **Continue with Google**
and complete it with a Google account that has **never** used VOLA. Then repeat
with an account that already has a VOLA profile. Then a third run where you
**dismiss the browser sheet halfway** instead of finishing.

**Should:** A browser sheet opens, you pick the account, the sheet closes by
itself, and you land inside the app already signed in. Backing out should return
you to the sign-in screen silently — no error, nothing to dismiss.

**Failure looks like:** The browser finishes and **nothing happens** — you are
left staring at Google or at a blank sheet, with no way back into the app. Or
the sheet closes and you are still signed out. Or an error naming a redirect URI
or a scheme.

**Why it is second:** The blast radius is total. Athletes have been creating
accounts through Google on the web since web shipped, and **those accounts have
no password at all** — so for them this button is not a convenience, it is the
only door. It has zero test coverage of any kind and, by the code's own
admission, has never been exercised against a real build. There is also a
second-factor branch after Google that nobody has ever seen fire.

---

## D3 — Share a finished session card

**Where:** iPhone. A Simulator will render the card but its share sheet has
almost nowhere to send it.

**Do:** Finish a session — strength or BJJ, do both if you can. On the finish
card tap **Share**. Read the preview carefully. Then post it to Messages, and
again to Instagram or WhatsApp. **Open the image you actually sent** and look at
it full size.

**Should:** A preview appears *before* anything is shared, and you can back out
of it. What you send is a crisp square card, roughly 1080 × 1080, with the
session photo, the numbers and the wordmark all present and legible.

**Failure looks like:** A **blank, black or half-drawn image** — the card is
drawn off-screen and captured, and off-screen capture is exactly the thing that
breaks quietly. A card with the photo missing because it had not finished
loading when the snapshot was taken. An image that is enormous (multiple MB) or
tiny and blurry — the export size is computed differently on iOS and Android and
that arithmetic **has never produced a real pixel**: the test mocks the capture
library outright and asserts the numbers handed to a stub.

**Why it is third:** This card carries a **calorie figure derived from body
data** and a VOLA score, published to whichever app the athlete picks. Getting
it wrong is not a cosmetic bug, and it is the headline item on #380.

---

## D4 — Photograph a real plate of food

**Where:** iPhone for the camera path; a Simulator can do the photo-library half.

**Do:** From **Food → add**, take the describe path and photograph a real meal —
a plate with several things on it, one of them partly hidden. Read every number
that comes back before saving. Then repeat with a photo picked from your library
instead of the camera, and once more with a deliberately terrible photo (dark,
blurry, at an angle).

**Should:** The photo uploads without a long stall, and you get an **editable
draft** — nothing is logged until you confirm. Items it is unsure about should
be visibly hedged; anything it could not work out should be blank rather than
filled with a guess.

**Failure looks like:** A stall or a timeout on a large photo (same shape as
D1 — this screen and that one prepare images separately). But the dangerous one
is quieter: **a count that is simply wrong and stated flatly.** Two fried eggs
where there was one. The model flags what it invents and does not flag what it
miscounts, so the wrong number arrives looking exactly like a right one. Check
the quantities specifically, not just the names.

**Why it is fourth:** It writes numbers into a food diary that drive targets and
trends downstream, and a wrong number there is invisible forever after. A real
plate has, as far as anyone can tell, never been through it.

**Also: photograph a product LABEL, which is the reported failure (N92, #433).**
Scan a barcode the catalog does not have, take the "Describe it instead" path
it offers, and photograph the nutrition panel on the packet. This is the third
rung of the scan ladder and it is the exact journey the report came from — a
phone answering **"can't reach server"** on a connection that was working.

Two mechanisms that could produce that sentence are now closed: the endpoint
had no deadline at all, so a slow provider ran until the phone gave up and
received no status to render; and a failure re-encoding the frame — which
happens on the device with the radio idle — fell through to a message about
signal. **What has NOT been established is which one the reporter hit**, so
this check is evidence, not a regression test.

**Should:** A draft comes back with the label's own figures in it, and you
confirm it. If it fails instead, the sentence must name what failed — a
timeout, an outage, or the allowance being spent and when it returns — and must
not mention signal, a connection, or being offline.

**Capture the status, whatever happens.** That is the acceptance criterion the
ticket cannot close without: a proxy, the device console, or the server's own
log by `request_id`. Note that a **504** is the new answer for "we stopped
waiting", and unlike the 503 it *does* spend one of the day's 25 — so check the
remaining count before concluding a quota was burned by something else (#367).

**Also: point at something you logged, instead of describing it (N194, #611).**
This is the ticket's own device criterion, and no test reaches it because it
needs a real day of logging behind it and a real keyboard in front of it.

**Do:** Log something distinctive — a food you do not usually eat — and wait a
day. Then open **Food → add → describe**, type *the same as yesterday* and tap
**Work it out**. Try it once with the iOS keyboard's own apostrophe:
*yesterday’s lunch again*. Then describe something you have **not** logged in
the last two weeks the same way (*the same pizza as Tuesday*).

**Should:** The first comes back headed **From your recent log**, naming the
logged meal ("Yesterday’s lunch, from your log. No estimate used.") with that
entry's own amounts in editable fields — and the estimates-left count does not
move. If you logged more than one meal yesterday you get a short list to pick
from instead, and nothing can be logged until you pick. The never-logged one
says **"Nothing in the last 14 days matches …"** and shows nothing to log. After
logging the first, check **Saved foods** has not grown a duplicate.

**Failure looks like:** A fresh estimate of the words ("Check these before
logging", a different calorie figure) — the reference was not recognised. Or
worse, a draft of a food you did not log: that is the invented match the ticket
forbids. Note the exact phrase and whether the count moved.

---

## D5 — Scan a barcode on a real packet

**Where:** iPhone only — camera.

**Do:** From **Food → add**, tap **Scan**. Read the permission prompt *word for
word before you accept it*. Scan a barcode on something curved and shiny — a
protein tub, a yoghurt pot — in ordinary kitchen light and then in poor light.
Then scan something obscure that will not be in the catalog. Then put the phone
in airplane mode and scan something you already scanned once, and something new.

**Should:** The scan resolves to the exact product with macros off the label.
An unknown barcode says **so**, shows the digits it read, and offers the
describe path. Offline, a barcode you have scanned before still resolves from
the local cache; a new one says it **could not ask**, which is a different
sentence from "we don't have this one".

**Failure looks like:** A camera that never locks focus close-up. A scanner that
fires repeatedly and stacks up duplicate lookups. An **empty screen** where one
of those three outcomes should be — absence reading as an answer. And offline:
"not in our catalog" when the truth is "no signal", which is a false statement
about the catalog.

**If the screen says "scanning isn't available in this build", stop and check
the build, not the code.** That sentence means the binary has no `expo-camera`
native module — the JS is there, the native half is not. It is the N91 state,
and before that guard existed it was not a sentence at all: the app terminated
instantly, with no dialog, the moment the screen was opened. `pnpm install`,
`pod install` in `apps/mobile/ios`, then a **native rebuild**; re-bundling does
nothing. Confirm with
`grep -c ExpoCamera apps/mobile/ios/Podfile.lock` — zero means the project has
never been told about it.

**Also check the permission prompt itself.** If it asks for the **microphone**,
that is a real bug and only a built binary can show it: both the camera and the
image-picker plugins add a microphone permission unless explicitly switched off,
and no test, lint, typecheck or CI job can see it. What the prompt says is what
App Store review and the privacy label will read.

---

# The rest

Useful, but not what a single sitting is for.

## Camera, microphone, filesystem

### D6 — Dictate a BJJ session

**Where:** **iPhone only, and this one is absolute** — the Simulator's keyboard
has no dictation key, so the feature's entire input method is unreachable there.

**Do:** BJJ → the dictate screen. Tap the **microphone on the system keyboard**
and speak a real session out loud: how long, how many rounds, who with, what you
hit and what got hit on you. Include a technique whose name is ambiguous.

**Should:** Your words land in the field, and the draft that comes back is
editable. Round counts are steppers you can correct with a thumb. Anything the
words did not pin down comes back **blank with a reason**, and an ambiguous
technique offers you a choice rather than pre-selecting the top match.

**Failure looks like:** Dictation cutting out on long speech. The keyboard
covering the field you are dictating into. A count that is quietly one off — the
same flatly-stated miscount as D4. And the failure the design explicitly
forbids: an ambiguous phrase arriving **already ticked**, plausible and one tap
from permanent.

### D7 — Attach a body photo to a check-in

**Where:** Either, but a real photo from a real camera roll is the point.

**Do:** Open a check-in from the Today or Goals card. Attach a photo. Use a
recent full-resolution one — a Live Photo, a portrait-mode shot, an HEIC.
Then type a weight, attach a photo, and **only then** save.

**Should:** The photo uploads and appears on the check-in. Anything you had
already typed and not yet saved is still there afterwards.

**Failure looks like:** The upload failing on a large or unusual image format.
The typed-but-unsaved weight or note being wiped when the photo lands — that
exact bug has been fixed once already. Note also that **there is no camera
option here at all**, only the photo library; if that reads as broken to you,
that is a finding worth filing.

## Sound, speech and haptics

None of this can be heard or felt in jest. `components/Countdown.tsx` and
`components/Timer.tsx` executed **zero statements** under the entire suite until
N558 (#1047). `components/__tests__/timerContinuity.test.tsx` now renders them
to pin render cost and how the drain is armed, with sounds and voice mocked out.
The timing arithmetic is well covered; the wiring to the speaker is still not
covered at all.

### D8 — The rest timer, with the phone silenced and music playing

**Where:** iPhone only — a Simulator has no ringer switch.

**Do:** Start playing music (Spotify, Apple Music, anything). Put the phone on
**silent**. Start a session, finish a set, let the rest timer run out.

**Should:** The chime plays **through the silent switch** — that is deliberate,
a rest timer you cannot hear is not a rest timer. Your music should **duck**
under it and come straight back, never stop.

**Failure looks like:** Silence. Or music that stops dead and has to be manually
restarted. Or a chime so quiet under a loud mix that you miss it. The sound
levels are intentionally uneven between cues (a tap is much quieter than
rest-over) — judge whether that works in a noisy room, because that is the room
it was tuned for and nobody has heard it there.

### D9 — The rest timer across backgrounding and lock

**Where:** Either.

**Do:** Start a rest timer. Switch to another app for longer than the rest
period. Come back. Repeat, but **lock the phone** instead. Repeat again,
backgrounding at the exact moment the timer is about to expire.

**Should:** Coming back shows the correct remaining time, or a completed rest —
once.

**Failure looks like:** The completion firing **twice** — logging a duplicate
set, or skipping the next step of an interval run. This is a known and
specifically-guarded race, and the realistic trigger is precisely this: a
suspended timer and a wake-up handler arriving in the same batch. Also note
that with **"Rest timer alert when the phone is locked" off** (the default)
there is still **no background alarm**: nothing fires while the app is buried.
With it on, a notification does, and that is D32.

### D10 — Spoken countdown cues

**Do:** Turn voice cues on in Settings. Run an interval workout with music
playing and with a Bluetooth headset connected.

**Should:** Cues are spoken clearly over ducked music, and route to the headset.

**Failure looks like:** Speech that overlaps the chime, that fires after the
step it was announcing, or that keeps talking after you stop the run.

### D11 — Haptics

**Where:** iPhone only. The Simulator has no Taptic Engine.

**Do:** Hold a hold-to-confirm control to completion. Finish a set. Finish a
session. Hit a PR.

**Should:** Distinct, well-timed taps that match what just happened.

**Failure looks like:** Nothing at all, everything feeling identical, or a
buzz that lands noticeably after the thing it is confirming.

## Silent wrongness

### D12 — A grip survives a round trip

**Do:** On the phone, log a set and set its **grip**. Save. Leave the screen,
come back, edit something else about that set — the weight — and save again.
Now open the same session on the **web** app and look at the grip. Then edit
the set on web and look at it on the phone again.

**Should:** The grip is unchanged everywhere, throughout.

**Failure looks like:** The grip quietly becoming "not recorded" after an
unrelated edit. Sets are written back **wholesale**, so any client that does
not know about a field erases it, and nothing errors. This is trap T3/T4 in
`docs/TASKS.md`, and the worst case is the server's own read dropping it — at
which point every correct client faithfully writes the loss back.

### D13 — Airplane mode mid-session

**Do:** Start a session. Log two sets. Turn on **airplane mode**. Log three
more, edit one, delete one. Wait. Turn airplane mode off. Watch the sync chip
in the header. Then force-quit the app before it finishes syncing and reopen it.

**Should:** Everything keeps working offline — nothing spins, nothing claims you
are signed out. When signal returns, everything pushes and the chip goes quiet.
All five sets, the edit and the deletion survive.

**Failure looks like:** *"Not signed in"* appearing across the app the moment
signal drops — the sign-in library returns nothing rather than failing when
offline, and reading that as signed-out is a bug this app has had before. Or the
deletion coming back from the dead. Or the sync chip reading zero pending while
something is genuinely unsent.

### D14 — A gym with bad signal, not no signal

**Do:** Somewhere with one bar, or on a deliberately throttled connection, use
the AI features (D1, D4) and the sync path.

**Should:** Slow, and honest about being slow.

**Failure looks like:** A server that answered badly being reported to you as
*"you are offline"*. Tracked as [#365](https://github.com/dmytro-ch21/formspan/issues/365) (N55) —
worth confirming on hardware whether it still reads that way.

### D15 — Every BJJ surface with the module switched off

**Do:** Turn the BJJ module off in the profile. Walk every BJJ entry point you
can find. Turn it back on.

**Should:** Something explains where they went.

**Failure looks like:** Blank screens and vanished tabs with no explanation —
indistinguishable from the app being broken. Tracked as
[#370](https://github.com/dmytro-ch21/formspan/issues/370) (N61) and already
claimed; listed here because it is the archetype of a failure that is silent by
construction, and because the same shape exists on **web**, where the sidebar
can drop destinations with no error.

### D15b — Accept a shared chain with the web app closed (N80)

**Do:** On a second account, on **web**, share a sequence to yourself. On the
phone — **with the web app closed and not touched again** — open You → Sharing,
accept it, and follow where the app takes you. Then leave that screen entirely,
go You → **Sequences**, and find the same chain again from cold. Tap a step.
Finally, in a changing room or with airplane mode on, capture a new chain from a
session reflection and open it from that list.

**Should:** Accepting opens the chain itself. Every step is there, in the order
the sender recorded it, with its technique name and the position it leaves you
in; tapping one opens the technique. The chain is still findable from the
Sequences row afterwards. The chain you captured offline appears immediately,
marked *"On this phone only — not synced yet"*, and opens.

**Failure looks like:** Being told the copy is *"in the Library"* — the exact
sentence #414 was filed for, and the Library tab is the technique catalog, so
following it finds nothing. Or a step rendering a raw id (`knee-cut`) where a
name belongs, which is the offline capture path with no library cached: the
honest answer is *"Name unavailable offline"*. Or an outage rendering as *"No
chains yet"*, which tells someone with forty chains that they have none.

**Why it needs a device:** the whole point of the ticket is an athlete who only
has a phone. Run it with the web app genuinely closed — every part of this was
verified in jest against mocked transport, so what no test here reached is the
real accept, the real sync, and a real dead-spot.

### D15c — Find a roadmap without being told where it is (N96)

**Do:** On an account with the BJJ module **on** and **no roadmap started**,
open the app cold and go no further than Today. Then start whatever it offers,
come back to Today, and look again. Finally, from You, tap through to the
roadmap and find the milestone the entry point named.

**Should:** Today offers one specific roadmap, by name, saying what moves it —
and opening it is one tap. After enrolling, that offer is **gone**, replaced by
a line reading `Milestone 1 of 11 · <phase title>` with the next technique under
it. The same milestone appears on the You row, and the roadmap screen's own
phase headers are numbered so the number you were shown resolves to a heading
you can see.

**Failure looks like:** Nothing about roadmaps anywhere on Today — which is the
state this ticket was filed from, and which reads as the feature not existing.
Or the offer still sitting there after enrolling, which is the read-on-mount bug
and looks like the app not noticing what you did. Or a milestone number with no
matching heading on the roadmap screen, which is worse than no number. Or an
offer card with an empty name in it — that is the offline read rendering
anyway, and silence is the correct answer there.

**Why it needs a device:** the claim is *"an athlete can now find this"*, which
is a claim about a person rather than about a diff. Every property above is
covered by jest and none of that evidence bears on whether the row is noticed on
a real screen, above the fold, before the athlete scrolls past it. Do the first
step **without** knowing in advance where to look.

## Rendering that has never executed

31 mobile route files execute **zero statements** under the entire test suite
(measured, and agreeing with the static analysis). Three of those are layout
and scaffolding files with nothing to look at, so the walk list below names the
**28 that are actual screens**. Nothing here is known to be broken — nothing
here is known at all.

### D16 — Walk the untested screens

**Do:** Open each of these and look at it. Rotate the phone. Scroll to the
bottom.

`session/[id]` (the live set editor) · `session/[id]/add` · `session/start` ·
`bjj/index` · `bjj/log` · `bjj/positions` · `bjj/roundmap` · `bjj/reflect/[id]` ·
`bjj/promotion/new` · `bjj/promotion/[id]` · `checkin/[date]` · `checkin/trend` ·
`curriculum/[id]` · `technique/[id]` · `exercise/[id]` · `library` ·
`records/pinned` · `phase/index` · `profile/edit` · `settings` ·
`settings/units` · `food/entry/[id]` · `food/target` · `(tabs)/food` ·
`sign-in` · `sign-up` · `forgot-password` · `+not-found`

**Should:** Each renders, scrolls to its end, and its buttons go somewhere.

**Failure looks like:** Content trapped under the notch or the home indicator.
A screen that cannot scroll far enough to reach its own save button — that
exact bug shipped on the nutrition target screen and was found by an athlete.
Text truncated at two characters. A tap that lands on `+not-found`.

### D17 — VoiceOver on the set editor

**Do:** Turn VoiceOver on. Navigate the set editor end to end — the set pills,
the collapse, the hold-for-info panel, the Timed switch, `+ Set` and `+ Drop`.

**Should:** Every control is reachable and announces what it is and what state
it is in.

**Failure looks like:** Unlabelled buttons announced as "button". State carried
only by colour or by a glyph — icons are explicitly hidden from VoiceOver, so
anything communicated by an icon alone is communicated to nobody.

**This is the last item still open on #380 for a component that is otherwise
confirmed**, and it is the part that component's design leans on hardest.

### D18 — Largest Dynamic Type

**Do:** Settings → Accessibility → Display & Text Size → Larger Text, dragged to
the maximum. Reopen the app and walk the tabs.

**Should:** Everything stays readable and reachable.

**Failure looks like:** Buttons pushed off-screen, labels overlapping, a
floating action button covering the last row of a list. Only two screens in the
whole app do any arithmetic on the text scale.

### D19 — Notch, home indicator and the edges

**Do:** On a phone with a Dynamic Island, look at the top of every tab. Scroll
each list to its very end and look at the bottom.

**Should:** Nothing under the island, nothing under the home indicator.

**Failure looks like:** The wordmark colliding with the island. A last row you
cannot fully read or tap. Only two files in the app read the safe-area insets;
everything else uses fixed padding that was chosen by eye.

### D20 — The keyboard, on every screen that has a text field

**Do:** On each screen with a text input, tap the **last** field on the screen
and type.

**Should:** The field scrolls clear of the keyboard, and the screen's primary
button is still reachable.

**Failure looks like:** The field hidden behind the keyboard. The check that
guards this is honest about its own limit: it proves each screen *imports* the
shared keyboard container, not that the container actually wraps the input.

### D21 — The weight trend chart

**Do:** Log weight on several days across a few weeks. Open the trend from the
check-in card. Try each preset window.

**Should:** You can read actual numbers off it and answer "am I losing weight
fast enough" in about three seconds.

**Failure looks like:** A chart with no numbers on it. The last verdict on this
screen from the person who owns it was **"pretty much useless"** — worth
confirming whether that is still true. It has zero test coverage and zero
accessibility labelling. Rework is tracked as
[#374](https://github.com/dmytro-ch21/formspan/issues/374) (N56).

## Web and admin

**Zero of the 40 web and admin pages has a test that renders it.** Both suites
run in Node with no DOM, so nothing in either app has ever been clicked by
anything. What follows is the short list of places where that is most likely to
bite; the rest is simply unwalked.

### D22 — The N10 grip select

**Do:** In `apps/web`, go to **History**, and open a session that is still
**in progress** — the list marks them "· in progress". Find a set for a lift
with a grip vocabulary (a bench, row, pulldown or deadlift pattern). The grip
picker sits inline in the dense sets table.

**Should:** A select is there, with "Not recorded" plus the grips that lift
actually offers, and changing it sticks.

**Failure looks like:** No select at all — but note **two innocent reasons** it
would legitimately be absent: the session is finished, or that exercise offers
no grips. Confirm both before filing anything. Then cross-check the result
against D12 on the phone.

### D23 — The dashboard sidebar

**Do:** Sign in to `apps/web` and count the destinations in the left rail.

**Should:** All of them are present.

**Failure looks like:** One or two quietly missing. The nav filters itself on
module state inside a `try/catch`, so a partial or failed module lookup **drops
destinations with no error**, and a missing item is indistinguishable from an
intentionally gated one.

### D24 — The two untested charts

**Do:** Open `/dashboard/records` (load history) and `/dashboard/library/map`
(the round map). Compare a number on each against the same number elsewhere in
the app.

**Should:** They agree.

**Failure looks like:** A plausible chart that is wrong — an inverted axis, a
bad scale, an off-by-one path. Both are 450+ lines of SVG with no test on the
rendered output, and a chart that renders cleanly reads as a fact.

### D25 — The admin content write path

**Do:** In `apps/admin`, create a technique, edit it, publish it, then restore
an earlier revision. Repeat for an exercise. Search for something, then use
**Clear**.

**Should:** Each step does what it says, and the search box empties when cleared.

**Failure looks like:** A restore that blanks a field rather than restoring it —
**adding a column to the exercise update path has silently blanked data three
times**, and the revision log then records the wipe as legitimate history. Also
watch for a search box still showing a query it has already cleared, and for
"Nothing matches" appearing when the real problem is a failed request.

---

### D26 — A custom tracker, with VoiceOver, one-handed

**Do:** Food → **Manage trackers** → **Track something new**. Create
`Creatine`, unit `g`, one tap adds `5`, target `1`. Turn VoiceOver on, curtain
the screen, and complete the dose from Today without looking. Then swipe to the
colour swatches on the edit screen.

**Should:** The dose glyph announces `Creatine, 1 of 1, not taken`, with the
hint `Double tap to mark it taken` — the tracker is NAMED, so you know what a
double-tap will change before you make it. After the tap it reads `taken`. Each
colour swatch announces a colour name (`Teal`, `Mint`, …) and the chosen one
announces **selected**. The reorder arrows announce a destination —
`Move Creatine up, to position 2` — not "up".

**Failure looks like:** A row of identically-labelled shapes with no position in
them, which is the trap a labelled-but-indistinguishable row always is. A swatch
row where nothing says which colour is picked — colour being, by definition, the
one channel unavailable here. Arrows that say only "up" and "down", leaving you
unable to tell what moved. Or the emoji icon being announced before the name, so
every card starts with a stutter (`water droplet, Water`).

**Why no test reaches it:** VoiceOver's announcement ORDER and what it collapses
into one element are properties of the running accessibility tree, not of the
props. The suite asserts the strings; only a phone says them.

---

### D27 — The five tracker colours, on a real screen, both palettes

**Do:** Create four or five trackers, one in each colour. Look at Today. Then
turn the monochrome setting on and look again. Try it once outdoors.

**Should:** Five cards you can tell apart at a glance, each legible against the
card — and in monochrome, five greys that are all readable even though they are
no longer all *distinguishable*.

**Failure looks like:** Two fills that read as the same colour; a pale one
(`mint` is deliberately the palest) washing out in daylight; a fill that
disappears against `surface`; or the value line — which renders in the tracker's
own colour — being harder to read than the body text beside it.

**Why no test reaches it:** Every number here is measured and none of them has
been LOOKED at. `check:palette` proves contrast ratios and CIEDE2000 separation
under three CVD simulations; it cannot tell you that a colour is ugly, that a
pale mint vanishes on a sunlit screen, or that two hues a formula separates look
the same to you. **The monochrome set is the one to look hardest at** — its
pairwise separation claim was deliberately dropped as arithmetically impossible
(the achromatic band spans ΔE 34; four gaps of 15 do not fit), so what is
promised there is contrast and two distinguishable extremes, not five telling
apart. If they read as one grey soup, that is a finding worth having.


### D28 — The location permission prompt for GPS running (N459)

**Do:** On a fresh install (or after resetting location permissions for VOLA
in Settings), trigger the first `expo-location` call once a running screen
exists, and read the system prompt before tapping anything.

**Should:** The prompt reads "VOLA uses your location to track your run's
route, distance and pace while you're using the app. Location is only
accessed while VOLA is open and on screen — VOLA does not track your
location in the background or when the app is closed." with exactly three
buttons: **Allow Once**, **Allow While Using App**, **Don't Allow** — no
"Always Allow" option, and no second-step "Change to Always Allow?" upsell
appearing later. After granting, a `MapView` centered on the device's real
position renders with Apple Maps tiles (no Google logo/attribution).

**Failure looks like:** Generic boilerplate copy ("Allow $(PRODUCT_NAME) to
access your location") instead of VOLA's own text — a sign the app.json
`expo-location` plugin config regressed and is falling through to the
library's default string. An "Always Allow" option appearing anywhere is a
scope regression: v1 is explicitly When-In-Use-only (background/lock-screen
tracking is a deferred fast-follow, not this ticket), and its reappearance
means `NSLocationAlwaysAndWhenInUseUsageDescription` or
`NSLocationAlwaysUsageDescription` got reintroduced — check `app.json`'s
`expo-location` plugin block still sets both to `false`. A blank/grey map, a
Google Maps watermark, or a build prompt for a Google Maps API key means the
`react-native-maps` plugin picked up an `iosGoogleMapsApiKey` it should not
have (Apple Maps is the deliberate v1 choice — see the N459 history.md
entry).

**Why no test reaches it:** this is exactly the class this document exists
for — a native permission dialog's copy, button set and the OS's later
"upgrade to Always?" behavior are properties of the compiled binary and iOS
itself, not of any prop the suite can assert on. `expo-location`'s config
plugin silently fills in generic boilerplate for any permission string left
unset (rather than omitting it), so a passing typecheck and a green `verify`
prove nothing about what App Store review — or the athlete — actually sees
in the dialog.

### D29 — The HealthKit import permission prompt and a real imported run (N465)

**Do:** On a device with at least one running workout in the Health app
(recorded on an Apple Watch, or logged by hand), open Settings → Integrations
and turn on "Import runs from Apple Health". Read the system Health-access
sheet before tapping anything, then grant access and wait for the next
foreground pass (or background/foreground the app once to force one).

**Should:** The row's own hint text (visible before the system prompt fires)
and the system sheet both describe the same thing — reading workouts to
import them, never writing anything to Health. The Health access sheet lists
exactly the categories this feature reads (Workouts and, if the workout
carries one, its route) with no unrelated categories pre-checked. After
granting, the run appears in Training History as a new running session
within one foreground pass, opens in `app/running/[id].tsx` showing the
"Imported from Apple Health" badge, and — the ticket's own
`NEEDS HUMAN EVIDENCE` criterion — appears **exactly once**: background and
foreground the app again with no new HealthKit data and confirm no second
copy appears.

**Failure looks like:** A system sheet listing write/"Update Health Records"
access anywhere — a sign `NSHealthUpdateUsageDescription: false` regressed in
`app.json`'s plugin config and the app is declaring capability it should not
have (see this ticket's history.md entry on `@kingstinct/react-native-healthkit`'s
plugin defaulting that string to a generic prompt when not explicitly
disabled). A duplicated session on the second foreground pass means the local
ledger (`healthkit_imports`) or the dedup filter regressed — check
`apps/mobile/lib/__tests__/healthkitSync.test.ts`'s "re-running import does
not duplicate" case still passes first, since that is the same guard with the
device removed. A run that never appears at all despite a granted prompt is
most likely HealthKit reporting an activity type other than Running (only
`WorkoutActivityType.running` is queried) rather than a bug in the import
path — check what the Health app itself calls the workout's type before
assuming the feature is broken.

**Why no test reaches it:** the same reason as D28, plus one more layer —
this is a THIRD-PARTY native module's (`@kingstinct/react-native-healthkit`)
own permission sheet, not even one Apple's first-party `expo-location`
renders, so its exact wording and category list are entirely outside this
repo's control and entirely unverifiable without a real device holding real
Health data. `lib/healthkit.ts`'s pure mapping and `lib/healthkitSync.ts`'s
dedup/orchestration logic are unit tested against a real SQLite fixture
(`apps/mobile/lib/__tests__/healthkit.test.ts`,
`apps/mobile/lib/__tests__/healthkitSync.test.ts`) — what no test can reach is
everything upstream of `queryRunningWorkouts`' native call: the prompt
itself, whether HealthKit actually hands back a workout's route, and whether
a real Apple Watch run round-trips through the whole pipeline into something
an athlete recognizes as the run they did.


### D30 — Today's steps from Apple Health and Health Connect (N569)

**A NATIVE REBUILD IS REQUIRED ON BOTH PLATFORMS FIRST.** N569 changes the iOS
Health usage string (`NSHealthShareUsageDescription`) and adds
`android.permission.health.READ_STEPS` to the Android manifest. Neither reaches
an installed binary through Metro. On iPhone, `ios/` must be regenerated
(`npx expo prebuild --platform ios --clean`), then a Release device build; on
Android, a fresh native build. A reload of an old binary shows the old sheet
copy and, on Android, refuses Steps at read time.

**Do (both an iPhone and an Android phone, each with Health sync already on and
some steps recorded today):**

1. Open Settings. Under the Health toggle, read the **Steps** row. Confirm no
   Health prompt appeared on its own when the app opened.
2. Tap **Allow steps**. Read the system sheet (iOS) / Health Connect permission
   screen (Android) before answering. Allow Steps.
3. Open Today → **Your day**. Note the Steps count and its *As of* time. Open
   the Health app (iOS) or Health Connect (Android) and compare with its count
   for today.
4. Walk a few hundred steps, background VOLA, return, reopen **Your day**.
5. Turn on airplane mode, force-quit and reopen VOLA, open **Your day**.
6. Revoke Steps (iOS: Settings → Privacy & Security → Health → VOLA → Steps
   off; Android: Health Connect → App permissions → VOLA → Steps off).
   Background and return to VOLA, open **Your day**.

**Should:**

- Step 1: the row explains steps are shown on VOLA, read from Apple Health /
  Health Connect, kept on this phone, never written back, and asked for once.
  No prompt before tapping.
- Step 2: the sheet lists **Steps** (on an existing install, Steps alone), and
  the iOS usage text mentions the daily step count.
- Step 3: *N steps* with *As of HH:MM, from Apple Health / Health Connect*,
  roughly matching the Health app's own number (a few minutes of lag is fine;
  a doubled number is not).
- Step 4: the count and the *As of* time move forward.
- Step 5: the last count still shows, with the same *As of* time — not *Not
  available*, not zero.
- Step 6: a refusal message (*Apple Health isn't sharing steps with VOLA.* /
  *Health Connect isn't giving VOLA access to steps.*), **never "0 steps"** and
  never "no steps".

**Failure looks like:** a Health sheet appearing on a plain foreground return
(the pass widened the ask — see `healthKitReadTypes` / `healthConnectReadRecordTypes`);
roughly **double** the Health app's count (samples summed instead of the
de-duplicated statistics/aggregate query); "0 steps" after revoking (a refusal
collapsed into zero); an Android Steps block that always says refused even after
allowing (the binary predates `READ_STEPS` — rebuild); an iPhone that shows *no
step source* (the Health Connect pass writing on iOS — `platformStepSource`).

**Why no test reaches it:** the permission sheets, HealthKit's source
de-duplication, Health Connect's aggregate, and whether a real refusal on iOS
really comes back empty are all native behaviour on a real Health store.
`lib/__tests__/steps.test.ts`, `healthkitSync.test.ts`,
`healthConnectSync.test.ts`, `healthConnectReads.test.ts`, `dayPanel.test.ts`
and `__tests__/app/dayScreen.test.tsx` cover every decision downstream of the
native answer against real SQLite; this check covers the answer itself.


### D31 — Settings names a grant Health Connect refused (N527)

**No native rebuild needed.** N527 adds no permission, manifest entry or native
module: `openHealthConnectSettings` is already in the linked
`react-native-health-connect`. A dev build picks it up through Metro. A Release
build has to be rebuilt to carry the new JS.

**Do (an Android phone with Health Connect, VOLA signed in, Settings → Sync with
Health Connect ON, and at least one finished, synced VOLA session from the last
30 days — heart rate is only read when there is a session to enrich):**

1. In Health Connect → App permissions → VOLA, turn **Exercise** off. (Or deny
   exercise on the consent screen when turning the toggle on.)
2. Background VOLA and return to it, so a foreground pass runs. Open Settings.
3. Read the line under the Health Connect toggle. Tap **Open Health Connect**.
4. In Health Connect, follow the path the line names — App permissions, then
   VOLA — and turn Exercise back on.
5. Return to VOLA, so another pass runs. Look at Settings again.
6. Turn off Heart rate and VO2 max as well as Exercise. Repeat steps 2–3.
7. Turn Sync with Health Connect off in VOLA's Settings.
8. Sign out, and sign in as a second account with sync on and every grant
   allowed. Open Settings.

**Should:**

- Step 3: *Health Connect isn't sharing exercise sessions with VOLA, so walks and
  hikes won't appear on Today. To change it, open Health Connect, then App
  permissions, then VOLA.* The button opens Health Connect's own settings. It
  does not open VOLA's page directly, because the library cannot.
- Step 4: the labels the line names exist in this Health Connect version, in
  that order. **Write down the real labels if they differ** — that is the copy
  to fix.
- Step 5: the line is gone, with no animation. Allow a second or two after
  returning, while the pass runs.
- Step 6: one sentence naming all three as one list (*exercise sessions, heart
  rate or VO2max*), not three lines.
- Step 7: the line disappears with the toggle.
- Step 8: no line for the second account.
- Throughout: nothing about Steps in this line (a Steps refusal shows only in
  the Steps row), and no Health Connect permission screen opens by itself while
  Settings is on screen.

**Failure looks like:** no line after revoking (the read did not reject with
`PERMISSION_ERROR`, or the pass did not run on return); the line still there
after allowing and returning (no foreground pass, or it did not record `[]`);
**Open Health Connect** doing nothing (no current activity, or no handler for
`ACTION_HEALTH_CONNECT_SETTINGS` — `openHealthConnectSettingsScreen` swallows
both); a path in the copy that Health Connect does not have; heart rate missing
from step 6 although a recent session exists; the second account seeing the
first's line.

**Why no test reaches it:** whether a revoked grant really rejects with
`PERMISSION_ERROR`, what `ACTION_HEALTH_CONNECT_SETTINGS` opens and what its
labels say on this phone's Health Connect, and whether a pass lands after
returning from another app are all device behaviour.
`lib/__tests__/healthConnectRefusals.test.ts`, `healthConnectSync.test.ts`,
`healthConnectReads.test.ts`, `__tests__/app/healthConnectRefusalLine.test.tsx`
and `settingsHealthConnectRefusal.test.tsx` cover every decision downstream of
the native answer; this check covers the answer itself.

### D32 — The rest timer's lock-screen alert (N195, #612)

**Where:** a real iPhone AND a real Android phone, both. A Simulator or emulator
does not lock like a phone, has no ringer switch, and does not doze, and dozing
is exactly what makes Android late.

**Needs a native rebuild first.** `expo-notifications` is a new native module.
A Metro reload onto an existing dev client crashes the session screen and
Settings on load; see the `vola-mobile-build` skill. From the primary checkout:
`pnpm install`, then `pnpm --dir apps/mobile run ios:device` (Release) or
`pnpm --dir apps/mobile run android`. On iOS, if `ios/` already exists, run
`pnpm --dir apps/mobile run prebuild` first. Then confirm the build carries no
push capability: `grep -c aps-environment apps/mobile/ios/VOLA/VOLA.entitlements`
must print `0`. A free-Apple-ID signing error naming Push Notifications means it
does not.

**Do, on the iPhone:**

1. Settings → turn on **Rest timer alert when the phone is locked**. **Should:**
   the system prompt appears then, and not before. Allow.
2. Ringer on. Start a session and a 60-second rest, then press the side button
   so the **screen is off and the phone genuinely locked**, not just in the app
   switcher. Put it face down and note the rest bar's end time.
3. **Should:** at the rest's end the alert sound plays and the lock screen
   shows "Rest's up" with the exercise named. Note how many seconds late it was.
4. **Skip early, no stale alert:** start a 90-second rest, lock, unlock after
   about 20 seconds, tap **Skip**, lock again, and wait two minutes. **Should:**
   nothing arrives.
5. **Foreground unchanged:** watch a 30-second rest run out on screen.
   **Should:** the in-app chime once, no banner, no second sound.
6. Ringer switch to silent, and repeat step 2. **Expected, not a bug:** it
   vibrates without sound. A notification follows the ringer; record it.

**Do, on the Android phone (13 or later):**

1. Steps 1 to 5 as above. The prompt in step 1 is "Allow VOLA to send you
   notifications?".
2. **How late did it fire:** run three 60-second rests, each locked with the
   screen off for the whole rest. For each, record how many seconds after the
   rest bar's end the notification arrived. Android 12+ delivers it inexactly,
   because VOLA deliberately asks for no exact-alarm permission. A few seconds
   is expected; post the three numbers on #612. Tens of seconds is a finding.
3. Long-press the notification, then open its settings. **Should:** a channel
   named "Rest timer", with sound on and content shown on the lock screen.

**Refused, on either phone:** deny the prompt in step 1. **Should:** the row
stays off, a line names where notifications are turned on, and no prompt ever
appears while logging a session.

**Failure looks like:** silence on a locked phone with the row on and
notifications allowed; a notification after skipping the rest; two sounds for
one rest in the foreground; any permission prompt inside a session; a build that
fails to sign naming Push Notifications.

**Why no test reaches it:** whether the OS delivers the notification to a
locked phone, how late Android delivers it, what it sounds like, and whether
the build signs are all device behaviour. `lib/__tests__/restLockAlert.test.ts`,
`useRestLockAlert.test.tsx` and `__tests__/app/settingsRestLockAlert.test.tsx`
cover every decision up to the native call; `check-expo-native-config.py`
covers the entitlement.

### D33 — Bodyweight on a finished bodyweight session (N453)

**Do:** Record a check-in with a weight, today or on an earlier day. Start a session, log two sets of Pull-up (reps only), and finish it. Read the area under the Time / Sets / Reps / Volume tiles. Switch units in Settings and reopen the session. Then open two more finished bodyweight sessions: one from before your first-ever check-in, and one with airplane mode on.

**Should:** Under the tiles there is one line, "Bodyweight 82.4kg, from your 12 Sep check-in", in your unit and with the right day, and "Bodyweight exercises: Pull-up" beneath it. The set rows still read "10 reps", and the Volume tile is unchanged. The pre-check-in session and the offline one show no line at all, and no error.

**Failure looks like:**

- No line on a session that has a check-in before it. The request did not carry the phone's zone, or the catalog never resolved the exercise.
- The date off by one day, because a stored date was read as local time.
- A line appearing while the session is still being logged.
- The set list jumping when the line arrives on a small phone.
- Any weight on the pre-check-in or offline session.
- The Volume tile changing.

**Why no test reaches it:** the component and the server query are both tested. What is not tested is what the real screen renders with the real catalog, the real network and the real unit preference, and how a line that arrives late sits in the layout on a small screen.

---

## What is deliberately not here

- **Anything a fixture test already exercises against real SQLite.** The sync,
  tombstone and outbox behaviour is covered by tests that run the app's own
  migrations against a real database engine. Re-checking that by hand is not
  where the risk is.
- **Pure arithmetic** — set transforms, 1RM, macro maths, the countdown
  schedule. All covered, and a phone tells you nothing a test doesn't.
- **Anything already open as its own issue with a reproduction.** Where an item
  above overlaps one, it is cross-referenced rather than restated.

## When something fails

File it as its own issue with a screenshot, the build it came from, and the
phone and OS version. Do not fix it during the session. Then strike the
corresponding line on [#380](https://github.com/dmytro-ch21/formspan/issues/380)
for anything you confirmed **good** — that list is meant to shrink from both
ends.
