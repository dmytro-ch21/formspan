/**
 * N593 — the recap read cache, against real SQLite: what survives a dead spot,
 * what a "no recap" answer clears, and whose row it is.
 */
import { ApiError } from '../apiError';
import {
  countUnsyncedForRecap,
  dismissRecap,
  readRecap,
  readShownRecap,
  recapYear,
  refreshRecap,
  refreshShownRecap,
  type Recap,
} from '../recapStore';
import { migratedFixture, type FixtureDb } from './support/sqlite';

let mockFixture: FixtureDb;

jest.mock('../db', () => {
  const real = jest.requireActual('../db');
  return { ...real, getDb: async () => mockFixture };
});

const mockApi = jest.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve(null));
jest.mock('../apiRequest', () => ({ apiRequest: (...a: unknown[]) => mockApi(...a) }));

const getToken = () => Promise.resolve('tok');
const recap: Recap = {
  year: 2026,
  from: '2026-08-03',
  to: '2026-12-27',
  edition: 'full',
  ridge: {
    shape: 'late_summit',
    weeks: [{ start: '2026-08-03', bjj_min: 60, strength_min: 0, running_min: 0 }],
    peak: { start: '2026-08-03', minutes: 60 },
  },
  totals: { sessions: 12 },
};
const refresh = (user = 'a') => refreshRecap(user, 2026, 'Europe/Berlin', getToken);

beforeEach(async () => {
  mockFixture = await migratedFixture();
  mockApi.mockReset();
});

it('asks for the finished year in the athlete’s zone', async () => {
  mockApi.mockResolvedValue(recap);
  await refresh();
  expect(mockApi.mock.calls[0][1]).toBe('/recaps/2026?tz=Europe%2FBerlin');
  expect(recapYear(new Date(2027, 0, 1))).toBe(2026);
});

it('keeps the recap for when there is no signal', async () => {
  mockApi.mockResolvedValue(recap);
  expect(await refresh()).toBe('fresh');
  mockApi.mockRejectedValue(new TypeError('Network request failed'));
  expect(await refresh()).toBe('failed');
  expect((await readRecap('a', 2026)).recap).toEqual(recap);
});

it('forgets the recap when the server says there is none', async () => {
  mockApi.mockResolvedValue(recap);
  await refresh();
  mockApi.mockRejectedValue(new ApiError('no recap', 'not_found', 404));
  expect(await refresh()).toBe('none');
  expect((await readRecap('a', 2026)).recap).toBeNull();
});

it('shows one athlete nothing of another’s', async () => {
  mockApi.mockResolvedValue(recap);
  await refresh('a');
  expect(await readRecap('b', 2026)).toEqual({ recap: null, dismissed: false, fetchedAt: null });
});

it('keeps a dismissal through later answers', async () => {
  mockApi.mockResolvedValue(recap);
  await refresh();
  await dismissRecap('a', 2026);
  await refresh();
  expect((await readRecap('a', 2026)).dismissed).toBe(true);
});

it('does not store a payload it cannot draw', async () => {
  mockApi.mockResolvedValue({ year: 2026 });
  expect(await refresh()).toBe('failed');
  expect((await readRecap('a', 2026)).recap).toBeNull();
});

it('keeps the recap when something else answers 404', async () => {
  mockApi.mockResolvedValue(recap);
  await refresh();
  mockApi.mockRejectedValue(new ApiError('Application not found', 'unknown', 404));
  expect(await refresh()).toBe('failed');
  expect((await readRecap('a', 2026)).recap).toEqual(recap);
});

it('counts only the sessions this recap could be missing', async () => {
  const add = (id: string, over: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id,
      user_id: 'a',
      sport: 'bjj',
      name: 'x',
      started_at: '2026-06-01T10:00:00.000Z',
      ended_at: '2026-06-01T11:00:00.000Z',
      dirty: 1,
      updated_at: '2026-06-01T11:00:00.000Z',
      deleted_at: null,
      ...over,
    };
    const keys = Object.keys(row);
    mockFixture.raw
      .prepare(
        `INSERT INTO local_sessions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      )
      .run(...(Object.values(row) as string[]));
  };
  add('counted');
  add('synced', { dirty: 0 });
  add('deleted', { deleted_at: '2026-06-02T00:00:00.000Z' });
  add('unfinished', { ended_at: null });
  add('next-year', { started_at: '2027-01-05T10:00:00.000Z' });
  add('another-athlete', { user_id: 'b' });
  add('not-a-recap-sport', { sport: 'mobility' });
  expect(await countUnsyncedForRecap('a', 2026)).toBe(1);
});

describe('a year opened before it ends', () => {
  const december = new Date(2026, 11, 20);
  const notFound = () => Promise.reject(new ApiError('no recap', 'not_found', 404));
  const shown = () => readShownRecap('a', december);
  const ask = () => refreshShownRecap('a', 'Europe/Berlin', getToken, december);

  it('shows this year when the server has it, without asking for last year', async () => {
    mockApi.mockResolvedValue(recap);
    expect(await ask()).toBe('fresh');
    expect(mockApi).toHaveBeenCalledTimes(1);
    expect(await shown()).toMatchObject({ year: 2026, recap });
  });

  it('falls back to the finished year, and drops this one once it is closed again', async () => {
    mockApi.mockResolvedValue(recap);
    await ask();
    const last = { ...recap, year: 2025 };
    mockApi.mockImplementation((...a: unknown[]) =>
      String(a[1]).startsWith('/recaps/2026') ? notFound() : Promise.resolve(last),
    );
    await ask();
    expect(await shown()).toMatchObject({ year: 2025, recap: last });
  });

  it('still asks for the finished year when this year’s request fails', async () => {
    mockApi.mockImplementation((...a: unknown[]) =>
      String(a[1]).startsWith('/recaps/2026') ? Promise.reject(new Error('500')) : Promise.resolve({ ...recap, year: 2025 }),
    );
    expect(await ask()).toBe('fresh');
    expect(await shown()).toMatchObject({ year: 2025 });
  });

  // Waving away the December preview must not hide January's announcement.
  it('announces the finished year again after an early dismissal', async () => {
    mockApi.mockResolvedValue(recap);
    await ask();
    await dismissRecap('a', 2026, december);
    expect((await shown()).dismissed).toBe(true);
    const january = new Date(2027, 0, 2);
    expect(await readShownRecap('a', january)).toMatchObject({ year: 2026, dismissed: false });
    await dismissRecap('a', 2026, january);
    expect((await readShownRecap('a', january)).dismissed).toBe(true);
  });

  it('keeps showing what it had when there is no signal', async () => {
    mockApi.mockResolvedValue(recap);
    await ask();
    mockApi.mockRejectedValue(new Error('offline'));
    expect(await ask()).toBe('failed');
    expect(await shown()).toMatchObject({ year: 2026, recap });
  });
});
