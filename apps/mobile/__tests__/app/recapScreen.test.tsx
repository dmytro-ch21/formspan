/** N593 — the recap story and the card that opens it. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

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
  readRecap: async () => mockStored,
  refreshRecap: () => mockRefresh(),
  dismissRecap: (...a: unknown[]) => mockDismiss(...(a as [])),
  countUnsyncedForRecap: async () => 2,
}));
// One function for every render, as the real hook gives.
const mockGetToken = async () => 'tok';
jest.mock('@/lib/useAuthToken', () => ({ useAuthToken: () => mockGetToken }));
jest.mock('@clerk/clerk-expo', () => ({ useAuth: () => ({ userId: 'a' }) }));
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

beforeEach(() => {
  jest.clearAllMocks();
  mockStored = { recap, dismissed: false, fetchedAt: null };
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
