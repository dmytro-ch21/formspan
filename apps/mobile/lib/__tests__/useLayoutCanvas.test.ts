/**
 * N584 (#1278) — the adaptive-layout foundation for Apple's foldable iPhone.
 *
 * Two properties are what this hook is actually for, and both are things a
 * reading of the code cannot establish:
 *
 *   1. **The class FLIPS when the window changes size.** A hook that returned a
 *      correct class once and never again would satisfy every static read of
 *      the file and fail at the only moment that matters — the fold. So the
 *      tests below re-render with a new window rather than asserting against a
 *      single fixed one, and the pair of assertions on either side of the
 *      change is the test; either alone would pass against a frozen value.
 *
 *   2. **`gutter` adds the LEFT and RIGHT insets independently.** The device
 *      reserves its vertical bar on whichever side the camera is on, so an
 *      implementation that handled one side, or that used one value for both,
 *      is wrong on half the poses. Both sides are therefore driven to
 *      *different* non-zero values here: a symmetric fixture cannot tell a
 *      correct implementation from one that reads `insets.left` twice.
 *
 * The repo-wide `react-native-safe-area-context` mock in `jest.setup.js` pins
 * insets to a single value, which is right for the screen tests it exists for
 * and useless here — this file replaces it so the insets can be driven.
 */

import { renderHook } from '@testing-library/react-native';
import {
  REGULAR_WIDTH_FROM,
  SCREEN_GUTTER,
  useLayoutCanvas,
  type LayoutCanvas,
} from '../useLayoutCanvas';

let mockWindowSize = { width: 390, height: 844 };
let mockSafeAreaInsets = { top: 47, bottom: 34, left: 0, right: 0 };

// The deep module path, not `react-native` itself — the repo's established
// convention for this (see `healthConnectReads.test.ts` and `tabDefault.test.ts`
// doing the same for `Platform` and `BackHandler`). Spreading
// `jest.requireActual('react-native')` instead walks the whole module graph
// eagerly and dies in `expo-modules-core` trying to reach a native module, which
// is a failure about the mock rather than about the hook. `index.js` reaches
// this file through a lazy getter, so mocking it here covers the re-export too.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindowSize,
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => mockSafeAreaInsets,
}));


/** Reset to a plain portrait phone between tests, so none leaks into the next. */
beforeEach(() => {
  mockWindowSize = { width: 390, height: 844 };
  mockSafeAreaInsets = { top: 47, bottom: 34, left: 0, right: 0 };
});

async function canvasAt(
  size: { width: number; height: number },
  insets?: Partial<typeof mockSafeAreaInsets>,
): Promise<LayoutCanvas> {
  mockWindowSize = size;
  if (insets) mockSafeAreaInsets = { ...mockSafeAreaInsets, ...insets };
  const rendered = await renderHook(() => useLayoutCanvas());
  return rendered.result.current as LayoutCanvas;
}

describe('the width class tracks the window rather than being decided once', () => {
  it('flips compact -> regular when the window grows under a mounted hook', async () => {
    // The fold, as the hook experiences it: one mounted component, two window
    // sizes. Asserting only the second value would pass against an
    // implementation that read the window once at mount.
    const { result, rerender } = await renderHook(() => useLayoutCanvas());
    expect(result.current.widthClass).toBe('compact');
    expect(result.current.width).toBe(390);

    mockWindowSize = { width: 669, height: 951 };
    await rerender({});

    expect(result.current.widthClass).toBe('regular');
    expect(result.current.width).toBe(669);
  });

  it('flips regular -> compact again when the window shrinks', async () => {
    // Folding shut is not merely the first test run backwards: a hook that
    // latched `regular` on first sight of a wide window would pass that one and
    // fail this one.
    mockWindowSize = { width: 669, height: 951 };
    const { result, rerender } = await renderHook(() => useLayoutCanvas());
    expect(result.current.widthClass).toBe('regular');

    mockWindowSize = { width: 466, height: 678 };
    await rerender({});

    expect(result.current.widthClass).toBe('compact');
  });

  it('puts the threshold above every shipping iPhone, so no current device changes class', async () => {
    // The 16 Pro Max at 440pt is the widest portrait iPhone this app runs on,
    // and the whole safety argument for adding this hook is that it reclassifies
    // nothing already in use. That argument is only as good as this assertion.
    expect(REGULAR_WIDTH_FROM).toBeGreaterThan(440);
    expect((await canvasAt({ width: 440, height: 956 })).widthClass).toBe('compact');
  });

  it('treats the threshold itself as regular, so the boundary is not a gap', async () => {
    expect((await canvasAt({ width: REGULAR_WIDTH_FROM, height: 900 })).widthClass).toBe('regular');
    expect((await canvasAt({ width: REGULAR_WIDTH_FROM - 1, height: 900 })).widthClass).toBe('compact');
  });
});

describe('landscape is measured, not inferred from the width class', () => {
  it('is true only when the window is strictly wider than it is tall', async () => {
    expect((await canvasAt({ width: 956, height: 440 })).landscape).toBe(true);
    expect((await canvasAt({ width: 390, height: 844 })).landscape).toBe(false);
  });

  it('is not a proxy for an open device: a wide window can be compact', async () => {
    // A rotated cover display is landscape AND compact. Collapsing the two
    // would make every "is it open?" question answer wrongly in that pose.
    const rotatedCover = await canvasAt({ width: 540, height: 466 });
    expect(rotatedCover.landscape).toBe(true);
    expect(rotatedCover.widthClass).toBe('compact');
  });

  it('calls a square window portrait rather than landscape', async () => {
    expect((await canvasAt({ width: 700, height: 700 })).landscape).toBe(false);
  });
});

describe('gutter folds the horizontal safe-area inset into the screen padding', () => {
  it('is exactly the plain gutter when nothing is reserved horizontally', async () => {
    // Every current device in portrait. This is the assertion that says adding
    // the hook moves nothing on hardware anyone is holding today.
    const canvas = await canvasAt({ width: 390, height: 844 }, { left: 0, right: 0 });
    expect(canvas.gutter).toEqual({ left: SCREEN_GUTTER, right: SCREEN_GUTTER });
  });

  it('adds each side independently, so a one-sided reservation stays one-sided', async () => {
    // Deliberately asymmetric and deliberately different numbers: a symmetric
    // fixture cannot distinguish adding `insets.left` to both sides from adding
    // the correct inset to each, and the device reserves exactly one side.
    const canvas = await canvasAt({ width: 669, height: 951 }, { left: 84, right: 12 });
    expect(canvas.gutter).toEqual({ left: SCREEN_GUTTER + 84, right: SCREEN_GUTTER + 12 });
  });

  it('handles the reservation landing on the other side', async () => {
    // Which side the bar takes follows the camera, not the writing direction,
    // so the mirror case is a real pose and not a contrivance.
    const canvas = await canvasAt({ width: 669, height: 951 }, { left: 0, right: 84 });
    expect(canvas.gutter).toEqual({ left: SCREEN_GUTTER, right: SCREEN_GUTTER + 84 });
  });

  it('recomputes when the inset changes under a mounted hook', async () => {
    // Rotating or folding changes the inset without necessarily changing the
    // width class, so the gutter has to follow the inset in its own right.
    const { result, rerender } = await renderHook(() => useLayoutCanvas());
    expect(result.current.gutter.right).toBe(SCREEN_GUTTER);

    mockSafeAreaInsets = { ...mockSafeAreaInsets, right: 84 };
    await rerender({});

    expect(result.current.gutter.right).toBe(SCREEN_GUTTER + 84);
  });

  it('still exposes the raw insets for callers that need one edge', async () => {
    const canvas = await canvasAt({ width: 390, height: 844 }, { left: 5, right: 84 });
    expect(canvas.insets).toEqual({ top: 47, bottom: 34, left: 5, right: 84 });
  });
});
