/**
 * F74: a workout list downloaded just before this phone uploaded a change must
 * not write over that change. The real `listWorkouts`, push and cache, with only
 * the network faked, so the mark a list carries is the one production gives it.
 */
import {
  cacheWorkouts,
  cachedWorkouts,
  createLocalWorkout,
  deleteLocalWorkout,
  renameLocalWorkout,
  syncSessions,
} from '../sessionStore';
import { listWorkouts, type Workout } from '../workouts';
import { migratedFixture, type FixtureDb } from './support/sqlite';

let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `w-${++mockUuid}` }));
jest.mock('../trace', () => ({ newTraceId: () => 't', traceparent: () => 'tp' }));

const mockFetch = jest.fn();
jest.mock('../authedFetch', () => ({
  ...jest.requireActual('../authedFetch'),
  netFetch: (...a: unknown[]) => mockFetch(...a),
}));
jest.mock('../sessions', () => ({
  ...jest.requireActual('../sessions'),
  listSessions: jest.fn(async () => []),
}));

let mockFixture: FixtureDb;
jest.mock('../db', () => ({
  ...jest.requireActual('../db'),
  getDb: async () => mockFixture,
}));

const token = async () => 'tok';
/** What the server answers to the list request. */
let server: Workout[] = [];
const onServer = (id: string, name: string): Workout => ({
  id,
  owner_user_id: 'u1',
  name,
  sport: 'strength',
  goal: null,
  notes: '',
  visibility: 'private',
  items: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
});
const names = async () => (await cachedWorkouts('u1')).map((w) => w.name).sort();
const list = () => listWorkouts(token, 'mine');

beforeEach(async () => {
  mockFixture = await migratedFixture();
  server = [];
  mockFetch.mockReset().mockImplementation(async (url: string, init?: { method?: string }) => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () =>
      (init?.method ?? 'GET') === 'GET' && url.includes('/workouts?') ? { workouts: server } : {},
  }));
});

/** A workout already on both sides. */
const synced = async (id: string, name: string) => {
  server = [onServer(id, name)];
  await cacheWorkouts('u1', await list());
};

it('keeps a rename uploaded after the list was asked for', async () => {
  await synced('a', 'Old name');
  const stale = await list();
  await renameLocalWorkout('u1', 'a', 'New name');
  await syncSessions('u1', token);
  await cacheWorkouts('u1', stale);
  expect(await names()).toEqual(['New name']);
});

it('keeps a workout created and uploaded after the list was asked for', async () => {
  const stale = await list();
  await createLocalWorkout('u1', {
    name: 'Fresh',
    sport: 'strength',
    goal: null,
    visibility: 'private',
  });
  await syncSessions('u1', token);
  await cacheWorkouts('u1', stale);
  expect(await names()).toEqual(['Fresh']);
});

it('does not bring back a workout deleted and uploaded after the list was asked for', async () => {
  await synced('a', 'Gone');
  const stale = await list();
  await deleteLocalWorkout('u1', 'a');
  await syncSessions('u1', token);
  await cacheWorkouts('u1', stale);
  expect(await names()).toEqual([]);
});

it('still takes a later list as the truth for the same workout', async () => {
  await synced('a', 'Old name');
  await renameLocalWorkout('u1', 'a', 'Mine');
  await syncSessions('u1', token);
  server = [onServer('a', 'Renamed elsewhere')];
  await cacheWorkouts('u1', await list());
  expect(await names()).toEqual(['Renamed elsewhere']);
});

it('still drops a workout deleted elsewhere', async () => {
  await synced('a', 'Deleted on another phone');
  server = [];
  await cacheWorkouts('u1', await list());
  expect(await names()).toEqual([]);
});
