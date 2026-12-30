## 2026-12-30 — W33: a dragged food stays under the finger

Owner report: while dragging, the food sat away from the finger. Two causes.

**The gesture restarted mid-drag, and this was the larger one.** The row builds
its `PanResponder` from the drag callbacks, and `end` changed identity on every
render of the day view. A new responder has an empty `gestureState`, so `dy`
restarted at zero each time the drag crossed a slot and the row snapped back.
`useEntryDrag` now holds `onDrop` in a ref, so `end` never changes. The review
found this after the first fix, by driving the real components: the offset read
10, 10, 20 … 60, 10 instead of 10, 20, 30.

**The drop indicator took layout space.** It was a bar in the column, with
margins and the card's gap, so it pushed the lifted row down when it appeared
above it. It is now an absolute line, and the lifted row's wrapper is raised.

Not verified on a device: no test here can see a finger.
