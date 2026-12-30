## 2026-12-30 — W33: a dragged food stays under the finger

Owner report: while dragging, the food sat away from the finger. The row follows
the finger by a transform measured from where it sits in the layout, and the
indicator for where it would land was a 2pt bar **in** that layout, with margins
and the card's own gap around it. Each time it appeared above the lifted row the
row jumped down, and the row positions measured at pickup went stale.

The indicator is now an absolute line that takes no room. The lifted row's
wrapper is also raised, so it paints over the rows it passes.

Not verified on a device: no test here can see a finger.
