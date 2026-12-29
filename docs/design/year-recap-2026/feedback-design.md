# Ridgeline: design review

Reviewer: product and visual design. Dated 2026-12-29. Reviewed `design.md` and `mockup.html`.

**How it was looked at.** Every card and variant was rendered in headless Chrome at 1080 x 1920, with and without the Instagram-covered areas, then as 108 px thumbnails, in the story player (`?c=N`), centre-cropped to 4:5 and 1:1, and fitted into four phone sizes. The renders are in `/private/tmp/claude-501/s/046982933150/scratchpad/ridgeline-design-review/` (temporary; `render.py`, `player.py`, `sheet.py` and `devices.py` there rebuild most of them).

**Limits.** HTML in desktop Chrome, not React Native on a phone. The foldable size is an assumed 720 x 780, not a real device. Nothing was posted to a real app. The comparison with other recaps rests on general knowledge of their style and on section 2 of `design.md`, not on side-by-side screenshots.

## Verdict

The idea is right and it is the reason to build this. A mountain drawn from your own weeks is something no number-on-a-gradient recap has. The type is confident, the copy is warm and specific, and the dark ridge cards look like one product.

The weakness is that the set is really two designs. Cards 1, 2 and 11 are Ridgeline. Cards 3 to 9 are a generic recap: a flat colour, a giant number and a new illustration each time. And the one picture people will post does not say it is a 2026 recap.

## Top improvements, ranked by impact

### 1. Every exported picture must say what it is

The poster has no "2026", no "year" and no date range. A friend sees "The Late Summit, 97 h, 248 t, 104" and cannot tell whether it is a week, a plan or a game. Only the cover says 2026 in readable size. Cards 3 to 9 also lack it, and each can be shared alone.

- Use one lockup on every card: `[mark] VOLA  2026`, same place, same size.
- On the poster add a kicker above the name: "My 2026 on the mat and under the bar", or "August to December 2026" for a short year.
- Give every story card a kicker so it stands alone: "Drilled, then landed" above "Knee cut pass" (today nothing says what that card is about), "Your turn" above "Side control", "Most logged food" above "Skyr".
- Label the colours on the poster. The Mat, Bar, Road key exists only on card 2, so on the posted picture the colours mean nothing.
- Label the three poster numbers in a size that survives a thumbnail (14 px on the 360 artboard is noise at 108 px wide; use 16 to 17 px SemiBold).

### 2. Make the mountain the hero, and make it always look like a mountain

**Size.** On the poster the data part of the ridge is 196 of 640 px (31%). Another 104 px (16%) is decorative ground that shows nothing. The title and numbers win. Raise the ridge to 260 to 300 px, cut the ground to about 56 px, and let the highest peak reach up beside the numbers. The cover already proves the big version works; it is the best thumbnail in the set.

**Shading.** Every local maximum gets its own shadow face. At 22 weeks that gives a few odd vertical bands; at 53 weeks ("A full year") it gives a barcode that reads as a stock chart. Shade only peaks with real prominence (for example at least 15% of the maximum), merge small bumps into their neighbour's face, and slant the faces so none is near vertical. Test with 6, 12, 22 and 53 weeks.

**The Trailhead is broken.** Three weeks draw a flat wedge with a straight-edged box under it, inset from both sides. It looks like a rendering error or a doorstop. In 2026 this is what every new athlete gets. Draw a small full-bleed foothill: the real weeks as a low summit, a dotted path leading up from the foot, one flag on the start date, and faint far hills behind that are clearly scenery (no data colour).

**Layers.** Road is a hairline, and `#7FD4FF` on `#B8FF2C` is 1.36:1, so it vanishes. Mat against Bar is 2.72:1. Add a 1.5 px background-coloured seam between layers, give any non-zero Road band a minimum height (and say in the info sheet that it is drawn thicker than scale) or leave it out of the key when it is negligible.

**Depth.** One or two very low-contrast ranges behind the ridge would give it scale and air at no data cost. This is where it can become beautiful rather than a stacked area chart with flags. Keep it to flat facets, no glow.

**Flags.** They are unlabelled, so only the designer knows they are badges. Replace each with a small version of the badge outline (circle, hexagon, diamond) on a pole, with a count when two share a week.

### 3. One visual system for cards 3 to 9

The colour changes run dark, lime, dark, purple, split, dark, lime, dark, white, orange, dark. Each card is loud on its own and the story has no through-line. The white "hour" card after a dark one is a flash in a dim room.

- Keep the dark base for all cards. Use the sport colour as a large shape or number, not as a flood. Allow at most one full-colour card as the climax.
- Put a small copy of the athlete's ridge at the foot of every card and light up the weeks or sport that the card is about. "Under the bar" lights the green layer, "On the mat" the purple, "The turn" marks the date it turned. This is the change that makes the whole story unmistakably VOLA and unmistakably theirs.
- Replace the illustrations that look like stock infographics (details in the card notes).

### 4. Badges: more craft, and a moment

The shapes-by-sport idea is good and the glyph discs are clean, but they read as flat stickers, unrelated to the faceted mountain.

- Build them from the same facets as the ridge: a two-tone bevel with the same left light, a small summit cut into the disc. A survey marker is metal, so one inner ring and a stamped date would sell it.
- Remove the curved rim text on the story card. At 98 px it is 7.4 px on the artboard (22 px of 1080), it repeats the caption underneath, and "VOLA 2026" repeats six times. Keep rim text for a large single-badge view only.
- Make them consistent: the diamond has no words or year, the others do.
- Redraw the weak glyphs. "First landing" reads as a service bell; "The turn" reads as the light/dark mode icon; "New peak" reads as an arrow on a fence. Try: a figure-free sweep arrow flipping a block; two arrows exchanging places top and bottom; a peak with a plate under it.
- Specify layouts for 1, 2, 3, 4, 6 and more than 6. Today one badge would sit small in the left column of a three-column grid. One badge should be a 220 px hero with its evidence; two should stack large.
- Let each badge be shared alone, large, on the ridge week it happened. That is a better post than a grid of six.
- The bottom quarter of the card is empty. Use it for bigger discs (112 to 120 px) or the mini ridge.

### 5. Use the real brand mark and one lime

The mockup draws a round-stroke tick. The current mark is the folded check (`assets/brand/logos/source/vola-mark-color.svg`, as in `apps/mobile/assets/images/vola-mark.png`); `assets/brand/README.md` says the stroke drawing is the old one. Its facets also match the ridge exactly, so use it. It is on every exported picture.

Two limes sit side by side: the cover and the sign-off use the brand `#D3EC52`, while the Bar layer and the whole "Under the bar" card use `#B8FF2C`, which is still the app's strength sport colour. Keep `#B8FF2C` for the Bar data layer if it must match the app, but never flood a card with it. Note that a cover mountain in solid brand lime also reads as "all Bar"; consider the cover in off-white or the deep shades of the three sports, with lime only on the summit flag. The olive ground under it looks muddy; use the dark ground of the other cards.

### 6. Fit the covered areas and the crops

- Card 2's month labels (baseline 546 of 640) are inside the covered bottom band (from 527), and on a 320 pt phone the Share button covers "Sep" to "Dec". Move them to the ridge base, above 510.
- The sign-off sits at y 84, one pixel under the 83 px top band. Move it to 96.
- On "The turn" the sign-off floats mid-card at y 500. Put it where every other card has it.
- WhatsApp previews and feed posts crop. At 4:5 every sign-off is cut; at 1:1 the titles are cut ("The Late" and "248 t" lose their tops). Offer a 4:5 export for feeds, composed for it, not cropped. Until then keep the title and one number inside the central 1080 x 1350.

### 7. Finish the player and the share step

- **There is no way out.** The player has no close button. Add a 44 pt close at top right, plus swipe down.
- **The share options have no controls.** `design.md` promises own photo, shape only and numbers off, but the mockup renders only "Share" (a `.fmt` style exists and no button uses it). Put two small round controls beside Share on the poster: Photo, and Numbers on/off. The picture changes in place, so it stays two taps.
- Consider a "Save all" or a multi-card pick at the end; people often post two or three.
- Capture must render the final state even if Share is tapped during the entrance.

### 8. Small, large and folding phones

A fixed 9:16 artboard fitted into the screen gives, on a 430 x 932 phone, black bands above and below that do not match the card's `#080B12`; on an open foldable, wide side bars with progress bars and Share stretched far past the card; on a 320 pt phone, 12.5 px captions shrink to about 11 pt.

- In the app, lay the story out to the screen and keep 9:16 only as the export frame: background and ground full bleed, text anchored to the top, ridge anchored to the bottom, the gap flexes.
- On a wide screen, centre the card at a capped width, keep the chrome within that width, and fill the sides with the card colour. On the open inner screen a later option is card left, evidence right.
- Honour larger text in the story (not in the export). Set a floor of 13 pt for anything a person must read.

## Card by card

| Card | What works | What to change |
|---|---|---|
| **1 Cover** | Strong depth: the mountain cuts in front of "2026". Best thumbnail. | "You made a mountain." is 44 px against 62 to 67 px on other cards; make it 56. Lift "2026" about 30 px so the lower halves show. Real mark. Dark ground, not olive. |
| **2 Ridgeline** | Clear order: name, fact, key, picture. The name is the best copy in the set. | Ridge bigger. Month labels up. Mark the biggest week with a dot and "10 h 30" on the peak, so the sentence and the picture connect. |
| **3 On the mat** | "97 h" is a superb hero. Black on purple is 6:1. | The tiles read as a checkered dance floor, cannot be counted, and run off the bottom. Use 2:1 tatami rectangles in a flat top view, all visible above 527, or drop them for the purple ridge layer. The caption says solid is gi and light is no-gi, but the card has no key, `design.md` has no such rule, and the mockup assigns them by formula. Define it or remove it. |
| **4 The turn** | The most original fact, and the dot counts are honest. | The upside-down half reads as a bug at first glance, and the eye starts there. Order is sentence after one heading and before the other. Set both halves upright: position once, large; then "Before 24%" with 8 of 33 dots and "Since 62%" with 21 of 34. If the playing-card flip is wanted, make it the entrance motion, not the still picture. |
| **5 Drilled, then landed** | The best small story: path, attempts, summit flag. Very much the brand. | Add the kicker. Keep the flag clear of "pass". Put dates at the first dot and the flag. Put the path on the athlete's own ridge shape. |
| **6 Under the bar** | "248 t" and the training partners line are memorable. | The two bars look almost the same: the difference is two thin discs at the ends. Draw one bar large and highlight the added plates in a second colour with "+22.5 kg". Dark background. |
| **7 Both at once** | The type block is excellent and the coloured words are a good key. | The braid reads as a DNA helix or a phone cord, and it runs through the story progress bars. Weave two ridge lines instead, or light up the weeks that had both on a mini ridge. |
| **8 Your hour** | Plain, friendly headline. | The weakest art: it looks like a loading spinner. The one bar that matters has no label (there is no "6 pm" on the dial), the centre explains the chart ("24 h dial") instead of giving the answer, and the empty-hour ticks are 2:1. Try a sun arc from dawn to night over the ridge, with the sun at 6 pm. Dark card. |
| **9 House special** | One word as the hero is charming. | 71 half-discs read as wallpaper. Draw a stack or a cairn, or a single large bowl with the count. "Unlock to share" suggests payment in a free recap; say "Share (private)". |
| **10 What you earned** | Tidy grid, evidence under each. | See improvement 4. "Marked on the map" fills the full width with no margin to spare; it will wrap or clip with longer text or another language. |
| **11 Poster** | Calm, legible, clearly the finale. | See improvements 1 and 2. It could also carry up to three tiny badge marks in a row, so earned things travel with the picture. |

### Variants

- **On your own photo:** the opaque ground hides the bottom 16% of the photo and the ridge is flattened to 120 px. Drop the ground entirely, keep the ridge full height and slightly translucent at the base, and add a scrim behind the stat labels: white on a bright part of a photo can fall to about 3:1. A person's photo will have a face in the middle, so test with one.
- **Shape only:** the strongest, most ownable picture here. Consider making it the default with a single number, and add the year.
- **Sticker export:** described but not drawn, and section 12 of `design.md` says transparency may not survive. Do not promise it yet.

## Accessibility and contrast

Body text passes comfortably (muted on surface 6.9:1, black on purple 6.0:1, black on orange 6.9:1). The problems are non-text: Road on Bar 1.36:1, the mat's light tiles 1.97:1, empty hour ticks 2.0:1, Mat on Bar 2.72:1, empty exchange rings 2.89:1 (3:1 is the floor for meaningful shapes). The ridge carries sport by colour only; seams plus direct labels on the two largest layers fix it. The app has colour-blind and monochrome modes; decide whether the story follows them (it should) and whether the export does.

## Against other recaps

Distinctive: the ridge, the shape names, the drilled-to-landed path, the turn, survey-marker badges. Not distinctive: flat-colour cards with a giant number, the radial clock, the helix, the tile floor. Spend the effort on making the first group bigger and let the second group go quiet. If only one thing is memorable it should be "which mountain did you get?", so show the shape name and silhouette small on the You-tab entry and keep the silhouette recognisable at 108 px.

## Suggested order of work

1. Year lockup, kickers, poster key, real mark, safe-area moves (small, do before anything ships).
2. Ridge drawing: size, shading, Trailhead, seams (belongs in ticket D, with fixtures for 3, 6, 12, 22 and 53 weeks).
3. Player: close button, share controls, adaptive layout (tickets E and G).
4. Badge artwork and 1-to-6 layouts (ticket F).
5. Unify cards 3, 6, 10 for the first release; redraw 4, 7, 8, 9 before the second.
