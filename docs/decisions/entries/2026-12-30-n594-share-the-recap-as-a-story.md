## 2026-12-30 — N594: share a year recap card as a story image (#1325)

Every recap card now has a Share button that opens the share sheet with a
1080 x 1920 image of it. The image is drawn by `RecapExportCard`, off-screen, as
a 360 x 640 frame with all words between y 96 and 510; the foot mountain is the
only thing below. It shares `RecapCardContent` with the screen, so the two cannot
say different things, and it ignores the phone's text size. The poster has a
Numbers switch that hides the numbers on screen and in the image, remembered per
athlete. No new native module.

Checked on a simulator with a temporary harness, not committed: every card type
saved at 1080 x 1920, words inside the safe area with long technique and lift
names, and identical at the largest and normal text sizes. That found the peak
card's dot cut in half, on screen too, because the biggest week reaches the top
of the drawing; the mountain now leaves room above a dot.

Gaps: nobody has posted one from a real iPhone to Instagram or WhatsApp (also
the open spike, N589). On iPad the popover is anchored by `expo-sharing`'s own
default; it has not been run there.
