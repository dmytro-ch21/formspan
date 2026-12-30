import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import SharedFoodsScreen from '../../app/food/saved/shared';
import type { Food } from '@/lib/nutrition';
import { SHARED_FOODS_PAGE_SIZE } from '@/lib/savedFoodsSort';

/**
 * N587 (#1304) — "Shared with you": pages with Show more, and never passes an
 * unfetched or exhausted list off as the other thing.
 */
jest.setTimeout(30_000);

const mockUseEffect = useEffect;

const mockShared = jest.fn();
jest.mock('@/lib/foodLog', () => ({ sharedFoods: (...a: unknown[]) => mockShared(...a) }));

const mockReadPref = jest.fn();
jest.mock('@/lib/prefs', () => ({
  ...jest.requireActual('@/lib/prefs'),
  readPref: (...a: unknown[]) => mockReadPref(...a),
}));

let mockSync = { syncing: false, lastSyncAt: null as number | null };
const mockRequest = jest.fn();
jest.mock('@/lib/sync', () => ({
  request: (...a: unknown[]) => mockRequest(...a),
  syncNow: jest.fn(async () => {}),
  useSyncState: () => mockSync,
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  __esModule: true,
  useFocusEffect: (cb: () => void) => mockUseEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush }),
  Stack: { Screen: () => null },
}));

function food(n: number, over: Partial<Food> = {}): Food {
  return {
    id: `f${n}`,
    kind: 'food',
    name: `Food ${n}`,
    brand: '',
    serving_label: '100 g',
    serving_grams: 100,
    kcal: 100,
    protein_g: 10,
    carb_g: 10,
    fat_g: 2,
    fibre_g: null,
    saturated_fat_g: null,
    sugar_g: null,
    added_sugar_g: null,
    sodium_mg: null,
    cholesterol_mg: null,
    source: 'user',
    yield_servings: null,
    items: [],
    shared_by: 'ana',
    shared_at: '2026-09-05T10:00:00Z',
    ...over,
  };
}

/** The store's contract: the first `shown` rows, and how many there are. */
function holding(foods: Food[]) {
  mockShared.mockImplementation(async (_u: string, shown: number) => ({
    foods: foods.slice(0, shown),
    total: foods.length,
  }));
}

beforeEach(() => {
  mockShared.mockReset();
  mockReadPref.mockReset().mockResolvedValue('2026-09-06T00:00:00Z');
  mockRequest.mockReset();
  mockPush.mockReset();
  mockSync = { syncing: false, lastSyncAt: null };
});

const rows = () => screen.queryAllByTestId(/^shared-foods-row-/);

it('shows one page, then more on demand, and says when that is all of them', async () => {
  const total = SHARED_FOODS_PAGE_SIZE + 3;
  holding(Array.from({ length: total }, (_, i) => food(i)));
  await render(<SharedFoodsScreen />);

  await waitFor(() => expect(rows()).toHaveLength(SHARED_FOODS_PAGE_SIZE));
  expect(screen.getByText(`Showing ${SHARED_FOODS_PAGE_SIZE} of ${total}`)).toBeTruthy();
  expect(screen.queryByTestId('shared-foods-end')).toBeNull();

  await fireEvent.press(screen.getByTestId('shared-foods-more'));
  await waitFor(() => expect(rows()).toHaveLength(total));
  expect(screen.getByText(`That is all ${total} foods shared with you.`)).toBeTruthy();
  expect(screen.queryByTestId('shared-foods-more')).toBeNull();
});

it('keeps the pages already open when a sync reloads the list', async () => {
  holding(Array.from({ length: SHARED_FOODS_PAGE_SIZE + 3 }, (_, i) => food(i)));
  const view = await render(<SharedFoodsScreen />);
  await waitFor(() => expect(rows()).toHaveLength(SHARED_FOODS_PAGE_SIZE));
  await fireEvent.press(screen.getByTestId('shared-foods-more'));
  await waitFor(() => expect(rows()).toHaveLength(SHARED_FOODS_PAGE_SIZE + 3));

  // The sync brought a new share down.
  holding(Array.from({ length: SHARED_FOODS_PAGE_SIZE + 4 }, (_, i) => food(i)));
  mockSync = { syncing: false, lastSyncAt: 1 };
  await view.rerender(<SharedFoodsScreen />);
  await waitFor(() => expect(rows()).toHaveLength(SHARED_FOODS_PAGE_SIZE + 4));
});

it('says who sent each one and when, and asks for a fresh pull', async () => {
  holding([food(1)]);
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByText(/^from @ana · /)).toBeTruthy());
  expect(screen.getByText('That is the only food shared with you.')).toBeTruthy();
  expect(mockRequest).toHaveBeenCalled();
});

it('opens a recipe in the recipe editor and a food in the food editor', async () => {
  holding([food(1, { kind: 'recipe' }), food(2)]);
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(rows()).toHaveLength(2));
  await fireEvent.press(screen.getByTestId('shared-foods-row-f1'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/food/recipe/[id]', params: { id: 'f1' } });
  await fireEvent.press(screen.getByTestId('shared-foods-row-f2'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/food/saved/[id]', params: { id: 'f2' } });
});

it('says nothing has been shared only once the list has been pulled whole', async () => {
  holding([]);
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByTestId('shared-foods-empty')).toBeTruthy());
  expect(screen.queryByTestId('shared-foods-unchecked')).toBeNull();
});

it('does not call an unfetched list empty', async () => {
  mockReadPref.mockResolvedValue(null);
  holding([]);
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByTestId('shared-foods-unchecked')).toBeTruthy());
  expect(screen.queryByTestId('shared-foods-empty')).toBeNull();
});

it('does not call a possibly partial list all of them', async () => {
  mockReadPref.mockResolvedValue(null);
  holding([food(1)]);
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByText(/all this phone has so far/)).toBeTruthy());
  expect(screen.queryByText(/only food shared with you/)).toBeNull();
});

it('reports a failed read as an error, not as an empty list', async () => {
  mockShared.mockRejectedValue(new Error('disk is unhappy'));
  await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByTestId('shared-foods-error')).toBeTruthy());
  expect(screen.queryByTestId('shared-foods-empty')).toBeNull();
});

// The pref is from an earlier pull. While one is running (the one an accept
// asked for), neither claim is true yet.
it('claims neither empty nor complete while a sync is running', async () => {
  mockSync = { syncing: true, lastSyncAt: null };
  holding([]);
  const view = await render(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByTestId('shared-foods-checking')).toBeTruthy());
  expect(screen.queryByTestId('shared-foods-empty')).toBeNull();

  holding([food(1)]);
  mockSync = { syncing: true, lastSyncAt: 1 };
  await view.rerender(<SharedFoodsScreen />);
  await waitFor(() => expect(screen.getByText('Checking for more…')).toBeTruthy());
  expect(screen.queryByText(/only food shared with you/)).toBeNull();
});

jest.mock('@/components/food/AddToMeal', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    AddToMeal: ({ food, testID }: { food: { id: string }; testID?: string }) => (
      <Text testID={testID}>{`add ${food.id}`}</Text>
    ),
  };
});

it('offers to add each shared food to a meal', async () => {
  mockShared.mockResolvedValue({ foods: [food(1), food(2)], total: 2, pulled: true });
  await render(<SharedFoodsScreen />);
  await act(async () => {});
  expect(screen.getByTestId(`shared-foods-add-${food(1).id}`)).toBeTruthy();
  expect(screen.getByTestId(`shared-foods-add-${food(2).id}`)).toBeTruthy();
});
