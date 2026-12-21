import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';

/**
 * The canvas a screen is currently being drawn on.
 *
 * ## Why this exists
 *
 * Until N584 this app had no responsive layer at all. Measured on `origin/main`
 * at 1b5e87aa, 2026-12-21: `useWindowDimensions` appeared in **4** files of
 * ~247, `Dimensions.get` in 2, and `isTablet` / `breakpoint` / `Platform.isPad`
 * in **0**. That was survivable for exactly as long as every canvas was one
 * portrait phone, which `app.config.js`'s `orientation: "portrait"` guaranteed.
 *
 * Apple's foldable iPhone ends that guarantee. One device now presents three
 * canvases — folded cover display, open inner display in portrait, and open
 * inner display in landscape — and the app is expected to fill each of them.
 * Unlocking the orientation (the other half of N584) adds landscape to every
 * existing phone as well.
 *
 * With 80 routes and 167 components and no shared answer, each screen that
 * needed to react would have invented its own breakpoint. This hook is the one
 * answer, added **before** the screens need it, so that N586's per-canvas
 * adaptation extends one hook instead of reconciling eighty opinions.
 *
 * ## Read it at render time; never cache it
 *
 * `useWindowDimensions` re-renders on every window change, which is what makes
 * folding, unfolding and rotating work for free. Capturing its value — into a
 * module constant, a ref, or a `useState` initialiser that is never refreshed —
 * is the specific anti-pattern Expo's own iPhone Duo guide names: a width read
 * when a popover opened is wrong the moment the window grows underneath it.
 *
 * Both of this repo's `Dimensions.get('window')` call sites were that mistake
 * in two different flavours, and both are gone as of N584:
 * `components/TrainingSummary.tsx` computed a grid width at **module scope**, so
 * it was fixed for the whole process from the first import; `components/ui/
 * OptionSelect.tsx` read it in a component body, which re-reads on render but
 * cannot *cause* a render, so an open popover kept positioning itself against a
 * window that had already changed size.
 *
 * ## What the width classes mean, and what the threshold is NOT
 *
 * `compact` and `regular` borrow Apple's size-class vocabulary because that is
 * the vocabulary Apple's own guidance for this device is written in: treat
 * folded as compact width and open as regular width.
 *
 * **`REGULAR_WIDTH_FROM` is this repo's threshold, not Apple's.** Apple does not
 * publish the point at which it flips a size class, and the inner display's
 * point dimensions are, as of writing, available only from third-party write-ups
 * this repo has not verified against hardware. So the number below is justified
 * by two things we *can* check rather than by a spec we cannot:
 *
 *   - it sits above every shipping iPhone's portrait width (the 16 Pro Max, the
 *     widest, is 440pt), so no existing device changes class and no existing
 *     screen changes layout; and
 *   - it is the width at which VOLA's own cards fit two-across at a readable
 *     measure, which is the only question a VOLA screen actually asks of it.
 *
 * It is therefore safe to be slightly wrong about Apple's internal boundary and
 * still correct about our own layout. **When the iPhone Duo simulator can be
 * instantiated here, measure the real widths and correct this comment** rather
 * than leaving an unverified number reading as a measured one. The classes are
 * derived from the threshold in one place precisely so that correction is a
 * one-line change.
 *
 * ## `gutter` is the part that matters for the fold
 *
 * The inner display reserves roughly 84pt down one side for the system's
 * vertical bar, and **which** side depends on where the camera is rather than on
 * the writing direction — so a layout that assumes a trailing edge is wrong half
 * the time, and in RTL it is wrong the other half.
 *
 * Measured on `origin/main`: across the whole app there were **12** reads of
 * `insets.top` and **10** of `insets.bottom`, and **0** of `insets.left` or
 * `insets.right`. Every edge-anchored control was therefore going to sit under
 * that bar, and nothing in the suite could have said so.
 *
 * `gutter.left` / `gutter.right` are the screen's standard horizontal padding
 * with the horizontal inset already folded in, so a caller gets the fold handled
 * by construction instead of by remembering. On every current device in
 * portrait the horizontal insets are 0, so `gutter` is exactly `SCREEN_GUTTER`
 * and nothing moves; it only departs from that on a canvas that actually
 * reserves the space.
 */
export type LayoutCanvas = {
  /** Window width in points, read fresh on every window change. */
  width: number;
  /** Window height in points, read fresh on every window change. */
  height: number;
  /** `regular` once the window is wide enough for a two-across layout. */
  widthClass: SizeClass;
  /** `compact` whenever the window is shorter than `REGULAR_HEIGHT_FROM` (600pt). */
  heightClass: SizeClass;
  /** Strictly wider than tall. Not a proxy for "open": the cover display rotates too. */
  landscape: boolean;
  /** The raw safe-area insets, for callers that genuinely need one edge. */
  insets: EdgeInsets;
  /**
   * Standard horizontal screen padding with the safe-area inset already added,
   * per side.
   *
   * **Use this for content the root padding does NOT reach, not everywhere.**
   * `app/_layout.tsx` already pads every pushed Stack screen by the horizontal
   * insets, and `app/(tabs)/_layout.tsx` pads each tab's content the same way,
   * so adding `gutter` inside either one applies the inset TWICE. What it is
   * for is anything that escapes both — a React Native `<Modal>`, which is
   * presented at window level and inherits neither — and screens that need the
   * combined number in one place rather than a container's padding.
   *
   * Use it instead of a hardcoded gutter for anything anchored to a
   * screen edge.
   */
  gutter: { left: number; right: number };
};

export type SizeClass = 'compact' | 'regular';

/**
 * Where this app calls a window wide. See the long note above: ours, not
 * Apple's, and deliberately above every shipping iPhone's portrait width so
 * that adding it changes nothing about any screen in use today.
 */
export const REGULAR_WIDTH_FROM = 600;

/**
 * Where this app calls a window tall.
 *
 * Lower than the width threshold on purpose, and not symmetric with it: a phone
 * in landscape is short, and the thing a short window changes is whether a
 * vertically stacked sheet still fits — not how many columns a grid gets. The
 * 16 Pro Max is 440pt tall in landscape and the Duo's cover display is shorter
 * still in that pose, so both land on `compact`, which is the answer a sheet
 * wants.
 */
export const REGULAR_HEIGHT_FROM = 600;

/**
 * The screen gutter every VOLA screen has always used.
 *
 * 20pt is not a new decision — it is the value already hardcoded across the
 * screens, and `components/TrainingSummary.tsx` documented it as "the screen's
 * own gutters (20pt each side)". It is named here so that `gutter` can add the
 * safe-area inset to the same number the screens were already using, rather
 * than introducing a second opinion about what a gutter is.
 */
export const SCREEN_GUTTER = 20;

export function useLayoutCanvas(): LayoutCanvas {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  // Memoised so the returned object is reference-stable between renders.
  // Nothing today puts it in a dependency array — every caller reads scalars
  // off it — but an un-memoised literal is a trap for the first `useEffect`
  // or `useMemo` that does, and it would misfire on every render rather than
  // on a real canvas change. `useSafeAreaInsets` already returns a stable
  // object, so `insets` is a sound dependency.
  return useMemo(
    () => ({
      width,
      height,
      widthClass: width >= REGULAR_WIDTH_FROM ? 'regular' : 'compact',
      heightClass: height >= REGULAR_HEIGHT_FROM ? 'regular' : 'compact',
      landscape: width > height,
      insets,
      gutter: {
        left: SCREEN_GUTTER + insets.left,
        right: SCREEN_GUTTER + insets.right,
      },
    }),
    [width, height, insets],
  );
}
