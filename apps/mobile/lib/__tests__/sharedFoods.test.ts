/**
 * N587 (#1304) — every food shared with the athlete, a page at a time, on a
 * phone that holds ALL of them.
 *
 * Against real SQLite, because both claims are about what a query and a DELETE
 * actually do.
 */

import { forgetSavedFoodsPulled, localFoods, sharedFoods, syncFood } from '../foodLog';
import type { Food } from '../nutrition';
import { PREF_FOODS_PULLED_AT, readPref } from '../prefs';
import { SHARED_FOODS_PAGE_SIZE } from '../savedFoodsSort';
import { migratedFixture, type FixtureDb } from './support/sqlite';

const USER = 'receiver';

let mockFixture: FixtureDb;

jest.mock('../db', () => {
  const real = jest.requireActual('../db');
  return { ...real, getDb: async () => mockFixture };
});
jest.mock('expo-crypto', () => ({ randomUUID: () => 'uuid' }));

const mockApi = jest.fn();
jest.mock('../apiRequest', () => ({ apiRequest: (...a: unknown[]) => mockApi(...a) }));

const token = async () => 'tok';

const pad = (n: number) => String(n).padStart(4, '0');

function serverFood(n: number, over: Partial<Food> = {}): Food {
  return {
    id: `f${pad(n)}`,
    kind: 'food',
    name: `Food ${pad(n)}`,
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
    shared_by: null,
    shared_at: null,
    created_at: '2026-09-01T10:00:00Z',
    ...over,
  };
}

const sharedAt = (n: number, over: Partial<Food> = {}) =>
  serverFood(n, { shared_by: 'ana', shared_at: '2026-09-05T10:00:00Z', ...over });

/** The server's saved list, in its own (name) order. */
let serverFoods: Food[] = [];
/** `paged` is the N587 server; `legacy` ignores `cursor` and sends no `next_cursor`. */
let serverKind: 'paged' | 'legacy';
/** Fail the request for this page (1-based), or never. */
let failPage: number | null;

beforeEach(async () => {
  serverFoods = [];
  serverKind = 'paged';
  failPage = null;
  let page = 0;
  mockFixture = await migratedFixture();
  mockApi.mockReset().mockImplementation(async (_t: unknown, url: string) => {
    if (!url.startsWith('/nutrition/foods?')) {
      return url.startsWith('/nutrition/entries') ? { entries: [] } : {};
    }
    const q = new URLSearchParams(url.split('?')[1]);
    // The real default and cap, so a pull that forgets `limit` or the cursor
    // is cut off here as it was in production.
    const limit = Math.min(Number(q.get('limit') ?? 50), 200);
    page += 1;
    if (page === failPage) throw new Error('connection dropped');
    if (serverKind === 'legacy') return { foods: serverFoods.slice(0, limit) };
    const from = Number(q.get('cursor') ?? 0);
    const to = from + limit;
    return {
      foods: serverFoods.slice(from, to),
      next_cursor: to < serverFoods.length ? String(to) : null,
    };
  });
});

const cached = async () => (await localFoods(USER)).map((f) => f.id);
const pulled = () => readPref(USER, PREF_FOODS_PULLED_AT);

describe('the pull holds every saved food, not the first page of them', () => {
  it('caches a shared food whose name sorts past the first pages', async () => {
    serverFoods = Array.from({ length: 450 }, (_, i) => serverFood(i));
    serverFoods.push(sharedAt(999));
    await syncFood(USER, token);

    expect(await cached()).toHaveLength(451);
    expect((await sharedFoods(USER, 20)).foods.map((f) => f.id)).toEqual(['f0999']);
    expect(await pulled()).not.toBeNull();
  });

  it('still drops a row the server no longer has, once it has seen the whole list', async () => {
    serverFoods = [serverFood(1), serverFood(2)];
    await syncFood(USER, token);
    serverFoods = [serverFood(1)];
    await syncFood(USER, token);
    expect(await cached()).toEqual(['f0001']);
  });

  it('deletes nothing when a later page fails', async () => {
    serverFoods = Array.from({ length: 250 }, (_, i) => serverFood(i));
    await syncFood(USER, token);
    failPage = 4; // two pages a pull: this is the second pull's second page
    await syncFood(USER, token);
    expect(await cached()).toHaveLength(250);
  });

  it('deletes nothing on an older server’s full page, and does not claim completeness', async () => {
    serverFoods = Array.from({ length: 250 }, (_, i) => serverFood(i));
    await syncFood(USER, token);
    await mockFixture.runAsync('DELETE FROM prefs');
    serverKind = 'legacy';
    await syncFood(USER, token);
    expect(await cached()).toHaveLength(250);
    expect(await pulled()).toBeNull();
  });

  it('takes a short page from an older server as the whole list', async () => {
    serverKind = 'legacy';
    serverFoods = [serverFood(1), serverFood(2)];
    await syncFood(USER, token);
    serverFoods = [serverFood(1)];
    await syncFood(USER, token);
    expect(await cached()).toEqual(['f0001']);
    expect(await pulled()).not.toBeNull();
  });
});

it('stops calling the list complete once something new is known to be waiting', async () => {
  serverFoods = [serverFood(1)];
  await syncFood(USER, token);
  expect(await pulled()).not.toBeNull();
  await forgetSavedFoodsPulled(USER);
  expect(await pulled()).toBeNull();
  await syncFood(USER, token);
  expect(await pulled()).not.toBeNull();
});

it('does not let a pull that was already under way call the list complete', async () => {
  serverFoods = [serverFood(1)];
  const answer = mockApi.getMockImplementation()!;
  mockApi.mockImplementation(async (t: unknown, url: string) => {
    // Accepted while the list was being read.
    if (url.startsWith('/nutrition/foods?')) await forgetSavedFoodsPulled(USER);
    return answer(t, url);
  });
  await syncFood(USER, token);
  expect(await cached()).toEqual(['f0001']);
  expect(await pulled()).toBeNull();
});

describe('sharedFoods', () => {
  it('pages without dropping or repeating a row at any boundary', async () => {
    // Two and a half pages, and the ties that make a boundary ambiguous: every
    // row in a run of five has the same second AND the same name, so only the
    // tiebreaks order them. Plus the athlete's own food, which is not shared.
    const total = SHARED_FOODS_PAGE_SIZE * 2 + 7;
    serverFoods = Array.from({ length: total }, (_, i) =>
      sharedAt(i, {
        name: `Bowl ${Math.floor(i / 5)}`,
        shared_at: `2026-09-05T10:00:${String(Math.floor(i / 5)).padStart(2, '0')}Z`,
      }),
    );
    serverFoods.push(serverFood(500));
    await syncFood(USER, token);

    const everything = (await sharedFoods(USER, 1000)).foods.map((f) => f.id);
    expect(new Set(everything).size).toBe(total);
    expect(everything).not.toContain('f0500');

    let shown = SHARED_FOODS_PAGE_SIZE;
    for (let page = 1; page <= 3; page++) {
      const got = await sharedFoods(USER, shown);
      // Each page is exactly the front of the whole list: nothing skipped,
      // nothing repeated, nothing reordered by asking for more.
      expect(got.foods.map((f) => f.id)).toEqual(everything.slice(0, shown));
      expect(got.foods).toHaveLength(Math.min(shown, total));
      expect(got.total).toBe(total);
      shown += SHARED_FOODS_PAGE_SIZE;
    }
  });

  it('puts the newest share first, down to the fraction of a second', async () => {
    serverFoods = [
      sharedAt(1, { shared_at: '2026-09-05T10:00:00.100000Z' }),
      sharedAt(2, { shared_at: '2026-09-05T10:00:00.900000Z' }),
      sharedAt(3, { shared_at: '2026-01-01T10:00:00Z' }),
    ];
    await syncFood(USER, token);
    expect((await sharedFoods(USER, 20)).foods.map((f) => f.id)).toEqual(['f0002', 'f0001', 'f0003']);
  });

  it('shows only the signed-in athlete’s, and leaves out a deleted one', async () => {
    serverFoods = [sharedAt(1), sharedAt(2)];
    await syncFood(USER, token);
    expect((await sharedFoods('somebody-else', 20)).total).toBe(0);

    await mockFixture.runAsync(`UPDATE foods SET deleted_at = '2026-09-06' WHERE id = 'f0001'`);
    const got = await sharedFoods(USER, 20);
    expect(got.foods.map((f) => f.id)).toEqual(['f0002']);
    expect(got.total).toBe(1);
  });
});
