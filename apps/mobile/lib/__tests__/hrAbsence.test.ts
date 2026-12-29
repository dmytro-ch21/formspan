import { ApiError, OfflineError } from '../apiError';
import { RETRY_WINDOW_DAYS } from '../biometric';
import {
  autoSyncNowDue,
  hrAbsenceCopy,
  hrAbsenceState,
  hrMaxResolvedFrom,
  NO_HRMAX_SENTENCE,
  sessionHasHeartRate,
  syncNowButtonVisible,
  syncNowOutcomeCopy,
} from '../hrAbsence';

/**
 * W18/#957 — the no-HR card's state machine and its copy, proven apart from
 * the component (`components/__tests__/HRSessionReport.test.tsx` proves the
 * component renders whichever state this hands it).
 */

const now = new Date('2026-09-10T12:00:00.000Z');
const endedHoursAgo = (h: number) => new Date(now.getTime() - h * 60 * 60 * 1000).toISOString();

describe('hrAbsenceState', () => {
  /**
   * W27/#1298 — the reported bug: Apple Health sync ON, the iOS read grant
   * GIVEN, and no heart rate, because the profile has no date of birth.
   * `biometricSync.ts:384` returns before querying the health store on every
   * pass, so nothing is "checking" and nothing ever will be. The card said
   * VOLA would keep checking for RETRY_WINDOW_DAYS days, which was false.
   */
  it("is 'no_hrmax' when sync is on but HRmax cannot be resolved", () => {
    expect(
      hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(1), now, hrMaxResolved: false }),
    ).toBe('no_hrmax');
  });

  it("is 'no_hrmax' regardless of the session's age — the pass never runs, so the window is irrelevant", () => {
    // The bug's signature: a FRESH session reported 'checking' (a retry
    // schedule that is not running) and an OLD one reported 'gave_up' (a
    // search that never happened). Both are now the one true answer.
    for (const h of [0.5, 24, 24 * RETRY_WINDOW_DAYS * 3]) {
      expect(
        hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(h), now, hrMaxResolved: false }),
      ).toBe('no_hrmax');
    }
  });

  it("does NOT claim 'no_hrmax' when the HRmax lookup has not answered", () => {
    // `null` is "not known yet", which is also what an offline phone gets.
    // Telling an athlete in a gym dead spot that their date of birth is
    // missing would be the confident-wrong-answer this ticket is about.
    expect(
      hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(1), now, hrMaxResolved: null }),
    ).toBe('checking');
    expect(hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(1), now })).toBe('checking');
  });

  it("prefers 'sync_off' over 'no_hrmax' — the toggle is the nearer fix", () => {
    expect(
      hrAbsenceState({ syncOn: false, endedAt: endedHoursAgo(1), now, hrMaxResolved: false }),
    ).toBe('sync_off');
  });

  it("stays 'loading' while the toggle read is in flight, whatever HRmax says", () => {
    expect(
      hrAbsenceState({ syncOn: null, endedAt: endedHoursAgo(1), now, hrMaxResolved: false }),
    ).toBe('loading');
  });

  it("is 'loading' until the sync-toggle read answers", () => {
    expect(hrAbsenceState({ syncOn: null, endedAt: endedHoursAgo(1), now })).toBe('loading');
  });

  it("is 'sync_off' when sync is off, whatever the session's age", () => {
    expect(hrAbsenceState({ syncOn: false, endedAt: endedHoursAgo(1), now })).toBe('sync_off');
    expect(hrAbsenceState({ syncOn: false, endedAt: endedHoursAgo(24 * 30), now })).toBe('sync_off');
  });

  it("is 'checking' for a fresh session with sync on — the orchestrator is still on it", () => {
    expect(hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(0.1), now })).toBe('checking');
    expect(hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(24), now })).toBe('checking');
  });

  it("flips to 'gave_up' exactly where needsEnrichmentAttempt's window closes (inclusive bound)", () => {
    expect(hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(RETRY_WINDOW_DAYS * 24), now })).toBe('checking');
    const justPast = new Date(now.getTime() - RETRY_WINDOW_DAYS * 24 * 60 * 60 * 1000 - 1).toISOString();
    expect(hrAbsenceState({ syncOn: true, endedAt: justPast, now })).toBe('gave_up');
  });

  it("is 'loading' for a missing or unparseable end — never a confident sentence about nothing", () => {
    expect(hrAbsenceState({ syncOn: true, endedAt: null, now })).toBe('loading');
    expect(hrAbsenceState({ syncOn: true, endedAt: undefined, now })).toBe('loading');
    expect(hrAbsenceState({ syncOn: true, endedAt: 'not-a-date', now })).toBe('loading');
  });
});

describe('syncNowButtonVisible', () => {
  it('shows only when sync is on — checking or gave_up', () => {
    expect(syncNowButtonVisible('checking')).toBe(true);
    expect(syncNowButtonVisible('gave_up')).toBe(true);
    expect(syncNowButtonVisible('sync_off')).toBe(false);
    expect(syncNowButtonVisible('loading')).toBe(false);
  });
});

describe('hrAbsenceCopy', () => {
  it('names the platform source in every state that mentions Health', () => {
    for (const state of ['sync_off', 'checking', 'gave_up'] as const) {
      expect(hrAbsenceCopy(state, 'Apple Health')).toContain('Apple Health');
      expect(hrAbsenceCopy(state, 'Health Connect')).toContain('Health Connect');
    }
  });

  it("'checking' says the data is not there YET and that VOLA keeps checking — the sentence #957 was missing", () => {
    const copy = hrAbsenceCopy('checking', 'Apple Health');
    expect(copy).toMatch(/yet/);
    expect(copy).toMatch(/keeps checking/);
    expect(copy).toContain(`${RETRY_WINDOW_DAYS} days`);
  });

  it("'gave_up' says the checking has stopped, and does not promise more automatic checks", () => {
    const copy = hrAbsenceCopy('gave_up', 'Apple Health');
    expect(copy).toMatch(/checked .* for/);
    expect(copy).not.toMatch(/keeps checking/);
  });

  it("'sync_off' points at Settings and nowhere else", () => {
    expect(hrAbsenceCopy('sync_off', 'Health Connect')).toMatch(/Settings/);
    expect(hrAbsenceCopy('sync_off', 'Health Connect')).not.toMatch(/yet/);
  });
});

describe('syncNowOutcomeCopy', () => {
  it("'found' says how many, in words — the sentence #957 asks for, shown until the report replaces the card", () => {
    expect(syncNowOutcomeCopy({ status: 'found', sampleCount: 12 }, 'Apple Health')).toMatch(/^Found 12 heart-rate samples/);
    expect(syncNowOutcomeCopy({ status: 'found', sampleCount: 1 }, 'Apple Health')).toMatch(/^Found 1 heart-rate sample /);
  });

  it('every other outcome is a sentence, and the Health ones name the source', () => {
    expect(syncNowOutcomeCopy({ status: 'none' }, 'Apple Health')).toContain('Apple Health');
    expect(syncNowOutcomeCopy({ status: 'sync_off' }, 'Health Connect')).toContain('Health Connect');
    expect(syncNowOutcomeCopy({ status: 'no_hrmax' }, 'Apple Health')).toMatch(/date of birth/);
    expect(syncNowOutcomeCopy({ status: 'error' }, 'Apple Health')).toMatch(/Try again/);
  });
});

/**
 * N552/#1021 — the ONE automatic attempt, so an athlete on the health-store
 * path never has to press anything to get their own session.
 */

describe('sessionHasHeartRate', () => {
  it('is false for every shape of "nothing"', () => {
    expect(sessionHasHeartRate(null)).toBe(false);
    expect(sessionHasHeartRate(undefined)).toBe(false);
    // The server's honest empty result: a row exists, and says so.
    expect(sessionHasHeartRate({ hr_source: 'none', sample_count: 0 })).toBe(false);
    // A 'window' row with nothing behind it is still nothing.
    expect(sessionHasHeartRate({ hr_source: 'window', sample_count: 0 })).toBe(false);
    // ...and so is a 'none' row that somehow carries a count.
    expect(sessionHasHeartRate({ hr_source: 'none', sample_count: 40 })).toBe(false);
  });

  it('is true only for a real result', () => {
    expect(sessionHasHeartRate({ hr_source: 'window', sample_count: 1 })).toBe(true);
    expect(sessionHasHeartRate({ hr_source: 'workout', sample_count: 400 })).toBe(true);
  });
});

describe('autoSyncNowDue', () => {
  const due = {
    absence: 'checking' as const,
    metricsLoaded: true,
    hasHeartRate: false,
    alreadyAttempted: false,
  };

  it('fires exactly once, for a fresh session with no heart rate and sync on', () => {
    expect(autoSyncNowDue(due)).toBe(true);
    expect(autoSyncNowDue({ ...due, alreadyAttempted: true })).toBe(false);
  });

  it('never fires for a session that already has heart rate', () => {
    // Without this the hook would re-ask the health store on every open of
    // every session inside the retry window, with the report on screen.
    expect(autoSyncNowDue({ ...due, hasHeartRate: true })).toBe(false);
  });

  it('waits for the screen\'s own metrics read before deciding', () => {
    expect(autoSyncNowDue({ ...due, metricsLoaded: false })).toBe(false);
    // Including when that unfinished read is why `hasHeartRate` is false.
    expect(autoSyncNowDue({ ...due, metricsLoaded: false, hasHeartRate: false })).toBe(false);
  });

  it("does NOT fire once the orchestrator has given up — the button still does", () => {
    // Past RETRY_WINDOW_DAYS an automatic attempt would re-ask on every open,
    // for every old session, forever: precisely the unbounded cost that
    // window exists to bound. A tap is explicit intent (W18); this is not.
    expect(autoSyncNowDue({ ...due, absence: 'gave_up' })).toBe(false);
    expect(syncNowButtonVisible('gave_up')).toBe(true);
  });

  it('does not fire while sync is off, or before the toggle read answers', () => {
    expect(autoSyncNowDue({ ...due, absence: 'sync_off' })).toBe(false);
    expect(autoSyncNowDue({ ...due, absence: 'loading' })).toBe(false);
  });
});

/**
 * W27/#1298 — the sentence existed before this ticket and was reachable only
 * by tapping the button. These assert the automatic card now says the same
 * thing, and that the two paths cannot drift into two wordings.
 */
describe('no_hrmax copy and affordances (W27/#1298)', () => {
  it('names the date of birth and where to add it', () => {
    const copy = hrAbsenceCopy('no_hrmax', 'Apple Health');
    expect(copy).toContain('date of birth');
    expect(copy).toContain('Profile');
  });

  it('does not promise any checking, for any source label', () => {
    for (const label of ['Apple Health', 'Health Connect']) {
      const copy = hrAbsenceCopy('no_hrmax', label);
      expect(copy).not.toContain('keeps checking');
      expect(copy).not.toContain(`${RETRY_WINDOW_DAYS} days`);
    }
  });

  it('shares its wording with the button outcome rather than duplicating it', () => {
    expect(hrAbsenceCopy('no_hrmax', 'Apple Health')).toContain(
      syncNowOutcomeCopy({ status: 'no_hrmax' }, 'Apple Health'),
    );
  });

  it('keeps the re-check button, so an out-of-window session is recoverable', () => {
    // `enrichSessionNow` is the only path that ignores the retry window, so
    // after adding a date of birth this button is the sole way back for a
    // session the orchestrator will no longer revisit.
    expect(syncNowButtonVisible('no_hrmax')).toBe(true);
  });
});


/**
 * W27 review round 2 — three findings the suite could not have caught, each
 * pinned here.
 *
 * 1. The 404. `GET /v1/profile` errors when the athlete has no profile row,
 *    and an athlete can reach a session screen without one. Mapping that to
 *    `null` left the card saying "VOLA keeps checking" for exactly the people
 *    this ticket is about.
 * 2. `null` is still "could not ask". Offline must never be reported as a
 *    missing date of birth.
 * 3. Android. `enrichHealthConnectSession` uploads the samples even when HRmax
 *    is unresolved, and that upload is what produces an observed maximum in
 *    the first place. Gating the automatic attempt on 'checking' alone
 *    switched it off for every Android athlete without a date of birth.
 */
describe('hrMaxResolvedFrom — the three-way answer', () => {
  it('a resolvable maximum is true', () => {
    expect(hrMaxResolvedFrom({ ok: true, kind: 'observed' })).toBe(true);
    expect(hrMaxResolvedFrom({ ok: true, kind: 'from-age' })).toBe(true);
  });

  it('nothing to go on is false', () => {
    expect(hrMaxResolvedFrom({ ok: true, kind: 'unresolved' })).toBe(false);
  });

  it('a 404 means there is no date of birth to read, not that we could not ask', () => {
    // A REAL ApiError, not a duck-typed object: `isNotFound` is
    // `err instanceof ApiError && err.status === 404`, so a plain object with
    // the right fields answers false. The first version of this test used one
    // and failed — which is the whole reason to run it rather than reason
    // about it. `apiError.ts`'s own doc comment names this exact shape:
    // rendering "doesn't exist" when the truth is "I couldn't ask" is how an
    // established profile gets shown as a blank first-run form.
    expect(hrMaxResolvedFrom({ ok: false, err: new ApiError('not found', 'not_found', 404) })).toBe(false);
  });

  it('any other failure is "could not ask" — never reported as a missing date of birth', () => {
    expect(hrMaxResolvedFrom({ ok: false, err: new Error('network request failed') })).toBe(null);
    expect(hrMaxResolvedFrom({ ok: false, err: new OfflineError('offline') })).toBe(null);
    expect(hrMaxResolvedFrom({ ok: false, err: new ApiError('boom', 'internal', 500) })).toBe(null);
  });

  it('feeds hrAbsenceState so offline still reads as checking, not as no date of birth', () => {
    const now = new Date('2026-09-05T12:00:00.000Z');
    const offline = hrMaxResolvedFrom({ ok: false, err: new OfflineError('offline') });
    expect(hrAbsenceState({ syncOn: true, endedAt: endedHoursAgo(1), now, hrMaxResolved: offline })).toBe('checking');
  });
});

describe('autoSyncNowDue — Health Connect keeps its automatic attempt', () => {
  const base = { metricsLoaded: true, hasHeartRate: false, alreadyAttempted: false };

  it('still fires for checking on either source', () => {
    expect(autoSyncNowDue({ ...base, absence: 'checking', source: 'healthkit' })).toBe(true);
    expect(autoSyncNowDue({ ...base, absence: 'checking', source: 'health_connect' })).toBe(true);
  });

  it('fires for no_hrmax on Health Connect — that attempt uploads the samples', () => {
    expect(autoSyncNowDue({ ...base, absence: 'no_hrmax', source: 'health_connect' })).toBe(true);
  });

  it('does not fire for no_hrmax on HealthKit — the pass returns before querying', () => {
    expect(autoSyncNowDue({ ...base, absence: 'no_hrmax', source: 'healthkit' })).toBe(false);
    expect(autoSyncNowDue({ ...base, absence: 'no_hrmax', source: null })).toBe(false);
  });

  it('still respects the guards that come first', () => {
    expect(autoSyncNowDue({ ...base, alreadyAttempted: true, absence: 'no_hrmax', source: 'health_connect' })).toBe(false);
    expect(autoSyncNowDue({ ...base, metricsLoaded: false, absence: 'no_hrmax', source: 'health_connect' })).toBe(false);
    expect(autoSyncNowDue({ ...base, hasHeartRate: true, absence: 'no_hrmax', source: 'health_connect' })).toBe(false);
  });
});

describe('the no_hrmax sentence does not lie about Health Connect', () => {
  it('tells an iOS athlete nothing arrives until a date of birth is there', () => {
    expect(hrAbsenceCopy('no_hrmax', 'Apple Health')).toContain("can't be brought in");
  });

  it('does NOT tell an Android athlete that, because the samples do come in', () => {
    const copy = hrAbsenceCopy('no_hrmax', 'Health Connect');
    expect(copy).not.toContain("can't be brought in");
    expect(copy).toContain('still comes in');
  });

  it('both still carry the one shared sentence naming the action', () => {
    expect(hrAbsenceCopy('no_hrmax', 'Apple Health')).toContain(NO_HRMAX_SENTENCE);
    expect(hrAbsenceCopy('no_hrmax', 'Health Connect')).toContain(NO_HRMAX_SENTENCE);
  });
});
