/**
 * Health Connect enrichment orchestration (N478), against a real SQLite
 * database — same discipline as `healthkitSync.test.ts`: `../db` is
 * redirected to a migrated fixture (the real `local_sessions` and
 * `health_connect_enrichment` tables, not a mock standing in for either),
 * while `../healthConnect` (the native boundary — covered by nothing this
 * environment can run, see that module's doc comment), the network half of
 * `../biometric` (formerly `../biometricApi`, consolidated by N485/#837) and
 * `../profile` are replaced with controllable fakes. The PURE half of
 * `../biometric` (`hrMaxFromDateOfBirth`, `selectEnrichmentCandidates`, ...)
 * stays real via `jest.requireActual`, same as `biometricSync.test.ts`'s own
 * pattern — the decision under test here is the one the app actually ships.
 */

/*
  Real imports first, jest.mock calls after — see healthkitSync.test.ts's own
  note on why this is safe despite `import/first` reading oddly here.
*/
import { migratedFixture, type FixtureDb } from './support/sqlite';
import { upsert, type LocalSession } from '../sessionStore';
import { HealthConnectPermissionError, type HeartRateReading, type Vo2MaxReading } from '../healthConnect';
import type { SessionMetrics } from '../biometric';
import {
  enrichHealthConnectSessionNow,
  readHealthConnectImportEnabled,
  syncHealthConnectBiometrics,
  writeHealthConnectImportEnabled,
} from '../healthConnectSync';
import { dayString } from '../calendar';
import { readHealthConnectRefusals, recordHealthConnectPassRefusals } from '../healthConnectRefusals';
import { PREF_HEALTH_CONNECT_REFUSED, readPref } from '../prefs';
import {
  localStepsView,
  recordStepsOutcome,
  writeStepsAsked,
  type StepSource,
  type StepsOutcome,
} from '../steps';

const FROZEN_NOW = new Date('2026-09-05T12:00:00.000Z');

/**
 * Every fixture timestamp below is derived from `FROZEN_NOW` rather than
 * written out, so the file is date-PROOF and not merely date-pinned. That
 * difference is the whole point of H47: a hardcoded fixture that happens to
 * sit inside today's window is one calendar page away from not doing, which
 * is how this file, `planSync` and `nutritionTrendScreen` all broke. Move
 * `FROZEN_NOW` to any instant — a year out, ten years out — and every
 * assertion here still holds. That is the property worth having, and the one
 * the next reader can check in a single edit.
 *
 * At the default `FROZEN_NOW` these resolve to the timestamps the file used
 * to hardcode, so the fixtures' relationships are unchanged: the sample falls
 * inside its session, the after-end reading falls outside it, and both days
 * sit well inside `CANDIDATE_LOOKBACK_DAYS` (30).
 */
const beforeNow = (minutes: number) =>
  new Date(FROZEN_NOW.getTime() - minutes * 60_000).toISOString();

const DAY = 1440;
const DAY1_START = beforeNow(4 * DAY + 300);
const DAY1_SAMPLE = beforeNow(4 * DAY + 285); // inside DAY1_START..DAY1_END
const DAY1_END = beforeNow(4 * DAY + 240);
const DAY1_AFTER_END = beforeNow(4 * DAY + 180); // deliberately outside the session
const DAY2_START = beforeNow(3 * DAY + 300);
const DAY2_END = beforeNow(3 * DAY + 240);

/**
 * The fixture athlete's birthday, derived too — and this one is the subtle
 * member of the set. HRmax is seeded from `220 − age` (`lib/biometric.ts`),
 * so a hardcoded date of birth against a movable clock means the athlete has
 * a birthday every time `FROZEN_NOW` moves and every HRmax assertion shifts
 * by one. Found exactly that way: moving the clock a year turned three
 * `expect(... 190 ...)` into 189.
 *
 * One day before the anniversary, so the birthday has just passed and the age
 * is exactly 30 whatever instant `FROZEN_NOW` names — including a 29 February
 * one, where this lands on the 28th.
 */
const DOB_AGE_YEARS = 30;
const FIXTURE_DOB = new Date(
  Date.UTC(
    FROZEN_NOW.getUTCFullYear() - DOB_AGE_YEARS,
    FROZEN_NOW.getUTCMonth(),
    FROZEN_NOW.getUTCDate() - 1,
  ),
)
  .toISOString()
  .slice(0, 10);

let mockFixture: FixtureDb;
jest.mock('../db', () => {
  const real = jest.requireActual('../db');
  return { ...real, getDb: async () => mockFixture };
});

let mockSupported = true;
let mockHeartRateReadings: HeartRateReading[] = [];
let mockVo2MaxReadings: Vo2MaxReading[] = [];
const mockRequestAuth = jest.fn().mockResolvedValue(true);
/** W19/#985 — the same opt-in store the iOS suite uses: when set, every
 *  heart-rate read is filtered by ITS OWN window, so a test can distinguish
 *  the workout window from the session's own. Null keeps the pre-W19
 *  behaviour (every read returns the same list) for every test that predates
 *  this ticket. */
let mockHRStore: HeartRateReading[] | null = null;
const mockQueryHeartRate = jest.fn((startedAt: string, endedAt: string) => {
  if (!mockHRStore) return Promise.resolve(mockHeartRateReadings);
  const from = new Date(startedAt).getTime();
  const to = new Date(endedAt).getTime();
  return Promise.resolve(
    mockHRStore.filter((r) => {
      const t = new Date(r.time).getTime();
      return t >= from && t <= to;
    }),
  );
});
const mockQueryVo2Max = jest.fn((_since: string, _until: string) =>
  Promise.resolve(mockVo2MaxReadings),
);
/** W15/#944 — what the walk/hike read does this pass: resolve empty, or
 *  reject with whatever is set here (a `HealthConnectPermissionError` to
 *  simulate a refused grant, a plain Error for anything transient). */
let mockExerciseRejectsWith: unknown = null;
const mockQueryExercise = jest.fn((_since: string, _until: string) =>
  mockExerciseRejectsWith ? Promise.reject(mockExerciseRejectsWith) : Promise.resolve([]),
);
/** Same shape for the heart-rate read, so a refused HeartRate grant can be
 *  simulated without disturbing `mockHeartRateReadings`'s happy path. */
let mockHeartRateRejectsWith: unknown = null;
/** W19/#985 — what Health Connect's `ExerciseSession` store holds for THIS
 *  pass's workout-window lookup (a different read from the walk/hike
 *  detection one above, which stays `mockQueryExercise`). `[]` is "the watch
 *  knows no workout", the shape every pre-W19 test assumes. */
let mockExerciseWindows: { start: string; end: string }[] = [];
let mockExerciseWindowsRejectsWith: unknown = null;
const mockQueryExerciseWindows = jest.fn((_since: string, _until: string) =>
  Promise.resolve(mockExerciseWindows),
);
/** N569: what the steps read answers this pass — an outcome, or an Error to throw. */
let mockStepsOutcome: StepsOutcome | Error = { kind: 'steps', steps: 0 };
const mockQuerySteps = jest.fn((_window: unknown) =>
  mockStepsOutcome instanceof Error ? Promise.reject(mockStepsOutcome) : Promise.resolve(mockStepsOutcome),
);
/** N569: which platform owns steps. jest-expo runs as iOS, so the Android pass
 *  would never read steps here without this; one test sets it back to iOS to
 *  prove the pass then keeps its hands off HealthKit's reading. */
let mockStepPlatform: StepSource | null = 'health_connect';
jest.mock('../steps', () => ({
  ...jest.requireActual('../steps'),
  platformStepSource: () => mockStepPlatform,
}));
/** N527: makes the pass's refusal write fail, to prove the pass still never throws. */
let mockRecordRefusalsRejects = false;
jest.mock('../healthConnectRefusals', () => {
  const real = jest.requireActual('../healthConnectRefusals');
  return {
    ...real,
    recordHealthConnectPassRefusals: (...args: unknown[]) =>
      mockRecordRefusalsRejects
        ? Promise.reject(new Error('simulated prefs write failure'))
        : real.recordHealthConnectPassRefusals(...args),
  };
});
jest.mock('../healthConnect', () => {
  const real = jest.requireActual('../healthConnect');
  return {
    ...real,
    isHealthConnectSupported: () => Promise.resolve(mockSupported),
    requestHealthConnectReadAuthorization: (options?: { includeSteps?: boolean }) => mockRequestAuth(options),
    queryHealthConnectSteps: (window: unknown) => mockQuerySteps(window),
    queryHeartRateSamples: (startedAt: string, endedAt: string) =>
      mockHeartRateRejectsWith
        ? Promise.reject(mockHeartRateRejectsWith)
        : mockQueryHeartRate(startedAt, endedAt),
    queryVo2MaxReadings: (since: string, until: string) => mockQueryVo2Max(since, until),
    queryOtherExerciseSessions: (since: string, until: string) => mockQueryExercise(since, until),
    queryExerciseSessionWindows: (since: string, until: string) =>
      mockExerciseWindowsRejectsWith
        ? Promise.reject(mockExerciseWindowsRejectsWith)
        : mockQueryExerciseWindows(since, until),
  };
});

/** Controls what `computeSessionMetrics` reports back — the server is
 *  authoritative on `hr_source`/`sample_count`, so tests set this directly
 *  rather than deriving it from the uploaded samples. */
let mockComputedMetrics: Partial<SessionMetrics> = {};
let mockComputeThrows: string | null = null;
let mockPutSamplesThrows = false;
const mockPutSamples = jest.fn((...args: unknown[]) => {
  if (mockPutSamplesThrows) return Promise.reject(new Error('simulated PutSamples failure'));
  const samples = args[1] as unknown[];
  return Promise.resolve(samples);
});
const defaultComputeSessionMetrics = (...args: unknown[]) => {
  const sessionID = args[1] as string;
  if (mockComputeThrows === sessionID) return Promise.reject(new Error('simulated compute failure'));
  return Promise.resolve({
    session_id: sessionID,
    avg_hr_bpm: null,
    max_hr_bpm: null,
    trimp: null,
    active_kcal: null,
    hr_max_bpm: null,
    hr_max_source: null,
    time_in_zones: {},
    hr_source: 'none',
    sample_count: 0,
    hr_window_start: new Date().toISOString(),
    hr_window_end: new Date().toISOString(),
    computed_at: new Date().toISOString(),
    rule_version: 1,
    ...mockComputedMetrics,
  } satisfies SessionMetrics);
};
/** Re-applied in the file-level `beforeEach` below, because a `describe` that
 *  installs its own `mockImplementation` would otherwise leak it into every
 *  test declared after it — `mockClear` resets calls, not implementations.
 *  W19/#985's own block does exactly that, and two unrelated tests failed on
 *  it before this was hoisted. */
const mockComputeSessionMetrics = jest.fn(defaultComputeSessionMetrics);
jest.mock('../biometric', () => {
  const real = jest.requireActual('../biometric');
  return {
    ...real,
    putBiometricSamples: (...args: unknown[]) => mockPutSamples(...args),
    computeSessionMetrics: (...args: unknown[]) => mockComputeSessionMetrics(...args),
  };
});

let mockDateOfBirth: string | null = FIXTURE_DOB;
let mockProfileThrows = false;
jest.mock('../profile', () => ({
  getProfile: () =>
    mockProfileThrows
      ? Promise.reject(new Error('simulated profile fetch failure'))
      : Promise.resolve({ date_of_birth: mockDateOfBirth }),
}));

const USER = 'user_hc_1';
const getToken = async () => 'fake-token';

function heartRateReading(overrides: Partial<HeartRateReading> = {}): HeartRateReading {
  return {
    id: `hc:hr:rec-1:${DAY1_SAMPLE}`,
    time: DAY1_SAMPLE,
    beatsPerMinute: 140,
    dataOrigin: 'com.garmin.android.apps.connectmobile',
    ...overrides,
  };
}

/** Seeds a finished, server-confirmed ("remote") session directly — the
 *  shape `syncHealthConnectBiometrics`'s own candidate query needs, without
 *  going through the full start/finish/push flow this test isn't about. */
async function seedFinishedRemoteSession(
  id: string,
  startedAt: string,
  endedAt: string,
): Promise<void> {
  const session: LocalSession = {
    id,
    user_id: USER,
    workout_id: null,
    sport: 'bjj',
    name: 'Session',
    intent: 'normal',
    started_at: startedAt,
    ended_at: endedAt,
    notes: '',
    sets: [],
    created_at: startedAt,
    updated_at: startedAt,
    dirty: false,
  };
  await upsert(session, USER, false, true);
}

/**
 * H47 — this file's fixtures USED TO sit on an absolute 2026-09-01/02 while
 * `collectCandidates` only looks back `CANDIDATE_LOOKBACK_DAYS` (30) from
 * `now` (`lib/healthConnectSync.ts:105`). So the calendar alone decided the
 * result: from roughly 2026-10-01 they fell outside the window, every
 * candidate query returned nothing, and 10 of these 46 tests failed with
 * `attempted: 0` and "Number of calls: 0".
 *
 * They are now derived from `FROZEN_NOW` — see the constants above — so the
 * clock and the fixtures move together and the file is date-proof rather
 * than re-pinned to a date that would age out in its turn.
 *
 * That `attempted: 0` signature normally means CPU contention in this repo.
 * Here it did not, and the distinguishing check is cheap: it reproduces under
 * `--runInBand` in isolation, where contention cannot be the explanation.
 *
 * Neither this file nor `healthConnectSync.ts` uses a timer, so faking them
 * costs nothing here — the `doNotFake` list is `planSync.test.ts`'s, kept
 * identical because the awaited work is the same real-SQLite fixture and it
 * resolves through microtasks.
 */
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
  jest.setSystemTime(FROZEN_NOW);
  // The canary `planSync.test.ts` established: this file fakes `setTimeout`
  // too, so a test added here that awaits a real timer would hang to the 15s
  // timeout with no explanation, and a future jest that changes the
  // fakeable-API list would silently alter that. Asserted, not assumed.
  expect('clock' in Date).toBe(true);
  expect('clock' in setTimeout).toBe(true);
});
afterEach(() => {
  jest.useRealTimers();
});

beforeEach(async () => {
  mockFixture = await migratedFixture();
  mockSupported = true;
  mockHeartRateReadings = [];
  mockVo2MaxReadings = [];
  mockComputedMetrics = {};
  mockComputeThrows = null;
  mockPutSamplesThrows = false;
  mockDateOfBirth = FIXTURE_DOB;
  mockProfileThrows = false;
  mockExerciseRejectsWith = null;
  mockHeartRateRejectsWith = null;
  mockExerciseWindows = [];
  mockExerciseWindowsRejectsWith = null;
  mockHRStore = null;
  mockQueryExerciseWindows.mockClear();
  mockQueryExercise.mockClear();
  mockRequestAuth.mockClear();
  mockQueryHeartRate.mockClear();
  mockQueryVo2Max.mockClear();
  mockPutSamples.mockClear();
  mockComputeSessionMetrics.mockClear();
  mockComputeSessionMetrics.mockImplementation(defaultComputeSessionMetrics);
  mockStepsOutcome = { kind: 'steps', steps: 0 };
  mockStepPlatform = 'health_connect';
  mockQuerySteps.mockClear();
  mockRecordRefusalsRejects = false;
});

/**
 * W19/#985 on Android — `ExerciseSessionRecord` is what Health Connect calls
 * the watch's own workout, and it has been readable since N479/#824, so this
 * is parity with the iOS side rather than a new permission. Same three
 * behaviours, same pure decisions (`lib/hrWorkoutWindow.ts`,
 * `hrSampleCoverage`); only the native boundary differs.
 */
describe('syncHealthConnectBiometrics — the watch\'s own window (W19/#985)', () => {
  // Anchored to FROZEN_NOW, not Date.now(): a describe body is evaluated at
  // collection time, before any beforeEach has frozen the clock, so
  // `Date.now()` here is the real one and the session would sit months in
  // the future relative to the code under test.
  const sessionEnd = new Date(FROZEN_NOW.getTime() - 3 * 60 * 60 * 1000);
  const sessionStart = new Date(sessionEnd.getTime() - 90 * 60_000);
  const offset = (minutes: number) => new Date(sessionStart.getTime() + minutes * 60_000);

  function reading(minute: number, bpm: number): HeartRateReading {
    return heartRateReading({
      id: `hc:hr:w19:${minute}`,
      time: offset(minute).toISOString(),
      beatsPerMinute: bpm,
    });
  }

  async function theSession(id = 'w19') {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession(id, sessionStart.toISOString(), sessionEnd.toISOString());
    return id;
  }

  beforeEach(() => {
    // The server is authoritative on the result; derive it from what was
    // actually uploaded so a test does not have to restate it.
    mockComputeSessionMetrics.mockImplementation((...args: unknown[]) => {
      const uploaded = (mockPutSamples.mock.calls.at(-1)?.[1] as unknown[] | undefined) ?? [];
      return Promise.resolve({
        session_id: args[1] as string,
        hr_source: uploaded.length > 0 ? 'window' : 'none',
        sample_count: uploaded.length,
      } as unknown as SessionMetrics);
    });
  });

  it("reads the exercise session's own window when Health Connect knows one, and sends it as the override", async () => {
    const id = await theSession();
    // The class really ran 37 minutes after the logged start and 36 past its
    // end — the incident's own offsets, on the other platform.
    mockExerciseWindows = [{ start: offset(37).toISOString(), end: offset(125).toISOString() }];
    mockHRStore = [
      ...Array.from({ length: 37 }, (_, m) => reading(m, 104)), // pre-class background
      ...Array.from({ length: 89 }, (_, i) => reading(37 + i, 150)), // the class itself
    ];

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockComputeSessionMetrics).toHaveBeenCalledWith(getToken, id, expect.any(Number), 'estimated', 'window', {
      start: offset(37).toISOString(),
      end: offset(125).toISOString(),
    });
    const uploaded = mockPutSamples.mock.calls[0][1] as { value: number }[];
    expect(uploaded.every((x) => x.value === 150)).toBe(true);
  });

  it('leaves a thin result retryable, and records the coverage that says so', async () => {
    const id = await theSession();
    mockExerciseWindows = [];
    mockHRStore = Array.from({ length: 37 }, (_, m) => reading(m, 104)); // stops 53 minutes early

    await syncHealthConnectBiometrics(USER, getToken);

    const [row] = await mockFixture.getAllAsync<{ hr_source: string; coverage: string }>(
      `SELECT hr_source, coverage FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      id,
    );
    expect(row.hr_source).toBe('window');
    expect(row.coverage).toBe('thin');

    // A second pass, past the cooldown, asks again — the property the iOS
    // side proves through `sessionsNeedingBiometricSync`; on Android the
    // same decision is made in memory by `selectEnrichmentCandidates`.
    await mockFixture.runAsync(
      `UPDATE health_connect_enrichment SET attempted_at = ? WHERE user_id = ? AND session_id = ?`,
      new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      USER,
      id,
    );
    mockComputeSessionMetrics.mockClear();
    await syncHealthConnectBiometrics(USER, getToken);
    expect(mockComputeSessionMetrics).toHaveBeenCalledTimes(1);
  });

  it('an exercise session whose own heart rate is THIN never beats a dense read of the logged window', async () => {
    // The Android twin of `lib/__tests__/biometricSync.test.ts`'s test of the
    // same name — found in review, and the same trap on both platforms: a
    // workout that passes both admission bars but holds barely any heart
    // rate must not short-circuit past the dense answer the very next step
    // finds, or the session is stuck on it for good.
    const id = await theSession();
    mockExerciseWindows = [{ start: offset(-40).toISOString(), end: offset(50).toISOString() }];
    mockHRStore = Array.from({ length: 91 }, (_, m) => reading(m, 150));

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockComputeSessionMetrics).toHaveBeenCalledWith(
      getToken,
      id,
      expect.any(Number),
      'estimated',
      'window',
      null,
    );
    const [row] = await mockFixture.getAllAsync<{ coverage: string }>(
      `SELECT coverage FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      id,
    );
    expect(row.coverage).toBe('plausible');
  });

  it('a densely-covered session is terminal after one pass', async () => {
    const id = await theSession();
    mockHRStore = Array.from({ length: 91 }, (_, m) => reading(m, 150));

    await syncHealthConnectBiometrics(USER, getToken);
    const [row] = await mockFixture.getAllAsync<{ coverage: string }>(
      `SELECT coverage FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      id,
    );
    expect(row.coverage).toBe('plausible');

    mockComputeSessionMetrics.mockClear();
    await syncHealthConnectBiometrics(USER, getToken);
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();
  });

  it('reports a REFUSED ExerciseSession grant rather than reading it as "no workout" (W15/#944)', async () => {
    await theSession();
    mockExerciseWindowsRejectsWith = new HealthConnectPermissionError('ExerciseSession');
    mockHRStore = [];

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toContain('ExerciseSession');
    // ...and the ledger is left alone, so a later grant picks the session up.
    const rows = await mockFixture.getAllAsync(
      `SELECT session_id FROM health_connect_enrichment WHERE user_id = ?`,
      USER,
    );
    expect(rows).toEqual([]);
  });
});

describe('the settings toggle', () => {
  it('defaults to off', async () => {
    expect(await readHealthConnectImportEnabled(USER)).toBe(false);
  });

  it('round-trips on and off', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    expect(await readHealthConnectImportEnabled(USER)).toBe(true);
    await writeHealthConnectImportEnabled(USER, false);
    expect(await readHealthConnectImportEnabled(USER)).toBe(false);
  });

  it('is scoped per user, like every other local preference', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    expect(await readHealthConnectImportEnabled('somebody_else')).toBe(false);
  });
});

describe('syncHealthConnectBiometrics', () => {
  it('does nothing while the toggle is off', async () => {
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.attempted).toBe(0);
    expect(mockPutSamples).not.toHaveBeenCalled();
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();
  });

  it('does nothing when this binary has no Health Connect module', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    mockSupported = false;
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);

    const result = await syncHealthConnectBiometrics(USER, getToken);
    expect(result.attempted).toBe(0);
    expect(mockQueryHeartRate).not.toHaveBeenCalled();
  });

  it('uploads heart-rate samples and computes session metrics for a finished, synced session', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.attempted).toBe(1);
    expect(mockPutSamples).toHaveBeenCalledTimes(1);
    const [, samples] = mockPutSamples.mock.calls[0];
    expect(samples).toEqual([
      expect.objectContaining({
        id: `hc:hr:rec-1:${DAY1_SAMPLE}`,
        metric_type: 'heart_rate',
        source: 'garmin',
        source_platform: 'health_connect',
        value: 140,
        unit: 'bpm',
        measured_at: DAY1_SAMPLE,
      }),
    ]);

    expect(mockComputeSessionMetrics).toHaveBeenCalledWith(getToken, 's1', 190, 'estimated', 'window', null);

    const ledger = await mockFixture.getAllAsync<{ hr_source: string; sample_count: number }>(
      `SELECT hr_source, sample_count FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      's1',
    );
    expect(ledger).toEqual([{ hr_source: 'window', sample_count: 1 }]);
  });

  it("records hr_source: 'none' when Health Connect has zero samples for the window — never fabricated", async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [];
    mockComputedMetrics = { hr_source: 'none', sample_count: 0 };

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockPutSamples).not.toHaveBeenCalled(); // nothing to upload
    // Still asked the backend to compute — it is the authority on the
    // result, and doing so is what gives the athlete a real "none" row
    // rather than one that silently never exists.
    expect(mockComputeSessionMetrics).toHaveBeenCalledWith(getToken, 's1', 190, 'estimated', 'window', null);

    const ledger = await mockFixture.getAllAsync<{ hr_source: string }>(
      `SELECT hr_source FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      's1',
    );
    expect(ledger).toEqual([{ hr_source: 'none' }]);
  });

  it('does not re-enrich a session already holding real (window) evidence', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };

    await syncHealthConnectBiometrics(USER, getToken);
    mockPutSamples.mockClear();
    mockComputeSessionMetrics.mockClear();

    const second = await syncHealthConnectBiometrics(USER, getToken);

    expect(second.attempted).toBe(0);
    expect(mockPutSamples).not.toHaveBeenCalled();
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();
  });

  it('uploads samples but skips ComputeMetrics — and leaves the ledger retryable — when no HRmax is available', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockDateOfBirth = null; // no HRmax derivable

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockPutSamples).toHaveBeenCalledTimes(1); // raw data is still worth having
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled(); // nothing valid to compute with

    const ledger = await mockFixture.getAllAsync<{ hr_source: string }>(
      `SELECT hr_source FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      's1',
    );
    // Recorded as 'none', not 'window' — there is no server-confirmed
    // result to persist, and 'none' keeps the retry window open in case
    // the athlete adds a date of birth in the next few days.
    expect(ledger).toEqual([{ hr_source: 'none' }]);
  });

  it('a profile fetch failure degrades to "no HRmax this pass" rather than throwing the whole sync', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockProfileThrows = true;

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.attempted).toBe(1);
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();
  });

  it('one session failing to sync does not lose an already-succeeded session in the same pass, and leaves no ledger row for the failure', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('good', DAY1_START, DAY1_END);
    await seedFinishedRemoteSession('fails', DAY2_START, DAY2_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };
    mockComputeThrows = 'fails';

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.attempted).toBe(1); // only the good one counted

    const rows = await mockFixture.getAllAsync<{ session_id: string }>(
      `SELECT session_id FROM health_connect_enrichment WHERE user_id = ?`,
      USER,
    );
    expect(rows.map((r) => r.session_id)).toEqual(['good']);
  });

  it('stops mid-pass, before writing anything more, once `stillCurrent` reports the identity has moved on', async () => {
    // frontend-reviewer's finding: a sign-out + different sign-in landing
    // inside an in-flight await could otherwise authenticate a later
    // putBiometricSamples/computeSessionMetrics call as the NEW athlete
    // while this loop is still reasoning about the OLD one's sessions.
    await writeHealthConnectImportEnabled(USER, true);
    // Candidates are read most-recent-started-first (`ORDER BY started_at
    // DESC`), so 'newer' is what the loop reaches on its FIRST iteration —
    // named for processing order, not chronology, to keep the assertions
    // below honest about what actually ran.
    await seedFinishedRemoteSession('older', DAY1_START, DAY1_END);
    await seedFinishedRemoteSession('newer', DAY2_START, DAY2_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };
    mockVo2MaxReadings = [
      {
        id: 'hc:vo2:rec-9',
        time: DAY1_AFTER_END,
        vo2MillilitersPerMinuteKilogram: 45.2,
        dataOrigin: 'com.garmin.android.apps.connectmobile',
      },
    ];

    let calls = 0;
    const stillCurrent = () => {
      calls++;
      return calls === 1; // true for the first iteration only
    };

    const result = await syncHealthConnectBiometrics(USER, getToken, { stillCurrent });

    expect(result.attempted).toBe(1); // 'older' and VO2max never ran
    expect(mockComputeSessionMetrics).toHaveBeenCalledTimes(1);
    expect(mockComputeSessionMetrics).toHaveBeenCalledWith(getToken, 'newer', 190, 'estimated', 'window', null);
    // VO2max is the LAST network call this pass makes — confirms the guard
    // covers it too, not only the per-session loop.
    expect(mockPutSamples).not.toHaveBeenCalledWith(
      getToken,
      expect.arrayContaining([expect.objectContaining({ metric_type: 'vo2_max' })]),
    );
  });

  it('runs the whole pass normally when no `stillCurrent` is supplied (the shape every other test in this file calls it with)', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.attempted).toBe(1);
  });

  it('imports VO2max as a profile-level trend, independent of any session', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    // No sessions at all — VO2max import must not depend on having one.
    mockVo2MaxReadings = [
      {
        id: 'hc:vo2:rec-9',
        time: DAY1_AFTER_END,
        vo2MillilitersPerMinuteKilogram: 45.2,
        dataOrigin: 'com.garmin.android.apps.connectmobile',
      },
    ];

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockPutSamples).toHaveBeenCalledWith(
      getToken,
      expect.arrayContaining([
        expect.objectContaining({
          id: 'hc:vo2:rec-9',
          metric_type: 'vo2_max',
          value: 45.2,
          source: 'garmin',
        }),
      ]),
    );
  });

  it('scopes candidates and the ledger per user', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeHealthConnectImportEnabled('other_user', true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];

    await syncHealthConnectBiometrics('other_user', getToken);

    expect(mockComputeSessionMetrics).not.toHaveBeenCalled(); // s1 belongs to USER, not other_user
  });
});

/**
 * W15/#944 — a refused Health Connect grant is REPORTED, not swallowed.
 *
 * The bug: `READ_EXERCISE` was never declared in the manifest, so every
 * `ExerciseSession` read threw a SecurityException that came back as `[]`,
 * and this function correctly did nothing with nothing. Walk/hike detection
 * was dead behind a Settings toggle that said it worked, and no assertion on
 * `attempted`, on the ledger, or on any mock could have seen it — they all
 * looked exactly like an athlete with no walks. These tests pin the one
 * thing that now differs: the pass says which record type was refused.
 */
describe('syncHealthConnectBiometrics — a refused grant is reported, not swallowed (W15/#944)', () => {
  it('reports ExerciseSession as not permitted, and still enriches heart rate in the same pass', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };
    mockExerciseRejectsWith = new HealthConnectPermissionError('ExerciseSession');

    const result = await syncHealthConnectBiometrics(USER, getToken);

    // The refusal is the pass's answer, by name...
    expect(result.notPermitted).toEqual(['ExerciseSession']);
    // ...and it cost the heart-rate half of the pass nothing: the walk read
    // is best-effort by design, and a refused one must stay that way.
    expect(result.attempted).toBe(1);
    expect(mockPutSamples).toHaveBeenCalledTimes(1);
    expect(mockComputeSessionMetrics).toHaveBeenCalledTimes(1);
  });

  it('does NOT report a transient exercise-read failure as a refusal', async () => {
    // The distinction is the whole fix. An IO error and a refused grant used
    // to be the same `[]`; they are now different, and only one of them is a
    // permission problem for somebody to act on.
    await writeHealthConnectImportEnabled(USER, true);
    mockExerciseRejectsWith = new Error('simulated transient read failure');

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toEqual([]);
  });

  it('reports nothing when every read is permitted', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toEqual([]);
    expect(mockQueryExercise).toHaveBeenCalledTimes(1);
  });

  it('reports a refused HeartRate grant ONCE and stops the per-session loop, leaving every ledger row untouched', async () => {
    // A refused HeartRate grant is identical for every candidate, so the
    // loop ends at the first rather than repeating the refusal per session
    // — and leaves all of them un-attempted, so a later grant picks up
    // every one.
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    await seedFinishedRemoteSession('s2', DAY2_START, DAY2_END);
    mockHeartRateRejectsWith = new HealthConnectPermissionError('HeartRate');

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toEqual(['HeartRate']);
    expect(result.attempted).toBe(0);
    expect(mockPutSamples).not.toHaveBeenCalled();
    const ledger = await mockFixture.getAllAsync<{ session_id: string }>(
      `SELECT session_id FROM health_connect_enrichment WHERE user_id = ?`,
      USER,
    );
    expect(ledger).toEqual([]);
  });

  it('lists each refused record type once, in the order encountered', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    mockExerciseRejectsWith = new HealthConnectPermissionError('ExerciseSession');
    mockHeartRateRejectsWith = new HealthConnectPermissionError('HeartRate');

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toEqual(['ExerciseSession', 'HeartRate']);
  });
});

describe('enrichHealthConnectSessionNow — W18/#957, the "Sync heart rate" button on Android', () => {
  // Hourly-tier session (five hours old): the pass refuses a second attempt
  // moments after the first; the button must not.
  // Anchored to FROZEN_NOW for the reason given on `sessionEnd` above — and
  // here it is load-bearing rather than tidy: the retry tier is chosen by the
  // session's AGE, so a real-clock fixture under a frozen code clock reads as
  // negative age, lands in the wrong tier, and the pass stops refusing the
  // second attempt this test exists to observe.
  const ended = new Date(FROZEN_NOW.getTime() - 5 * 60 * 60 * 1000).toISOString();
  const started = new Date(new Date(ended).getTime() - 30 * 60 * 1000).toISOString();
  const enrichable = (id: string) => ({ id, started_at: started, ended_at: ended });

  async function ledgerRow(sessionID: string): Promise<{ hr_source: string; sample_count: number } | null> {
    return mockFixture.getFirstAsync<{ hr_source: string; sample_count: number }>(
      `SELECT hr_source, sample_count FROM health_connect_enrichment WHERE user_id = ? AND session_id = ?`,
      USER,
      sessionID,
    );
  }

  beforeEach(async () => {
    await writeHealthConnectImportEnabled(USER, true);
  });

  it('bypasses the cooldown: the attempt the pass just refused runs, finds the data, and the ledger records window', async () => {
    await seedFinishedRemoteSession('hc-now-1', started, ended);
    mockHeartRateReadings = [];
    await syncHealthConnectBiometrics(USER, getToken);
    expect(mockComputeSessionMetrics).toHaveBeenCalledTimes(1);
    expect((await ledgerRow('hc-now-1'))?.hr_source).toBe('none');

    // The watch's companion pushed in the meantime. The pass is inside its
    // cooldown …
    mockComputeSessionMetrics.mockClear();
    mockPutSamples.mockClear();
    mockHeartRateReadings = [heartRateReading()];
    mockComputedMetrics = { hr_source: 'window', sample_count: 1 };
    await syncHealthConnectBiometrics(USER, getToken);
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();

    // … the button is not.
    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-1'));

    expect(outcome).toEqual({ status: 'found', sampleCount: 1 });
    expect(mockPutSamples).toHaveBeenCalledTimes(1);
    expect(mockComputeSessionMetrics).toHaveBeenCalledTimes(1);
    expect((await ledgerRow('hc-now-1'))?.hr_source).toBe('window');
  });

  it("reports 'none' when Health Connect still has nothing, and records the attempt", async () => {
    await seedFinishedRemoteSession('hc-now-2', started, ended);
    mockHeartRateReadings = [];

    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-2'));

    expect(outcome).toEqual({ status: 'none' });
    expect(mockPutSamples).not.toHaveBeenCalled();
    expect((await ledgerRow('hc-now-2'))?.hr_source).toBe('none');
  });

  it("reports 'sync_off' with the toggle off, and never reads Health Connect", async () => {
    await writeHealthConnectImportEnabled(USER, false);
    mockHeartRateReadings = [heartRateReading()];

    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-3'));

    expect(outcome).toEqual({ status: 'sync_off' });
    expect(mockQueryHeartRate).not.toHaveBeenCalled();
  });

  it("reports 'no_hrmax' without a date of birth — but still uploads the samples it found, exactly as the pass does", async () => {
    mockDateOfBirth = null;
    mockHeartRateReadings = [heartRateReading()];

    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-4'));

    expect(outcome).toEqual({ status: 'no_hrmax' });
    expect(mockPutSamples).toHaveBeenCalledTimes(1);
    expect(mockComputeSessionMetrics).not.toHaveBeenCalled();
    expect(await ledgerRow('hc-now-4')).toEqual({ hr_source: 'none', sample_count: 1 });
  });

  it("reports 'error' when the compute fails, and records nothing", async () => {
    mockHeartRateReadings = [heartRateReading()];
    mockComputeThrows = 'hc-now-5';

    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-5'));

    expect(outcome).toEqual({ status: 'error' });
    expect(await ledgerRow('hc-now-5')).toBeNull();
  });

  it("a refused HeartRate grant is an 'error' here too — the pass's Settings message is where that gets explained", async () => {
    mockHeartRateRejectsWith = new HealthConnectPermissionError('HeartRate');

    const outcome = await enrichHealthConnectSessionNow(USER, getToken, enrichable('hc-now-6'));

    expect(outcome).toEqual({ status: 'error' });
  });

  it('an unfinished session is refused up front, without a Health Connect read', async () => {
    const outcome = await enrichHealthConnectSessionNow(USER, getToken, { id: 'x', started_at: started, ended_at: null });
    expect(outcome).toEqual({ status: 'error' });
    expect(mockQueryHeartRate).not.toHaveBeenCalled();
  });
});

/**
 * N569/#1130 — steps ride the Health Connect pass: local-only, never requested
 * until the athlete asked, and a refused grant reported rather than swallowed.
 */
describe('steps ride the Health Connect pass (N569/#1130)', () => {
  const today = () => dayString(new Date());
  const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

  it('a refused Steps grant is recorded as refused and reported — and heart-rate enrichment still runs', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeStepsAsked(USER);
    mockStepsOutcome = new HealthConnectPermissionError('Steps');
    await seedFinishedRemoteSession('s1', hoursAgo(26), hoursAgo(25));
    mockHeartRateReadings = [heartRateReading()];

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toContain('Steps');
    expect(result.attempted).toBe(1);
    expect(await localStepsView(USER, today())).toMatchObject({ state: 'refused', source: 'health_connect' });
    expect(mockFixture.raw.prepare('SELECT count(*) AS n FROM daily_steps').get()).toEqual({ n: 0 });
  });

  it('never asked: "not_asked", and the access the pass requests does NOT include Steps', async () => {
    await writeHealthConnectImportEnabled(USER, true);

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockRequestAuth).toHaveBeenCalledWith({ includeSteps: false });
    expect(mockQuerySteps).not.toHaveBeenCalled();
    expect(await localStepsView(USER, today())).toMatchObject({ state: 'not_asked' });
  });

  it("once asked: requests Steps and stores today's count on the phone", async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeStepsAsked(USER);
    mockStepsOutcome = { kind: 'steps', steps: 6120 };

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(mockRequestAuth).toHaveBeenCalledWith({ includeSteps: true });
    expect(result.notPermitted).not.toContain('Steps');
    expect(await localStepsView(USER, today())).toMatchObject({
      state: 'read',
      today: { steps: 6120, source: 'health_connect' },
    });
  });

  it('permitted, but nothing on the phone records steps: no_data — not zero', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeStepsAsked(USER);
    mockStepsOutcome = { kind: 'no_data' };

    await syncHealthConnectBiometrics(USER, getToken);

    expect(await localStepsView(USER, today())).toMatchObject({ state: 'no_data' });
  });

  it('a transient failure writes nothing and is not reported as a refusal', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeStepsAsked(USER);
    mockStepsOutcome = Object.assign(new Error('native'), { code: 'IO_EXCEPTION' });

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).not.toContain('Steps');
    expect(await localStepsView(USER, today())).toEqual({ state: 'unknown' });
  });

  it("on an iPhone this pass never touches steps — it cannot overwrite HealthKit's reading with \"no source\"", async () => {
    mockStepPlatform = 'healthkit';
    mockSupported = false; // no Health Connect on an iPhone
    await recordStepsOutcome(USER, 'healthkit', { kind: 'steps', steps: 8412 }, new Date());

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockQuerySteps).not.toHaveBeenCalled();
    expect(await localStepsView(USER, today())).toMatchObject({
      state: 'read',
      today: { steps: 8412, source: 'healthkit' },
    });
  });
});

/**
 * N527/#949 — the pass's `notPermitted` is what Settings names under the
 * toggle, so WHEN the pass writes it is the rule: a pass that reached its reads
 * overwrites (an empty list included, which clears the line), and a pass that
 * never got there leaves the last real answer standing. Every "keeps" test
 * carries a positive control proving the reads really did not run, so the
 * stored value surviving is not the stored value merely never being touched
 * by a pass that failed some other way.
 */
describe('the pass records its answer for Settings (N527/#949)', () => {
  it('a pass that reached its reads records what Health Connect refused', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    mockExerciseRejectsWith = new HealthConnectPermissionError('ExerciseSession');

    await syncHealthConnectBiometrics(USER, getToken);

    expect(await readHealthConnectRefusals(USER)).toEqual(['ExerciseSession']);
  });

  it('a clean pass overwrites with an empty list — granting the permission clears the line', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await recordHealthConnectPassRefusals(USER, ['ExerciseSession', 'Vo2Max']);

    await syncHealthConnectBiometrics(USER, getToken);

    expect(await readPref(USER, PREF_HEALTH_CONNECT_REFUSED)).toBe('[]');
    expect(await readHealthConnectRefusals(USER)).toEqual([]);
  });

  it('toggle off: the pass never reaches the reads, and the previous answer stands', async () => {
    await recordHealthConnectPassRefusals(USER, ['ExerciseSession']);

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockQueryExercise).not.toHaveBeenCalled();
    expect(await readHealthConnectRefusals(USER)).toEqual(['ExerciseSession']);
  });

  it('no Health Connect on the phone: same — nothing asked, nothing overwritten', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    mockSupported = false;
    await recordHealthConnectPassRefusals(USER, ['HeartRate']);

    await syncHealthConnectBiometrics(USER, getToken);

    expect(mockQueryExercise).not.toHaveBeenCalled();
    expect(await readHealthConnectRefusals(USER)).toEqual(['HeartRate']);
  });

  it('a pass the identity check cut short records nothing — it never asked about VO2max', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await seedFinishedRemoteSession('s1', DAY1_START, DAY1_END);
    await recordHealthConnectPassRefusals(USER, ['Vo2Max']);

    await syncHealthConnectBiometrics(USER, getToken, { stillCurrent: () => false });

    // It did reach SOME reads (the walk read runs before the loop)...
    expect(mockQueryExercise).toHaveBeenCalledTimes(1);
    // ...but not VO2max, so a clean-looking partial list must not clear it.
    expect(mockQueryVo2Max).not.toHaveBeenCalled();
    expect(await readHealthConnectRefusals(USER)).toEqual(['Vo2Max']);
  });

  it('a Steps refusal is stored with the pass but never named on this line', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    await writeStepsAsked(USER);
    mockStepsOutcome = new HealthConnectPermissionError('Steps');

    const result = await syncHealthConnectBiometrics(USER, getToken);

    expect(result.notPermitted).toEqual(['Steps']);
    expect(JSON.parse((await readPref(USER, PREF_HEALTH_CONNECT_REFUSED)) ?? 'null')).toEqual(['Steps']);
    expect(await readHealthConnectRefusals(USER)).toEqual([]);
  });

  it('is per user: another account on the same phone reads nothing from this pass', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    mockExerciseRejectsWith = new HealthConnectPermissionError('ExerciseSession');

    await syncHealthConnectBiometrics(USER, getToken);

    expect(await readHealthConnectRefusals(USER)).toEqual(['ExerciseSession']);
    expect(await readHealthConnectRefusals('somebody_else')).toEqual([]);
  });

  it('a failed write still never throws out of the pass', async () => {
    await writeHealthConnectImportEnabled(USER, true);
    mockExerciseRejectsWith = new HealthConnectPermissionError('ExerciseSession');
    mockRecordRefusalsRejects = true;

    await expect(syncHealthConnectBiometrics(USER, getToken)).resolves.toMatchObject({
      notPermitted: ['ExerciseSession'],
    });
  });
});
