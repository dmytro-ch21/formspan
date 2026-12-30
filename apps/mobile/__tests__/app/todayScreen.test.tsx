import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

import { shiftDate } from '@/lib/anthropometry';

import TodayScreen from '../../app/(tabs)/index';
import type { Entry, Food } from '@/lib/nutrition';
import type { Module } from '@/lib/modules';
import type { PlannedSession } from '@/lib/plan';
import type { Session } from '@/lib/sessions';
import type { Workout } from '@/lib/workouts';

/**
 * Today, as rendered.
 *
 * ## Why this file did not exist before, and why it does now
 *
 * Today is the app's most-opened screen and had **no screen-level test at
 * all** — its coverage was `todayDaySwitcher.test.tsx`, two derivations lifted
 * out of it, one of which was true by construction. That is how the
 * empty-vs-unknown collapse sat live on it: `viewPlans`/`weekPlan` started `[]`
 * and `refreshPlan` swallowed its errors, so the screen asserted **"Nothing
 * planned"** on the first frame of every cold open and kept asserting it when
 * the read failed. Nothing could have gone red.
 *
 * `lib/todayBoard.ts` has its own tests for the derivation. Three properties
 * live only here, because only the render decides them:
 *
 * 1. **A `Source` state reaches the right COPY.** The derivation returning
 *    `unread` proves nothing about whether the screen draws an empty day.
 * 2. **Resume displaces the plan** rather than sitting above it.
 * 3. **A discipline routes to the screen that fits it** — `logsAfterwards`,
 *    through `lib/startSession.ts`, on both the plan card and the resume card.
 *    That is one `if`, it has its own tests, and this file checks the buttons
 *    are wired to it rather than to a second copy. A BJJ round pushed into the
 *    strength logger fails nothing and is silent.
 *
 * Everything is driven through mocked reads of the app's real functions, so a
 * failure here is a failure in this screen and not in SQLite.
 */

jest.setTimeout(30_000);

// ── the three reads the board makes ───────────────────────────────────────
const mockListLocalSessions = jest.fn(
  (..._a: unknown[]): Promise<Session[]> => Promise.resolve([]),
);
const mockCachedWorkouts = jest.fn((..._a: unknown[]): Promise<Workout[]> => Promise.resolve([]));
jest.mock('@/lib/sessionStore', () => ({
  listLocalSessions: (...a: unknown[]) => mockListLocalSessions(...a),
  cachedWorkouts: (...a: unknown[]) => mockCachedWorkouts(...a),
  trainingSince: () => Promise.resolve(null),
  // N479/#824's `useDetectedActivity` reads this — mocked empty here for the
  // identical "a failure here is a failure in this screen, not in SQLite"
  // reason every other read on this list is. Its own SQLite behaviour has a
  // dedicated fixture test: lib/__tests__/detectedActivity.test.ts.
  sessionsSince: () => Promise.resolve([]),
}));

// N479/#824: same reasoning as `@/lib/sessionStore` above — `readRecentDetections`
// touches real SQLite (`getDb()`) if left unmocked, and this file's whole
// premise is a render that never does. `visibleDetections`/`activityTypeLabel`/
// `sourceLabel` stay real via `requireActual`, since `DetectedActivityCard`
// (rendered when the mock below returns something) calls them directly.
jest.mock('@/lib/detectedActivity', () => ({
  ...jest.requireActual('@/lib/detectedActivity'),
  readRecentDetections: () => Promise.resolve([]),
  upsertDetectedActivities: () => Promise.resolve(),
  dismissDetection: () => Promise.resolve(),
  logDetectionAsSession: () => Promise.resolve(),
}));

const mockListPlannedBetween = jest.fn(
  (..._a: unknown[]): Promise<PlannedSession[]> => Promise.resolve([]),
);
jest.mock('@/lib/plan', () => ({
  listPlannedBetween: (...a: unknown[]) => mockListPlannedBetween(...a),
}));

// ── navigation ────────────────────────────────────────────────────────────
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const react = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: mockPush }),
    // Fires the effect on mount, which is what a focused screen does.
    useFocusEffect: (cb: () => void | (() => void)) => react.useEffect(cb, [cb]),
  };
});

jest.mock('@clerk/clerk-expo', () => ({ useAuth: () => ({ userId: 'u1' }) }));
// A STABLE getter, not a fresh arrow per render. `useAuthToken` is a
// dependency of four of Today's `useCallback`s, so a mock returning a new
// function each time changes their identity every render — and the focus
// effect that depends on them then re-runs forever. It does not merely spin:
// the first version of this file exhausted V8's heap and aborted the worker,
// which reads as a broken test file rather than as an unstable mock.
const mockGetToken = () => Promise.resolve('tok');
jest.mock('@/lib/useAuthToken', () => ({ useAuthToken: () => mockGetToken }));

jest.mock('@/lib/sync', () => ({
  request: jest.fn(),
  syncNow: jest.fn(async () => ({ lastError: null })),
  useSyncState: () => ({
    syncing: false,
    pending: 0,
    deferred: 0,
    lastSyncAt: null,
    lastError: null,
    online: true,
  }),
}));

// ── everything Today fetches that this file is not about ──────────────────
//
// Stubbed to resolve empty rather than left to hit the network. A rejected
// promise here would be indistinguishable from the failures the tests below
// DO construct, which is the apparatus trap: a screen showing "couldn't read"
// for the wrong reason still passes an assertion that it says so.
jest.mock('@/lib/themes', () => ({ fetchThemes: () => Promise.resolve([]) }));
const mockFunnel = jest.fn((..._a: unknown[]): Promise<unknown[]> => Promise.resolve([]));
jest.mock('@/lib/proficiency', () => ({
  fetchProficiency: (...a: unknown[]) => mockFunnel(...a),
}));
jest.mock('@/lib/curriculum', () => ({ listWorkingCurricula: () => Promise.resolve([]) }));
jest.mock('@/lib/body', () => ({
  listCheckins: () => Promise.resolve([]),
  listPhases: () => Promise.resolve([]),
}));
// N568 (#1129): Today's check-in refresh goes through `refreshBody`, which also
// keeps the answer for the day panel. Mocked so this file checks the WIRING;
// the SQLite behaviour has its own fixture test (lib/__tests__/bodyCache.test.ts).
const mockRefreshBody = jest.fn((..._a: unknown[]) => Promise.resolve({ checkins: [], phases: [] }));
jest.mock('@/lib/bodyCache', () => ({ refreshBody: (...a: unknown[]) => mockRefreshBody(...a) }));
jest.mock('@/lib/prefs', () => ({
  ...jest.requireActual('@/lib/prefs'),
  readPref: () => Promise.resolve(null),
  writePref: () => Promise.resolve(),
}));
// `localEntries` is a real jest.fn (not a constant resolver), unlike its
// neighbours here — Momentum's day-following behaviour (N179/#584 follow-up)
// is specifically that it reads the BROWSED day, not always real today, so
// the tests for that need to see which `on` argument this was called with.
const mockLocalEntries = jest.fn((..._a: unknown[]): Promise<Entry[]> => Promise.resolve([]));
// Real jest.fn()s, not constant resolvers, like `mockLocalEntries` above and
// for the same reason: N430/#692's quick-add coverage needs to control what
// the chips rank AND see what `quickLog` actually wrote — which day, not just
// that a write happened.
const mockFoodQuick = jest.fn((..._a: unknown[]): Promise<unknown[]> => Promise.resolve([]));
const mockLogFood = jest.fn((..._a: unknown[]): Promise<void> => Promise.resolve());
jest.mock('@/lib/foodLog', () => ({
  localEntries: (...a: unknown[]) => mockLocalEntries(...a),
  localLoggedDays: () => Promise.resolve([]),
  localTargetView: () => Promise.resolve({ state: 'unknown' }),
  recentsFor: (...a: unknown[]) => mockFoodQuick(...a),
  cacheTargets: () => Promise.resolve(),
  logFood: (...a: unknown[]) => mockLogFood(...a),
}));
jest.mock('@/lib/nutritionApi', () => ({
  ...jest.requireActual('@/lib/nutritionApi'),
  listTargets: () => Promise.resolve([]),
}));
// The tracker day, stubbed at the HOOK rather than at its four SQLite calls.
//
// Every field is a module-scope constant, for the same reason `mockGetToken`
// is: `refresh` is a dependency of Today's refresh effect, so a fresh closure
// per render re-runs it forever. And `state: 'ready'` with no trackers is a
// reachable state — the server provisions water on first list, so a device that
// has been told and has none is real — which is what makes the assertion on
// `today-trackers-empty` an assertion about something that can happen.
const mockTrackerRefresh = () => () => {};
const mockTrackerDay = {
  view: { state: 'ready' as const, trackers: [] },
  entriesFor: () => [],
  refresh: mockTrackerRefresh,
  addTap: () => {},
  removeEntry: () => {},
  openSettings: () => {},
  openEntry: () => {},
};
jest.mock('@/lib/useTrackerDay', () => ({ useTrackerDay: () => mockTrackerDay }));

function mod(over: Partial<Module> & { key: string }): Module {
  return {
    key: over.key,
    label: over.label ?? over.key,
    is_sport: over.is_sport ?? true,
    default_on: true,
    enabled: over.enabled ?? true,
    capabilities: {
      catalog: '',
      facets: [],
      has_goals: false,
      has_progression: false,
      has_food_log: false,
      record_kinds: [],
      ...(over.capabilities ?? {}),
    },
  } as Module;
}

const strength = mod({
  key: 'strength',
  label: 'Strength',
  capabilities: { catalog: 'exercises' } as Module['capabilities'],
});
const bjj = mod({
  key: 'bjj',
  label: 'BJJ',
  capabilities: { catalog: 'techniques' } as Module['capabilities'],
});
const nutrition = mod({
  key: 'nutrition',
  label: 'Nutrition',
  is_sport: false,
  capabilities: { has_food_log: true } as Module['capabilities'],
});
// N548: running's catalog is `exercises`, same as strength — nothing in the
// registry distinguishes it, which is exactly why `sessionHref` branches on
// the sport string for it. Only the tests that need a run enable it.
const running = mod({
  key: 'running',
  label: 'Running',
  capabilities: { catalog: 'exercises' } as Module['capabilities'],
});

// `mock`-prefixed, because jest's module factory may not close over an
// ordinary out-of-scope variable — the guard against uninitialised mocks.
let mockModules: Module[] = [strength, bjj, nutrition];
jest.mock('@/lib/ModulesProvider', () => ({
  useModules: () => ({ modules: mockModules, ready: true, stale: false, apply: jest.fn() }),
}));

// `...over` last, so `ended_at: null` in an override is what makes a session
// unfinished and every field above is genuinely a default.
//
// **Anchored to TODAY'S CALENDAR DAY at a fixed, safely-midday wall time —
// NOT "N minutes before real now".** The previous version used
// `Date.now() - 30 * 60_000`, which crosses local midnight (and lands the
// session on YESTERDAY's calendar day instead of today's) for any test run
// inside the first half hour after it — reproduced directly on 2026-08-31 at
// ~00:03 America/Los_Angeles, on a clean `origin/main` tree with none of this
// branch's changes applied, so it is pre-existing and unrelated to N124/N113.
// Two tests depending on the default (`session({ id: 's1', ... })` with no
// `started_at` override) failed exactly then: "says the plan is done" and
// "credits a session logged off-plan", both because the component's
// today-scoped session lookup no longer found a session it considered
// logged today. Same class of bug as the 2026-08-30 `loadTrendScreen` fix
// (see `docs/decisions/history.md`) — a fixture computed relative to the
// real clock whose validity decays depending on what moment the suite
// happens to run, rather than one pinned to the calendar day it means to
// represent.
function session(over: Partial<Session> & { id: string }): Session {
  const noon = new Date(`${todayKey()}T12:00:00`);
  return {
    user_id: 'u1',
    workout_id: null,
    sport: 'strength',
    name: 'Legs',
    intent: 'normal',
    started_at: new Date(noon.getTime() - 30 * 60_000).toISOString(),
    ended_at: noon.toISOString(),
    notes: '',
    sets: [],
    created_at: '',
    updated_at: '',
    ...over,
  };
}

/** Today's local calendar day, the way the app computes it. */
function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function dayFromNow(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A logged food entry, defaulted to today so a test only sets what it means. */
function entry(over: Partial<Entry> & { id: string }): Entry {
  return {
    eaten_on: todayKey(),
    meal: 'breakfast',
    name: 'Food',
    servings: 1,
    serving_label: '1 serving',
    source_food_id: null,
    category: null,
    notes: '',
    kcal: 100,
    protein_g: 10,
    carb_g: 10,
    fat_g: 5,
    fibre_g: null,
    saturated_fat_g: null,
    sugar_g: null,
    added_sugar_g: null,
    sodium_mg: null,
    cholesterol_mg: null,
    // N553 — a default so a test only states the order when order is the point.
    position: 1024,
    ...over,
  };
}

/** A catalog food, for the quick-add chips. Defaulted so a test sets only what it means. */
function food(over: Partial<Food> & { id: string; name: string }): Food {
  return {
    kind: 'food',
    brand: '',
    serving_label: '1 serving',
    serving_grams: null,
    yield_servings: null,
    items: [],
    kcal: 100,
    protein_g: 10,
    carb_g: 10,
    fat_g: 5,
    fibre_g: null,
    saturated_fat_g: null,
    sugar_g: null,
    added_sugar_g: null,
    sodium_mg: null,
    cholesterol_mg: null,
    ...over,
  };
}

/** A quick-add ranking row — `recentsFor`'s own return shape, not a bare `Food`. */
function recent(f: Food, uses = 1): { food: Food; uses: number; lastUsedOn: string | null } {
  return { food: f, uses, lastUsedOn: todayKey() };
}

beforeEach(() => {
  mockModules = [strength, bjj, nutrition];
  mockPush.mockReset();
  mockListLocalSessions.mockReset();
  mockListLocalSessions.mockResolvedValue([]);
  mockCachedWorkouts.mockReset();
  mockCachedWorkouts.mockResolvedValue([]);
  mockListPlannedBetween.mockReset();
  mockListPlannedBetween.mockResolvedValue([]);
  mockFunnel.mockReset();
  mockFunnel.mockResolvedValue([]);
  mockLocalEntries.mockReset();
  mockLocalEntries.mockResolvedValue([]);
  mockFoodQuick.mockReset();
  mockFoodQuick.mockResolvedValue([]);
  mockLogFood.mockReset();
  mockLogFood.mockResolvedValue(undefined);
});

jest.mock('@/components/recap/RecapEntry', () => {
  const { View } = jest.requireActual('react-native');
  return {
    RecapEntry: ({ dismissable }: { dismissable?: boolean }) => (
      <View testID={dismissable ? 'recap-entry-dismissable' : 'recap-entry-kept'} />
    ),
  };
});

it('offers the recap on Today, dismissably', async () => {
  await render(<TodayScreen />);
  expect(screen.getByTestId('recap-entry-dismissable')).toBeTruthy();
});

describe('the way into the day panel (N541 tranche 1, #972)', () => {
  it("fills the day panel's body cache for the signed-in athlete, over the check-in card's 30 days (N568, #1129)", async () => {
    mockRefreshBody.mockClear();
    await render(<TodayScreen />);
    await waitFor(() => expect(mockRefreshBody).toHaveBeenCalled());
    const [getToken, userId, range] = mockRefreshBody.mock.calls[0];
    expect(getToken).toBe(mockGetToken);
    expect(userId).toBe('u1');
    expect(range).toEqual({ from: shiftDate(todayKey(), -30), to: todayKey() });
  });

  // One entry point, in the header, and it goes to the panel's route. The
  // panel does not replace this screen — see `app/day.tsx` — so the link is
  // the whole of Today's change, and this is the test that it is wired.
  it('is a header link that opens /day', async () => {
    await render(<TodayScreen />);

    await waitFor(() => expect(screen.getByTestId('today-open-day')).toBeTruthy());
    // Awaited: unawaited, the press's `act` was still open when the test ended
    // and overlapped the suite's `afterEach` flush (F47, #1057).
    await fireEvent.press(screen.getByTestId('today-open-day'));
    expect(mockPush).toHaveBeenCalledWith('/day');
  });
});

describe('the active session outranks everything', () => {
  it('leads with Resume and renders no competing plan card', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 'open', ended_at: null })]);
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: todayKey(), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);

    await render(<TodayScreen />);

    await waitFor(() => expect(screen.getByTestId('resume-session')).toBeTruthy());
    // The plan exists and is owed — the derivation would happily return it —
    // and the screen still renders no competing Start. Delete the `resume`
    // branch in `buildTodayBoard` and both of these go red.
    expect(screen.queryByTestId('today-plan-p1')).toBeNull();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
    expect(screen.queryByTestId('today-all-done')).toBeNull();
  });

  it('opens the session it names', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 'open', ended_at: null })]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('resume-session'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'open' } });
  });

  // The branch that must survive any rebuild of this screen. A BJJ session
  // opened in the set logger renders a screen it can never fill, and the
  // reflection behind it becomes unreachable — it is entered by `replace` from
  // the log screen and linked from nowhere else.
  it('takes a resumable BJJ session to the BJJ reader, not the set logger', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'roll', sport: 'bjj', name: 'Evening class', ended_at: null }),
    ]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('resume-session'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/bjj/session/[id]', params: { id: 'roll' } });
  });

  it('omits the set count on a discipline that cannot hold one', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'roll', sport: 'bjj', name: 'Evening class', ended_at: null }),
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('resume-session')).toBeTruthy();
    expect(screen.queryByText('0 working sets')).toBeNull();
  });

  it('says a day-old session is unfinished rather than in progress', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({
        id: 'stale',
        ended_at: null,
        started_at: new Date(Date.now() - 30 * 60 * 60_000).toISOString(),
      }),
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByText('UNFINISHED')).toBeTruthy();
    expect(screen.getByText('Finish or discard')).toBeTruthy();
    expect(screen.queryByText('Continue')).toBeNull();
  });
});

describe("today's plan", () => {
  it('offers Start for a planned strength day, template and all', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: todayKey(), sport: 'strength', workoutId: 'w7', classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    mockCachedWorkouts.mockResolvedValue([{ id: 'w7', name: 'Push A' } as Workout]);

    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-plan-p1')).toBeTruthy();
    expect(screen.getByText('Push A')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('up-next-log'));
    // The template rides along, so the chooser does not reappear for a day
    // whose plan is already decided.
    expect(mockPush).toHaveBeenCalledWith('/session/start?sport=strength&workout=w7');
  });

  // Criterion 5 of the epic, and the one that is silent when broken.
  it('sends a planned BJJ day to the BJJ log, never to the set logger', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p2', day: todayKey(), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-plan-p2')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('up-next-log'));
    expect(mockPush).toHaveBeenCalledWith('/bjj/log');
  });

  it('announces Log rather than Start for a discipline logged afterwards', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p2', day: todayKey(), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    const card = await screen.findByTestId('today-plan-p2');
    expect(card.props.accessibilityLabel).toBe('Log BJJ session, planned for today');
  });

  // N126/#520: UP NEXT shows the time when the plan actually has one.
  it('shows the time in UP NEXT when the plan has one', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p2', day: todayKey(), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: 19 * 60, notes: '' },
    ]);
    await render(<TodayScreen />);

    const card = await screen.findByTestId('today-plan-p2');
    expect(within(card).getByText('Today • 7:00 PM')).toBeTruthy();
    expect(card.props.accessibilityLabel).toBe('Log BJJ session, planned for today at 7:00 PM');
  });

  // The other half: absent stays absent. This is the state every plan made
  // before this field existed is in, and it must keep reading as a complete
  // sentence — "Today" — rather than a stub waiting for a time nobody gave.
  it('says only the day when the plan has no time', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p2', day: todayKey(), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    const card = await screen.findByTestId('today-plan-p2');
    expect(within(card).getByText('Today')).toBeTruthy();
    expect(within(card).queryByText(/Today •/)).toBeNull();
  });

  it("says the plan is done rather than 'nothing planned' once it is met", async () => {
    // The one sentence that was flatly untrue at the exact moment an athlete
    // finished their last session.
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: todayKey(), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    mockListLocalSessions.mockResolvedValue([session({ id: 's1', sport: 'strength' })]);

    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-all-done')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
    expect(screen.getByText('1 session logged against the plan.')).toBeTruthy();
  });
});

describe('a rest day is a real state', () => {
  it('says what is true and offers the plan, without scolding', async () => {
    await render(<TodayScreen />);

    const rest = await screen.findByTestId('today-unplanned');
    expect(rest).toBeTruthy();
    // The copy invites rather than reprimands, and it names rest as a state
    // rather than an absence. `restLine` is date-circulated, so the title is
    // asserted through the meta line, which is fixed.
    expect(
      screen.getByText(
        'Rest counts — or plan something here, or log an unplanned session with New log.',
      ),
    ).toBeTruthy();
    await fireEvent.press(rest);
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/workouts');
  });

  it('credits a session logged off-plan instead of implying nothing happened', async () => {
    // Nothing was scheduled AND the athlete trained. Told only "Nothing on the
    // plan", they have been told their session did not count.
    mockListLocalSessions.mockResolvedValue([session({ id: 's1' })]);
    await render(<TodayScreen />);

    expect(await screen.findByText(/You logged 1 session today anyway/)).toBeTruthy();
  });
});

describe('it never claims an absence it has not checked', () => {
  /** A read that is still in flight when the assertion runs. */
  const pending = <T,>() => new Promise<T>(() => {});

  it('does not say the day is unplanned while the plan read is in flight', async () => {
    mockListPlannedBetween.mockReturnValue(pending<PlannedSession[]>());
    await render(<TodayScreen />);

    // The week strip proves the screen has rendered — so the absence below is
    // a deliberate silence and not a test that asserted before the first paint.
    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
    expect(screen.queryByTestId('today-all-done')).toBeNull();
    expect(screen.queryByTestId('today-lead-unavailable')).toBeNull();
  });

  it('does not say the day is unplanned while the SESSION read is in flight', async () => {
    // Without the session list the screen cannot tell whether a plan has been
    // met, nor whether a session is open — so it may not claim a rest day.
    mockListLocalSessions.mockReturnValue(pending<Session[]>());
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
  });

  it('says it could not read the plan rather than showing an unplanned day', async () => {
    mockListPlannedBetween.mockRejectedValue(new Error('disk'));
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-lead-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
    // **It blames the PLAN, and only the plan.** The session read answered, and
    // a resume would have short-circuited this block entirely — so we know
    // nothing is part-finished, and saying "we could not check for an
    // unfinished session" here would send the athlete looking in the wrong
    // place. This copy asserted both halves unconditionally until review.
    expect(screen.getByText("We couldn't read today's plan just now.")).toBeTruthy();
    expect(screen.queryByText(/unfinished session/)).toBeNull();
  });

  it('names the unfinished-session check when THAT is what failed', async () => {
    mockListLocalSessions.mockRejectedValue(new Error('disk'));
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-lead-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
    // Here the screen genuinely cannot tell whether something is open, so the
    // rule that a running session outranks everything is the one it has just
    // lost the ability to apply. Worth saying: the athlete may have one.
    expect(
      screen.getByText(
        'That covers your plan and any unfinished session. New log still works.',
      ),
    ).toBeTruthy();
  });

  it('does claim a rest day once both reads have answered', async () => {
    // The mirror of the three above, and what stops them passing by the screen
    // simply never rendering the rest state at all.
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-unplanned')).toBeTruthy();
  });
});

describe('insight', () => {
  // The Tier 0 offer, which is the only prompt that CREATES the evidence the
  // suggestion tier reads. `fetchProficiency` is stubbed to `[]` — no
  // technique-level detail has ever been recorded — and `readPref` to null, so
  // the offer has never been shown. Two BJJ sessions is the lower bound.
  it('offers the detail prompt once BJJ is being logged with nothing coming out', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'r1', sport: 'bjj' }),
      session({ id: 'r2', sport: 'bjj' }),
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-offer-detail')).toBeTruthy();
  });

  it('does not offer it on a single BJJ session', async () => {
    // One is not a habit, and the first log should be uncomplicated. Without a
    // negative case the bound above is unexercised in either direction.
    mockListLocalSessions.mockResolvedValue([session({ id: 'r1', sport: 'bjj' })]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('today-offer-detail')).toBeNull();
  });

  it('names the suggestion card by the words printed on it', async () => {
    // WCAG 2.5.3. The label read "try {name} live" while the card says
    // "Try {name} in a round", so "tap try armbar in a round" matched nothing
    // under Voice Control — and this branch fixes the same thing on two other
    // cards, so the card was inconsistent with its own neighbours. Review
    // caught it; nothing asserted the label at all before this test.
    // Two rows, and the first is not decoration: `funnelGap` refuses to make
    // any suggestion until SOMETHING in the funnel has a live counter on it,
    // because otherwise the rule collapses to "drilled a lot, recently" over
    // data that could never have been recorded. The second row is the
    // candidate — six drills, nothing live, seen recently.
    mockFunnel.mockResolvedValue([
      {
        technique_id: 't0',
        name: 'Triangle',
        position: 'guard',
        category: 'submission',
        drilled: 2,
        attempted: 1,
        scored: 1,
        conceded: 0,
        sessions: 2,
        last_seen: new Date().toISOString(),
      },
      {
        technique_id: 't1',
        name: 'Armbar',
        position: 'guard',
        category: 'submission',
        drilled: 6,
        attempted: 0,
        scored: 0,
        conceded: 0,
        sessions: 3,
        last_seen: new Date().toISOString(),
      },
    ]);
    await render(<TodayScreen />);

    const card = await screen.findByTestId('today-suggestion');
    expect(screen.getByText('Try Armbar in a round')).toBeTruthy();
    expect(card.props.accessibilityLabel).toContain('Try Armbar in a round');
  });

  it('draws no Insight heading when there is nothing to say', async () => {
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByText('Insight')).toBeNull();
  });
});

describe('later', () => {
  it('shows the next planned day, with no button on it', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p9', day: dayFromNow(2), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-later')).toBeTruthy();
    expect(screen.getByText('BJJ session')).toBeTruthy();
    // Starting tomorrow's session today is how a plan stops meaning anything.
    expect(screen.queryByTestId('today-plan-p9')).toBeNull();
  });

  it('is shown alongside a running session', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 'open', ended_at: null })]);
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p9', day: dayFromNow(2), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('resume-session')).toBeTruthy();
    expect(screen.getByTestId('today-later')).toBeTruthy();
  });

  it('draws no Later block at all when nothing is planned ahead', async () => {
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('today-later')).toBeNull();
  });

  it('draws no Later block while the plan read is in flight', async () => {
    mockListPlannedBetween.mockReturnValue(new Promise<PlannedSession[]>(() => {}));
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('today-later')).toBeNull();
  });
});

describe('the day switcher, restored on direct user instruction', () => {
  // "we can go to before dates or future ones" — continuous navigation FROM
  // Today, which is why it is a switcher on this screen rather than a link to
  // Plan. See the note on `dayOffset` in the screen for the full reasoning and
  // the `ac-verifier` criterion this reverses.

  it('is hidden while a session is open', async () => {
    // The only thing it drives is the OWED/DONE/REST section, which the
    // resume card replaces entirely and which ignores viewDay by design — a
    // visible switcher here would be a control that does nothing.
    mockListLocalSessions.mockResolvedValue([session({ id: 'open', ended_at: null })]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('resume-session')).toBeTruthy();
    expect(screen.queryByTestId('today-day')).toBeNull();
  });

  it('is shown, reading TODAY, when nothing is open', async () => {
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-day')).toBeTruthy();
    expect(screen.getByText('TODAY')).toBeTruthy();
  });

  it('steps forward to reveal a plan on tomorrow', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p9', day: dayFromNow(1), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    // Nothing is owed on today itself in this fixture.
    expect(await screen.findByTestId('today-unplanned')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('today-day-next'));

    expect(await screen.findByTestId('today-plan-p9')).toBeTruthy();
    expect(screen.queryByTestId('today-unplanned')).toBeNull();
  });

  it('a plan owed on a browsed FUTURE day still routes through startSessionHref', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p9', day: dayFromNow(1), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    await fireEvent.press(await screen.findByTestId('up-next-log'));
    expect(mockPush).toHaveBeenCalledWith('/bjj/log');
  });

  it('steps to a past day with an unmet plan: says Not logged, and is a real button', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: dayFromNow(-1), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    const card = await screen.findByTestId('today-plan-p1');
    expect(screen.getByText('Not logged')).toBeTruthy();
    // N457/#766: the card itself is the one control now — `onLog` and
    // `onOpen` are the same handler at this call site, so there is no
    // second nested Pressable to find here, only the whole-card button.
    expect(screen.queryByTestId('up-next-log')).toBeNull();
    // Not `'text'` any more — the two accessibility bugs that role change
    // used to guard against (opacity dimming, VoiceOver "dimmed") are now
    // guarded inside `UpNextCard` itself without going inert.
    expect(card.props.accessibilityRole).toBe('button');
  });

  it('tapping a past-day unmet plan card logs it, backdated to the browsed day', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: dayFromNow(-1), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await fireEvent.press(await screen.findByTestId('today-plan-p1'));
    // N434/#721's mechanism, reused rather than reimplemented: `?date=`
    // carries the browsed day, not "now".
    expect(mockPush).toHaveBeenCalledWith(`/session/start?sport=strength&date=${dayFromNow(-1)}`);
  });

  it('tapping a past-day unmet BJJ plan card opens the BJJ log, backdated to the browsed day', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: dayFromNow(-1), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await fireEvent.press(await screen.findByTestId('today-plan-p1'));
    expect(mockPush).toHaveBeenCalledWith(`/bjj/log?date=${dayFromNow(-1)}`);
  });

  it('a past rest day says nothing was logged, not "rest counts"', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    expect(await screen.findByText('Nothing was planned, and nothing logged.')).toBeTruthy();
    expect(screen.queryByText(/Rest counts/)).toBeNull();
  });

  it('a future rest day does not say "rest counts" either — nothing has happened yet', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    expect(await screen.findByText('Nothing planned yet. Plan something here.')).toBeTruthy();
    expect(screen.queryByText(/Rest counts/)).toBeNull();
  });

  it('a past day credits a session logged off-plan, in the past tense', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({ id: 's1', started_at: `${dayFromNow(-1)}T09:00:00.000Z` }),
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    expect(await screen.findByText('You logged 1 session then anyway.')).toBeTruthy();
  });

  it('"planned and done" reads in the past tense for a browsed past day', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: dayFromNow(-1), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    mockListLocalSessions.mockResolvedValue([
      session({ id: 's1', sport: 'strength', started_at: `${dayFromNow(-1)}T09:00:00.000Z` }),
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-unplanned');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    expect(await screen.findByText('Everything planned was logged.')).toBeTruthy();
    expect(screen.queryByText('That is everything planned.')).toBeNull();
  });

  it('pressing the label returns to today from anywhere', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-next'));
    await fireEvent.press(screen.getByTestId('today-day-next'));
    // Stepped away: the readout no longer says TODAY.
    expect(screen.queryByText('TODAY')).toBeNull();

    await fireEvent.press(screen.getByTestId('today-day-label'));
    expect(await screen.findByText('TODAY')).toBeTruthy();
  });

  it('the label is a plain readout on today — no onPress, so no button role', async () => {
    await render(<TodayScreen />);
    const label = await screen.findByTestId('today-day-label');
    expect(label.props.accessibilityRole).toBe('text');
  });

  it('does NOT move LATER — it names the same next planned day regardless of viewDay', async () => {
    mockListPlannedBetween.mockResolvedValue([
      { id: 'later1', day: dayFromNow(3), sport: 'bjj', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-later')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('today-day-next'));
    expect(await screen.findByTestId('today-later')).toBeTruthy();
  });
});

describe('the six blocks', () => {
  it('keeps Log Food one tap from Today', async () => {
    // The ticket's third test step: any additional confirmation step is a
    // failure. `onLog` goes straight at the food flow — carrying today's own
    // date (N430/#692: `on` is always threaded through now, even on today).
    await render(<TodayScreen />);
    await fireEvent.press(await screen.findByTestId('today-log-food'));
    expect(mockPush).toHaveBeenCalledWith(`/food/add?date=${todayKey()}`);
  });

  // W26 (#1230): N108 rebuilt the Progress card as one button opening the
  // trend, and a weigh-in became two taps via `/goals/trend`. The check-in is
  // the daily action on this card, so it is one tap again.
  it("keeps today's weigh-in one tap from Today", async () => {
    await render(<TodayScreen />);
    await fireEvent.press(await screen.findByTestId('today-progress-record'));
    expect(mockPush).toHaveBeenCalledWith(`/checkin/${todayKey()}`);
    // Exactly one push: a press that also reached the card body would push
    // `/goals/trend` too, which is the nested-button failure in another form.
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('still opens the weight trend from the rest of the Progress card', async () => {
    await render(<TodayScreen />);
    await fireEvent.press(await screen.findByTestId('today-progress'));
    expect(mockPush).toHaveBeenCalledWith('/goals/trend');
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  describe("the weigh-in is dated by the phone's own day, not UTC's", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('opens the local day when UTC has already moved to another', async () => {
      // A wall time on 14 September whose UTC date is NOT the 14th: late
      // evening west of Greenwich, just after midnight east of it. The suite
      // runs in America/Los_Angeles, but a direct `jest` run takes the host's
      // zone, so the time is chosen from the offset rather than assumed.
      const west = new Date(2026, 8, 14, 12).getTimezoneOffset() > 0;
      jest.useFakeTimers({
        now: new Date(2026, 8, 14, west ? 23 : 0, 30),
        advanceTimers: true,
      });
      // Positive control: the two computations really disagree at this
      // instant. In a UTC zone they cannot, and this says so rather than
      // letting the assertion below pass without telling them apart.
      expect(new Date().toISOString().slice(0, 10)).not.toBe('2026-09-14');

      await render(<TodayScreen />);
      await fireEvent.press(await screen.findByTestId('today-progress-record'));
      expect(mockPush).toHaveBeenCalledWith('/checkin/2026-09-14');
    });
  });

  it('renders the daily-progress and this-week blocks', async () => {
    await render(<TodayScreen />);
    expect(await screen.findByTestId('today-momentum')).toBeTruthy();
    expect(screen.getByTestId('today-trackers-empty')).toBeTruthy();
    expect(screen.getByTestId('today-progress')).toBeTruthy();
    expect(screen.getByTestId('today-week-strip')).toBeTruthy();
    expect(screen.getByTestId('today-training')).toBeTruthy();
  });

  it('no longer carries the deep analytics, which moved to Progress', async () => {
    // "Reduced on this screen (moved, not deleted)" — the week review is drawn
    // by Progress's `ThisWeek`, the weekly bars by its `TrainingSummary`, and
    // the calendar by `components/progress/TrainingHistory.tsx`. Asserted by
    // their own testIDs, so re-adding one here goes red rather than merely
    // looking busy.
    mockListLocalSessions.mockResolvedValue([session({ id: 's1' })]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-week-strip')).toBeTruthy();
    expect(screen.queryByTestId('week-review')).toBeNull();
    expect(screen.queryByTestId('today-trend')).toBeNull();
    expect(screen.queryByTestId('training-calendar')).toBeNull();
    // No recent-sessions list here either: the full history is
    // `app/session/history.tsx`, and the calendar on Progress reaches a session
    // by date.
    expect(screen.queryByTestId('session-s1')).toBeNull();
  });

  it('sends the week strip to Progress, where the review now lives', async () => {
    await render(<TodayScreen />);
    await fireEvent.press(await screen.findByTestId('week-strip-review'));
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/progress');
  });

  it('offers the settings screen when nothing at all is enabled', async () => {
    mockModules = [mod({ key: 'strength', enabled: false })];
    await render(<TodayScreen />);

    expect(await screen.findByTestId('start-session-none')).toBeTruthy();
    expect(screen.queryByTestId('today-new-log')).toBeNull();
  });

  it('names a food module that is turned off rather than hiding the slot', async () => {
    mockModules = [strength, mod({ ...nutrition, enabled: false })];
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-fuel-off')).toBeTruthy();
    expect(screen.queryByTestId('today-momentum')).toBeNull();
  });
});

describe('the date, folded into the switcher (N179/#584 follow-up)', () => {
  // The bug: the switcher read `TODAY` and a second, separate `<Text>`
  // immediately below it repeated the exact same date — one fact, twice.
  // `subLabel` folds it into the pill; see `PeriodSwitcher`'s own tests for
  // the component-level coverage. What matters here is that TODAY the screen
  // no longer renders a redundant standalone line.

  it('speaks the date as part of the switcher’s own accessible name', async () => {
    await render(<TodayScreen />);
    const label = await screen.findByTestId('today-day-label');
    expect(label.props.accessibilityLabel).toMatch(/^TODAY, [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}$/);
  });

  it('renders the weekday-and-date string exactly once, not twice', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    // "Wednesday, 26 August" — the exact shape `todayLabel` produces. Before
    // the fix this matched TWO nodes: the standalone `<Text style={styles
    // .date}>` and (once browsing) the pill's own short label. Folding it in
    // leaves exactly one.
    expect(screen.getAllByText(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}$/)).toHaveLength(1);
  });

  // W14 (#694): the N179/#584 fix above unconditionally paired `label` with
  // `subLabel={todayLabel(viewDay)}`, reasoning it was "one expression, not
  // an isToday branch" — true on today, but on any other day `label` is
  // ALREADY that same date in short form (`FRI 28 AUG`), so the pill stated
  // it once and the sub-line restated it in full (`Friday, 28 August`)
  // directly underneath. These two guard the browsed-day half this describe
  // block never covered.

  it('omits the sub-line date on a browsed day — the pill’s own label already states it', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    // No standalone "Friday, 28 August"-shaped line anywhere once browsing —
    // only the pill's own short label (`FRI 28 AUG`), which does not match
    // this shape (it abbreviates the weekday and reorders day/month).
    expect(screen.queryByText(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}$/)).toBeNull();
  });

  it('the browsed-day pill speaks its label alone — no full-date second fact appended', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    const label = await screen.findByTestId('today-day-label');
    // `dayLabel` itself is short and all-caps ("FRI, AUG 28"); `subLabel`'s
    // full form ("Friday, 28 August") is the only thing on this screen that
    // matches a title-case weekday followed by a comma. `PeriodSwitcher`
    // joins `label, subLabel` only when a subLabel was passed (see its own
    // tests) — its absence here is the caller-side proof this call site
    // omitted it on a browsed day.
    expect(label.props.accessibilityLabel).not.toMatch(/[A-Z][a-z]+day,/);
  });
});

describe('Momentum follows the browsed day (N179/#584 follow-up)', () => {
  // Reversed on direct user instruction: "no matter where we switch the
  // Todays momentum with cals and stuff shows todays stats we need to show
  // real things." Momentum used to always read real today regardless of
  // `viewDay`; it now reads whichever day the switcher is showing.

  it('reads real today’s entries with nothing browsed', async () => {
    mockLocalEntries.mockResolvedValue([entry({ id: 'e1' })]);
    await render(<TodayScreen />);

    const momentum = within(await screen.findByTestId('today-momentum'));
    expect(await momentum.findByText('1 entry')).toBeTruthy();
    expect(mockLocalEntries).toHaveBeenCalledWith('u1', todayKey());
  });

  it('re-fetches and shows the BROWSED day’s entries once the switcher steps back', async () => {
    const yesterday = dayFromNow(-1);
    mockLocalEntries.mockImplementation((..._a: unknown[]) => {
      const on = _a[1] as string;
      return Promise.resolve(on === yesterday ? [entry({ id: 'e1' }), entry({ id: 'e2' })] : []);
    });
    await render(<TodayScreen />);
    await screen.findByTestId('today-momentum');

    await fireEvent.press(screen.getByTestId('today-day-prev'));

    const momentum = within(await screen.findByTestId('today-momentum'));
    expect(await momentum.findByText('2 entries')).toBeTruthy();
    expect(mockLocalEntries).toHaveBeenCalledWith('u1', yesterday);
  });

  it('N430/#692 — Log Food now follows the browsed day, reversing the decision above', async () => {
    // REVERSED on direct user report, 2026-08-28: "we have today already past
    // 12am but I need to catch up with logs and I can't????" — pinning to
    // real today made a browsed day impossible to log to at all, which is
    // strictly worse than the "silent retroactive log" this used to guard
    // against. `Log food` must carry the VIEWED day, not default to today.
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await fireEvent.press(await screen.findByTestId('today-log-food'));
    expect(mockPush).toHaveBeenCalledWith(`/food/add?date=${dayFromNow(-1)}`);
  });

  it('N430/#692 — the day link opens Food on the browsed day too', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await fireEvent.press(await screen.findByTestId('today-open-food'));
    expect(mockPush).toHaveBeenCalledWith(`/food?date=${dayFromNow(-1)}`);
  });

  it('N430/#692 — a quick-add chip while browsing writes to the browsed day, not real today', async () => {
    mockFoodQuick.mockResolvedValue([recent(food({ id: 'f1', name: 'Greek yogurt' }))]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-day');
    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await fireEvent.press(await screen.findByTestId('today-quick-f1'));

    await waitFor(() => expect(mockLogFood).toHaveBeenCalled());
    const [, written] = mockLogFood.mock.calls[mockLogFood.mock.calls.length - 1] as [
      string,
      { eaten_on: string },
    ];
    expect(written.eaten_on).toBe(dayFromNow(-1));
    expect(written.eaten_on).not.toBe(todayKey());
  });

  // W13 (#693): the card's DATA has followed the browsed day since N179/#584
  // (the tests above), but its title stayed hardcoded to `TODAY'S MOMENTUM`
  // regardless — overstating what a past or future day's numbers are.

  it('reads TODAY’S MOMENTUM with nothing browsed', async () => {
    await render(<TodayScreen />);
    const momentum = within(await screen.findByTestId('today-momentum'));
    expect(await momentum.findByText('TODAY’S MOMENTUM')).toBeTruthy();
  });

  it('drops the "today" claim once the switcher has stepped away', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-momentum');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    const momentum = within(await screen.findByTestId('today-momentum'));
    expect(await momentum.findByText('MOMENTUM')).toBeTruthy();
    expect(momentum.queryByText('TODAY’S MOMENTUM')).toBeNull();
  });

  it('returns to TODAY’S MOMENTUM when the switcher returns to today', async () => {
    await render(<TodayScreen />);
    await screen.findByTestId('today-momentum');
    await fireEvent.press(screen.getByTestId('today-day-next'));
    await within(screen.getByTestId('today-momentum')).findByText('MOMENTUM');

    await fireEvent.press(screen.getByTestId('today-day-label'));

    const momentum = within(await screen.findByTestId('today-momentum'));
    expect(await momentum.findByText('TODAY’S MOMENTUM')).toBeTruthy();
  });

  it('agrees the accessibility label with the title on a browsed day', async () => {
    // The ticket's third criterion: the "Open …food log" a11y label must not
    // claim "today's" when the title itself no longer does. Only the WORDING
    // changes here — the link's own navigation is N430's separate scope.
    await render(<TodayScreen />);
    await screen.findByTestId('today-momentum');
    await fireEvent.press(screen.getByTestId('today-day-next'));

    const link = await screen.findByTestId('today-open-food');
    expect(link.props.accessibilityLabel).toBe('Open food log');
  });

  it('keeps the "today\'s" accessibility label unchanged on today', async () => {
    await render(<TodayScreen />);
    const link = await screen.findByTestId('today-open-food');
    expect(link.props.accessibilityLabel).toBe("Open today's food log");
  });

  // The VISIBLE link text ("See today's food" / "See logged food") needs a
  // real target set to reach its own branch, and this suite's `listTargets`
  // mock always resolves `[]` — every render here holds `view.state ===
  // 'none'`, so the branch is unreachable from this file. Covered directly
  // against MomentumCard instead: components/today/__tests__/momentumCard.test.tsx.
});

describe('offline', () => {
  it('renders and starts a session with every network read absent', async () => {
    // The board's three reads are SQLite. A screen that had grown a network
    // dependency for its primary block would fail here rather than on a phone
    // in a basement.
    mockListPlannedBetween.mockResolvedValue([
      { id: 'p1', day: todayKey(), sport: 'strength', workoutId: null, classPlanId: null, timeOfDayMinutes: null, notes: '' },
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('today-plan-p1')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('up-next-log'));
    expect(mockPush).toHaveBeenCalledWith('/session/start?sport=strength');
  });
});

/**
 * N548 — what was logged is on Today, and opens.
 *
 * The derivation has its own tests (`lib/__tests__/todayLogged.test.ts`,
 * against real SQLite). Three things live only in the render and are what this
 * block is for:
 *
 * 1. **The rows reach the screen at all**, and say which sport and which
 *    session without being opened.
 * 2. **A tap routes through `sessionHref`**, so each of the three disciplines
 *    lands on its own existing screen rather than on a new report surface.
 * 3. **Stepping the day switcher changes WHICH day's rows are drawn.** This is
 *    the criterion most able to be silently wrong: a list keyed on real today
 *    looks perfect until somebody browses, and `board.logged` reaching the
 *    render is not by itself proof that `viewDay` reached `board.logged`.
 */
describe('N548 — the day’s logged sessions are on Today and open', () => {
  it('lists nothing at all when the day logged nothing', async () => {
    await render(<TodayScreen />);
    // Waited on rather than asserted immediately: the board's reads are async,
    // so a `queryByTestId` on the first frame is null for every screen state
    // and would pass with the section permanently broken.
    await screen.findByTestId('today-unplanned');
    expect(screen.queryByTestId('today-logged')).toBeNull();
  });

  it('names the sport and the session on the row, without opening it', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 's1', name: 'Leg day' })]);
    await render(<TodayScreen />);

    const row = within(await screen.findByTestId('today-logged-s1'));
    expect(row.getByText('Leg day')).toBeTruthy();
    expect(row.getByText('STRENGTH')).toBeTruthy();
  });

  it('falls back to the discipline when the session was never named', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 's1', name: '' })]);
    await render(<TodayScreen />);

    const row = within(await screen.findByTestId('today-logged-s1'));
    expect(row.getByText('Strength session')).toBeTruthy();
  });

  it('opens a strength session on the set logger', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 's1' })]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('today-logged-s1'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 's1' } });
  });

  it('opens a BJJ session on the mat screen, not the set logger', async () => {
    // The failure this pins is silent: a BJJ class pushed into the strength
    // logger renders "Sets 0 · Reps 0 · Volume —" over an empty list and
    // throws nothing.
    mockListLocalSessions.mockResolvedValue([session({ id: 'b1', sport: 'bjj', name: 'Gi class' })]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('today-logged-b1'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/bjj/session/[id]', params: { id: 'b1' } });
  });

  it('opens a run on the running screen', async () => {
    mockModules = [strength, bjj, nutrition, running];
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'r1', sport: 'running', name: 'Easy 5k' }),
    ]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('today-logged-r1'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/running/[id]', params: { id: 'r1' } });
  });

  it('lists every sport the day carried, newest first', async () => {
    mockModules = [strength, bjj, nutrition, running];
    const noon = new Date(`${todayKey()}T12:00:00`).getTime();
    // Deliberately handed OLDEST first, so the order asserted below can only
    // come from the selection's own sort.
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'lift', started_at: new Date(noon - 5 * 3_600_000).toISOString() }),
      session({ id: 'run', sport: 'running', started_at: new Date(noon).toISOString() }),
      session({ id: 'roll', sport: 'bjj', started_at: new Date(noon + 6 * 3_600_000).toISOString() }),
    ]);
    await render(<TodayScreen />);

    await screen.findByTestId('today-logged-roll');
    // Order, not merely presence: the evening class is what the athlete came
    // back to review, and it belongs at the top.
    expect(
      screen.getAllByTestId(/^today-logged-(roll|run|lift)$/).map((n) => n.props.testID),
    ).toEqual(['today-logged-roll', 'today-logged-run', 'today-logged-lift']);
  });

  it('does not repeat the session the resume card is already showing', async () => {
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'open', ended_at: null }),
      session({ id: 'earlier' }),
    ]);
    await render(<TodayScreen />);

    expect(await screen.findByTestId('resume-session')).toBeTruthy();
    expect(screen.queryByTestId('today-logged-open')).toBeNull();
    expect(screen.getByTestId('today-logged-earlier')).toBeTruthy();
  });

  it('a second open session says it is running, and says only that', async () => {
    // Two open sessions is reachable (Plan and web both start one with no
    // active-session guard). The newest is the resume card; the older is a
    // row — and it has SETS, so this pins that the row and its spoken label
    // agree. Raised in review: the label used to append set and tonnage
    // figures the row deliberately does not show.
    const noon = new Date(`${todayKey()}T12:00:00`).getTime();
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'newest-open', ended_at: null }),
      session({
        id: 'older-open',
        name: 'Legs',
        ended_at: null,
        started_at: new Date(noon - 5 * 3_600_000).toISOString(),
        sets: [
          {
            exercise_id: 'ex1',
            position: 0,
            set_type: 'working',
            completed: true,
            reps: 5,
            weight_kg: 100,
            rir: null,
            rpe: null,
            seconds: null,
            distance_m: null,
            notes: '',
          },
        ] as Session['sets'],
      }),
    ]);
    await render(<TodayScreen />);

    const row = await screen.findByTestId('today-logged-older-open');
    expect(within(row).getByText('In progress')).toBeTruthy();
    // The measures the session really has, absent from BOTH the row and the
    // label — a "1 set" a sighted athlete cannot see must not be spoken.
    expect(within(row).queryByText(/set/)).toBeNull();
    expect(row.props.accessibilityLabel).toBe('Legs, Strength, in progress. Open the session.');
  });

  it('the way out goes to the full history, and Progress keeps its own route', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 's1' })]);
    await render(<TodayScreen />);

    await fireEvent.press(await screen.findByTestId('today-logged-all'));
    expect(mockPush).toHaveBeenCalledWith('/session/history');
    // Unchanged by this block: the week strip still opens Progress, so the
    // route the ticket describes is added to rather than replaced.
    await fireEvent.press(screen.getByTestId('week-strip-review'));
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/progress');
  });

  // ── the browsed day ──────────────────────────────────────────────────────
  //
  // Today can display a PAST day (N430/#692), and the rows have to belong to
  // the day being shown. A version keyed on real today passes every test above
  // and fails every one below.

  it('shows the browsed day’s sessions and none of today’s', async () => {
    const noonYesterday = new Date(`${dayFromNow(-1)}T12:00:00`);
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'today-lift' }),
      session({
        id: 'yesterday-roll',
        sport: 'bjj',
        name: 'Gi class',
        started_at: noonYesterday.toISOString(),
        ended_at: new Date(noonYesterday.getTime() + 3_600_000).toISOString(),
      }),
    ]);
    await render(<TodayScreen />);

    // Today first — so an empty list after stepping cannot pass for the wrong
    // reason (a broken section renders nothing on every day).
    expect(await screen.findByTestId('today-logged-today-lift')).toBeTruthy();
    expect(screen.queryByTestId('today-logged-yesterday-roll')).toBeNull();

    await fireEvent.press(screen.getByTestId('today-day-prev'));

    expect(await screen.findByTestId('today-logged-yesterday-roll')).toBeTruthy();
    expect(screen.queryByTestId('today-logged-today-lift')).toBeNull();
  });

  it('drops the section entirely on a browsed day that logged nothing', async () => {
    mockListLocalSessions.mockResolvedValue([session({ id: 'today-lift' })]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-logged-today-lift');

    await fireEvent.press(screen.getByTestId('today-day-prev'));

    await waitFor(() => expect(screen.queryByTestId('today-logged')).toBeNull());
    // And comes back on the way home, so the disappearance is the day and not
    // a section that unmounted for good.
    await fireEvent.press(screen.getByTestId('today-day-next'));
    expect(await screen.findByTestId('today-logged-today-lift')).toBeTruthy();
  });

  it('opens the BROWSED day’s session, not a same-named one from today', async () => {
    const noonYesterday = new Date(`${dayFromNow(-1)}T12:00:00`);
    mockListLocalSessions.mockResolvedValue([
      session({ id: 'today-lift', name: 'Legs' }),
      session({
        id: 'yesterday-lift',
        name: 'Legs',
        started_at: noonYesterday.toISOString(),
        ended_at: new Date(noonYesterday.getTime() + 3_600_000).toISOString(),
      }),
    ]);
    await render(<TodayScreen />);
    await screen.findByTestId('today-logged-today-lift');

    await fireEvent.press(screen.getByTestId('today-day-prev'));
    await fireEvent.press(await screen.findByTestId('today-logged-yesterday-lift'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/session/[id]',
      params: { id: 'yesterday-lift' },
    });
    expect(mockPush).not.toHaveBeenCalledWith({
      pathname: '/session/[id]',
      params: { id: 'today-lift' },
    });
  });
});
