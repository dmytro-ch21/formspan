/** N593 — the recap story and the card that opens it. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';

import RecapScreen from '@/app/recap';
import { RecapEntry } from '@/components/recap/RecapEntry';
import type { Recap } from '@/lib/recapStore';

const recap: Recap = {
  year: 2026,
  from: '2026-08-03',
  to: '2026-12-27',
  edition: 'full',
  ridge: {
    shape: 'late_summit',
    weeks: [
      { start: '2026-08-03', bjj_min: 60, strength_min: 30, running_min: 0 },
      { start: '2026-08-10', bjj_min: 90, strength_min: 45, running_min: 20 },
    ],
    peak: { start: '2026-08-10', minutes: 155 },
  },
  totals: { sessions: 14 },
};

let mockStored: { recap: Recap | null; dismissed: boolean; fetchedAt: string | null };
const mockRefresh = jest.fn(async () => 'fresh' as 'fresh' | 'none' | 'failed');
const mockDismiss = jest.fn(async () => {});
jest.mock('@/lib/recapStore', () => ({
  recapYear: () => 2026,
  readShownRecap: async () => ({ ...mockStored, year: 2026 }),
  refreshShownRecap: () => mockRefresh(),
  dismissRecap: (...a: unknown[]) => mockDismiss(...(a as [])),
  countUnsyncedForRecap: async () => 2,
}));
// One function for every render, as the real hook gives.
const mockGetToken = async () => 'tok';
jest.mock('@/lib/useAuthToken', () => ({ useAuthToken: () => mockGetToken }));
jest.mock('@clerk/clerk-expo', () => ({ useAuth: () => ({ userId: 'a' }) }));
let mockUnits = { units: 'metric', unitsReady: true };
jest.mock('@/lib/useUnits', () => ({ useUnits: () => mockUnits }));
const mockShare = jest.fn(async (..._a: unknown[]) => ({ ok: true }) as unknown);
jest.mock('@/lib/shareCard', () => ({ shareCard: (...a: unknown[]) => mockShare(...a) }));
let mockPref: string | null = null;
let mockReadPref = async () => mockPref;
const mockWritePref = jest.fn(async (..._a: unknown[]) => {});
jest.mock('@/lib/prefs', () => ({
  PREF_RECAP_NUMBERS: 'recap_numbers',
  readPref: () => mockReadPref(),
  writePref: (...a: unknown[]) => mockWritePref(...a),
}));
const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ back: mockBack, push: mockPush }),
    useFocusEffect: (cb: () => void) => useEffect(cb, [cb]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const textScale = (fontScale: number) =>
  Dimensions.set({ window: { width: 390, height: 844, scale: 3, fontScale } });

beforeEach(() => {
  jest.clearAllMocks();
  mockStored = { recap, dismissed: false, fetchedAt: null };
  mockUnits = { units: 'metric', unitsReady: true };
  textScale(1);
  mockPref = null;
  mockReadPref = async () => mockPref;
});

it('walks forward and back, naming the mountain only at the end', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByText('2 weeks. One mountain. Yours.'));
  expect(screen.queryByText('The Late Summit')).toBeNull();

  await fireEvent.press(screen.getByTestId('recap-next'));
  expect(screen.getByText('Week of 10 August')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('recap-back'));
  expect(screen.getByText('2 weeks. One mountain. Yours.')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('recap-next'));
  await fireEvent.press(screen.getByTestId('recap-next'));
  expect(screen.getByText('The Late Summit')).toBeTruthy();
  expect(screen.getByTestId('recap-pending')).toHaveTextContent(
    "2 sessions from 2026 on this phone haven't synced yet.",
  );
  await fireEvent.press(screen.getByTestId('recap-done'));
  expect(mockBack).toHaveBeenCalled();
});

it('closes from any card', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await fireEvent.press(screen.getByTestId('recap-close'));
  expect(mockBack).toHaveBeenCalled();
});

it('says it needs a connection when nothing was ever loaded', async () => {
  mockStored = { recap: null, dismissed: false, fetchedAt: null };
  mockRefresh.mockResolvedValueOnce('failed');
  await render(<RecapScreen />);
  await waitFor(() => screen.getByText(/needs a connection/));
});

it('offers the way in only when there is a recap', async () => {
  mockStored = { recap: null, dismissed: false, fetchedAt: null };
  await render(<RecapEntry />);
  await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
  expect(screen.queryByTestId('recap-entry')).toBeNull();
});

it('opens the story, and a dismissal hides only Today’s card', async () => {
  await render(<RecapEntry dismissable />);
  await waitFor(() => screen.getByTestId('recap-entry'));
  await fireEvent.press(screen.getByTestId('recap-entry'));
  expect(mockPush).toHaveBeenCalledWith('/recap');
  await fireEvent.press(screen.getByTestId('recap-entry-dismiss'));
  expect(mockDismiss).toHaveBeenCalledWith('a', 2026);
  expect(screen.queryByTestId('recap-entry')).toBeNull();
});

it('goes on and back by where the card is tapped, a third and two thirds', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  const flex = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style).flex;
  expect([flex('recap-tap-back'), flex('recap-tap-next')]).toEqual([1, 2]);

  await fireEvent.press(screen.getByTestId('recap-tap-next'));
  expect(screen.getByText('Week of 10 August')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('recap-tap-back'));
  expect(screen.getByText('2 weeks. One mountain. Yours.')).toBeTruthy();
});

it('reads each card as one labelled element', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  expect(
    screen.getByLabelText('Your 2026. 2 weeks. One mountain. Yours. It has a name.'),
  ).toBeTruthy();
});

it('shows the kept recap when the server cannot be reached', async () => {
  mockRefresh.mockResolvedValueOnce('failed');
  await render(<RecapScreen />);
  await waitFor(() => screen.getByText('2 weeks. One mountain. Yours.'));
  expect(screen.queryByText(/needs a connection/)).toBeNull();
});

it('does not ask the server again within the hour', async () => {
  mockStored = { recap, dismissed: false, fetchedAt: new Date().toISOString() };
  await render(<RecapEntry />);
  await waitFor(() => screen.getByTestId('recap-entry'));
  expect(mockRefresh).not.toHaveBeenCalled();
});

const facts: Recap = {
  ...recap,
  mat: { minutes: 150, sessions: 6 },
  iron: {
    tonnage_kg: 5400,
    lift: { exercise: 'Back squat', from_kg: 100, to_kg: 125, session_id: 's' },
  },
  game: { technique: 'Knee cut pass', landed: 14, sessions: 9 },
  promotion: { belt: 'blue', stripes: 2, degree: 0, promoted_on: '2026-08-12' },
};
const hidden = { includeHiddenElements: true };
const next = () => fireEvent.press(screen.getByTestId('recap-next'));
// The drawings are hidden from a screen reader, so the queries have to ask.
// The story card only: the shared image draws the same things off-screen.
const inCard = () => within(screen.getByTestId('recap-card'));
const drawn = (id: string) => inCard().queryByTestId(id, hidden);
const fill = (sport: string) => drawn(`ridge-${sport}`)!.props.fill;

it('draws each fact card with its own sport lit on the small mountain', async () => {
  mockStored = { recap: facts, dismissed: false, fetchedAt: null };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
  expect(screen.getByText('2 h 30 min')).toBeTruthy();
  const matLit = [fill('bjj'), fill('strength')];
  expect(drawn('ridge-mark')).toBeNull();

  await next();
  expect(screen.getByText('Back squat')).toBeTruthy();
  expect(screen.getByText('5.4t lifted in 2026.')).toBeTruthy();
  const ironLit = [fill('bjj'), fill('strength')];
  // The sport that is not the card's is greyed the same way on both.
  expect(matLit[1]).toEqual(ironLit[0]);
  expect(matLit[0]).not.toEqual(matLit[1]);
  expect(ironLit[1]).not.toEqual(ironLit[0]);
  const height = (id: string) =>
    StyleSheet.flatten(inCard().getByTestId(id, hidden).props.style).height;
  // 100 of 125 kg on a 120 point block.
  expect([height('lift-from'), height('lift-added')]).toEqual([96, 24]);

  await next();
  expect(screen.getByText('Knee cut pass')).toBeTruthy();

  await next();
  expect(screen.getByText('Blue belt, 2 stripes')).toBeTruthy();
  expect(drawn('belt-blue')).toBeTruthy();
  expect(screen.getByText('12 August')).toBeTruthy();
  expect(drawn('ridge-mark')).toBeTruthy();
});

it('prints no weight before the athlete’s unit is known', async () => {
  mockStored = { recap: facts, dismissed: false, fetchedAt: null };
  mockUnits = { units: 'metric', unitsReady: false };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByText('Loading your year…'));
  expect(screen.queryByTestId('recap-next')).toBeNull();
});

it('keeps the mountain’s colours when the card’s sport is not on it', async () => {
  const lifting = {
    ...facts,
    mat: null,
    iron: null,
    game: null,
    ridge: {
      ...facts.ridge,
      weeks: facts.ridge.weeks.map((w) => ({ ...w, bjj_min: 0 })),
    },
  };
  mockStored = { recap: facts, dismissed: false, fetchedAt: null };
  const view = await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
  const greyed = fill('strength');
  await view.unmount();

  mockStored = { recap: lifting, dismissed: false, fetchedAt: null };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
  expect(screen.getByText('Blue belt, 2 stripes')).toBeTruthy();
  expect(fill('strength')).not.toEqual(greyed);
});

// What the shared image shows, which a screen reader never does.
const image = () => within(screen.getByTestId('recap-export', { includeHiddenElements: true }));
const imageTitle = () => image().getByTestId('recap-export-title', hidden).props.children;
const toPoster = async () => {
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
};

it('shares the card on screen as a story image, from any card', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-share'));
  expect(imageTitle()).toBe('2 weeks. One mountain. Yours.');
  await next();
  expect(imageTitle()).toBe('Week of 10 August');

  await fireEvent.press(screen.getByTestId('recap-share'));
  await waitFor(() => expect(mockShare).toHaveBeenCalled());
  const [ref, options] = mockShare.mock.calls[0] as [{ current: unknown }, object];
  expect(ref.current).toBeTruthy();
  expect(options).toEqual({ height: 1920, dialogTitle: 'Share your year' });
  expect(screen.queryByTestId('recap-numbers')).toBeNull();
});

it('hides the numbers in both the card and the image, and remembers it', async () => {
  await render(<RecapScreen />);
  await toPoster();
  expect(inCard().getByText('sessions')).toBeTruthy();
  expect(image().getByText('sessions', hidden)).toBeTruthy();

  await fireEvent.press(screen.getByTestId('recap-numbers'));
  expect(inCard().queryByText('sessions')).toBeNull();
  expect(image().queryByText('sessions', hidden)).toBeNull();
  expect(mockWritePref).toHaveBeenCalledWith('a', 'recap_numbers', '0');
});

it('starts with the numbers off when they were turned off before', async () => {
  mockPref = '0';
  await render(<RecapScreen />);
  await toPoster();
  expect(inCard().queryByText('sessions')).toBeNull();
  expect(screen.getByTestId('recap-numbers').props.accessibilityState.checked).toBe(false);
});

it('says why an image could not be made, and stays quiet on a dismissal', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-share'));
  mockShare.mockResolvedValueOnce({ ok: false, reason: 'failed', message: 'dismissed' });
  await fireEvent.press(screen.getByTestId('recap-share'));
  expect(screen.queryByTestId('recap-share-error')).toBeNull();

  mockShare.mockResolvedValueOnce({ ok: false, reason: 'capture', message: 'No image.' });
  await fireEvent.press(screen.getByTestId('recap-share'));
  await waitFor(() => screen.getByText('No image.'));
  await next();
  expect(screen.queryByTestId('recap-share-error')).toBeNull();
});

it('leaves room above the biggest week for the whole of its dot', async () => {
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  const view = inCard().getByTestId('ridge-svg', hidden).props;
  const dot = drawn('ridge-mark')!.props;
  expect(Number(dot.cy) - Number(dot.r)).toBeGreaterThanOrEqual(view.minY);
  // Half a column from the edge in a full year is less than the dot's radius.
  expect(180 / 52 - Number(dot.r)).toBeGreaterThanOrEqual(view.minX);
});

it.each([
  ['is still being read', () => new Promise<string | null>(() => {})],
  ['cannot be read', () => Promise.reject(new Error('disk'))],
])('never shows numbers it may have been told to hide while the choice %s', async (_, read) => {
  mockReadPref = read as () => Promise<string | null>;
  await render(<RecapScreen />);
  await toPoster();
  await fireEvent.press(screen.getByTestId('recap-share'));
  const shared = mockShare.mock.calls.length > 0;
  // Either nothing was shared yet, or what was shared has no numbers.
  expect(shared && image().queryByText('sessions', hidden) !== null).toBe(false);
});

it('keeps every word of every image in the safe area, at a fixed size', async () => {
  mockStored = { recap: facts, dismissed: false, fetchedAt: null };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  for (;;) {
    const safe = StyleSheet.flatten(image().getByTestId('recap-export-safe', hidden).props.style);
    expect([safe.top, safe.top + safe.height]).toEqual([96, 510]);
    for (const text of image().getAllByText(/\S/, hidden)) {
      expect(text.props.allowFontScaling).toBe(false);
    }
    if (!screen.queryByTestId('recap-next')) break;
    await next();
  }
});

it('says nothing about numbers that are switched off', async () => {
  mockPref = '0';
  await render(<RecapScreen />);
  await toPoster();
  expect(inCard().getByLabelText(/Your mountain/).props.accessibilityLabel).toMatch(/2026\.$/);
  expect(inCard().getByLabelText(/Your mountain/).props.accessibilityLabel).not.toContain('..');
  expect(inCard().getByLabelText(/Your mountain/).props.accessibilityLabel).not.toContain('. .');
});

it.each([1, 2, 3, 4])('lays out %i earned badges, on screen and in the image', async (n) => {
  const kinds = ['first_landing', 'drilled_landed', 'new_peak', 'light_week'].slice(0, n);
  mockStored = {
    recap: { ...recap, badges: kinds.map((kind) => ({ kind, achieved_on: '2026-09-01' })) },
    dismissed: false,
    fetchedAt: null,
  };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
  const widths = kinds.map((kind) => drawn(`badge-${kind}`)!.props.width);
  expect(new Set(widths).size).toBe(1);
  expect(widths).toHaveLength(n);
  expect(widths[0]).toBe([168, 92, 88, 88][n - 1]);
  // One and two are full width, three and four a grid.
  const cell = inCard().getByTestId(`cell-of-badge-${kinds[0]}`, hidden);
  expect(StyleSheet.flatten(cell.props.style).width).toBe(n > 2 ? '50%' : '100%');
  for (const kind of kinds) expect(image().getByTestId(`badge-${kind}`, hidden)).toBeTruthy();
  for (const text of image().getAllByText(/\S/, hidden)) {
    expect(text.props.allowFontScaling).toBe(false);
  }
  // Nothing hints at the ones not earned.
  expect(screen.queryAllByTestId(/^badge-/, hidden)).toHaveLength(2 * n);
});

it('puts badges in one column with large text, so names are not split', async () => {
  textScale(2);
  mockStored = {
    recap: {
      ...recap,
      badges: ['first_landing', 'drilled_landed', 'new_peak', 'light_week'].map((kind) => ({
        kind,
        achieved_on: '2026-09-01',
      })),
    },
    dismissed: false,
    fetchedAt: null,
  };
  await render(<RecapScreen />);
  await waitFor(() => screen.getByTestId('recap-next'));
  await next();
  await next();
  const width = (within_: ReturnType<typeof inCard>) =>
    StyleSheet.flatten(within_.getByTestId('cell-of-badge-new_peak', hidden).props.style).width;
  expect(width(inCard())).toBe('100%');
  // The image ignores the phone's text size, so it stays a grid.
  expect(width(image())).toBe('50%');
});
