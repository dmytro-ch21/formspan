## 2026-12-29 — W28: a scanned package opens at one portion, and portions are what you change (#1305)

Reported: a scanned pastry should show exactly one portion, its weight and its
calories, and something larger should be adjusted in portions, not grams.

The packet's serving weight was already fetched (N117). The screen offered it as
a unit only when the label parsed as `<count> <word>` ("2 pieces"); any other
packet showed raw grams.

- One stated serving is **one portion**, whatever the packet calls it, with − / +
  buttons in halves. This **replaces** N426's "pieces" unit; the packet's own
  wording is still shown ("1 portion = 25 g · packet says …").
- No serving weight on the packet: grams-first as before, and the screen now says
  why. A portion of unknown weight is never offered.
- One arithmetic path: grams are the state, portions are a view of it. Display
  rounds grams; the logged figure does not. The card used to round before
  counting, which would have read a 12.5 g portion as "1.04".

Not seen on a phone: the camera cannot be driven by a test.
