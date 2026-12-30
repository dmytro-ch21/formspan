import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { AddToMeal } from '../../components/food/AddToMeal';
import type { Food } from '@/lib/nutrition';

const mockLog = jest.fn(async (_u: string, _e: object) => 'e1');
const mockSync = jest.fn();
jest.mock('@/lib/foodLog', () => ({ logFood: (u: string, e: object) => mockLog(u, e) }));
jest.mock('@/lib/sync', () => ({ request: (r: string) => mockSync(r) }));
jest.mock('@clerk/clerk-expo', () => ({ useAuth: () => ({ userId: 'me' }) }));
jest.mock('@/lib/AccentProvider', () => ({
  useAccent: () => ({ accent: '#0f0', on: '#000', ink: '#0f0' }),
}));

const bowl = {
  id: 'f1',
  kind: 'recipe',
  name: 'Oat bowl',
  serving_label: '1 bowl',
  kcal: 400,
  protein_g: 30,
  carb_g: 40,
  fat_g: 10,
} as Food;

const press = async (id: string) => {
  await act(async () => fireEvent.press(screen.getByTestId(id)));
};

beforeEach(() => {
  mockLog.mockClear();
  mockSync.mockClear();
  jest.useFakeTimers().setSystemTime(new Date(2026, 11, 30, 13, 0));
});
afterEach(() => jest.useRealTimers());

it('adds the chosen portions to the chosen meal today', async () => {
  await render(<AddToMeal food={bowl} testID="open" />);
  await press('open');
  // Offered for the time of day, and changeable.
  expect(screen.getByText('Add to Lunch today')).toBeTruthy();
  await press('add-to-meal-dinner');
  await press('add-to-meal-more');
  expect(screen.getByText('1.5 portions')).toBeTruthy();
  await press('add-to-meal-confirm');
  expect(mockLog.mock.calls[0][1]).toMatchObject({
    eaten_on: '2026-12-30',
    meal: 'dinner',
    name: 'Oat bowl',
    servings: 1.5,
    serving_label: '1 bowl',
    kcal: 600,
    protein_g: 45,
    source_food_id: 'f1',
  });
  expect(mockSync).toHaveBeenCalled();
  expect(screen.getByText('✓ Dinner')).toBeTruthy();
  expect(screen.queryByTestId('add-to-meal-confirm')).toBeNull();
});

it('never goes below half a portion, and cancel adds nothing', async () => {
  await render(<AddToMeal food={bowl} testID="open" />);
  await press('open');
  await press('add-to-meal-less');
  await press('add-to-meal-less');
  expect(screen.getByText('0.5 portions')).toBeTruthy();
  await press('add-to-meal-cancel');
  expect(mockLog).not.toHaveBeenCalled();
});

it('says so when the write fails, and stays open', async () => {
  mockLog.mockRejectedValueOnce(new Error('disk'));
  await render(<AddToMeal food={bowl} testID="open" />);
  await press('open');
  await press('add-to-meal-confirm');
  expect(screen.getByText('That could not be added. Try again.')).toBeTruthy();
  expect(screen.getByText('+ Add')).toBeTruthy();
});
