import { randomUUID } from 'expo-crypto';
import type { TokenGetter } from './useAuthToken';
import type * as SQLite from 'expo-sqlite';

import {
  ApiError,
  isNotFound,
  isPermanentRejection,
  isTransportFailure,
  isUnknownGrip,
  refusalCodeOf,
  retryAfterOf,
} from './apiError';
import { getDb, withTransaction } from './db';
import type { Exercise } from './exercises';
import { parseCollapsed } from './sessionCollapse';
import type { Workout, WorkoutItem } from './workouts';
import { idsPushedSince, notePushed, pushedSince } from './workoutFreshness';
import {
  createWorkout,
  deleteWorkout,
  renameWorkout,
  replaceItems,
} from './workouts';
import {
  finishSession as pushFinish,
  getSession as pullSession,
  deleteSession,
  listSessions as pullSessions,
  replaceSets as pushSets,
  renameSession as pushRename,
  rescheduleSession as pushReschedule,
  repairSet,
  startSession as pushCreate,
  type LoggedSet,
  type Session,
  type SessionIntent,
} from './sessions';
import { putDetail as pushBjjDetail, type SessionDetail as BjjDetail } from './bjjSession';
import { putDetail as pushRunningDetail, type SessionDetail as RunningDetail } from './running';
import { addDays, localDayDelta } from './calendar';
import { BLOCKED_ROW } from './outboxPredicates';

/*
 * What makes a session or workout row BLOCKED: refused permanently by the
 * server, still owed, and not a tombstone — N167/#544.
 *
 * `BLOCKED_ROW` itself moved to `outboxPredicates.ts` in N564/#1106, unchanged
 * in text, so that plans share the SAME definition rather than a copy of it.
 * What follows is what it means on these two tables.
 *
 * ONE definition, interpolated into `blockedRows`, `countBlockedRows`,
 * `countPendingSessions` and `countPendingWorkouts`, and the sharing is the
 * point. Those four answer halves of one question — is this owed row waiting,
 * or waiting on a person — and four hand-written copies of a predicate is how
 * a row ends up in both answers or in neither.
 *
 * Pending is "owed AND NOT blocked", so pending + blocked covers every owed row
 * exactly once:
 *
 * - A refused TOMBSTONE stays in pending. `blockedRows` excludes tombstones
 *   (F5: a deleted row offered an "Open the session" button that led nowhere),
 *   and its own comment says a failing delete "still counts toward the pending
 *   badge, which deliberately does not filter tombstones". Unchanged.
 * - A workout refused on a RENAME alone (`name_dirty = 1`, `dirty = 0`) is not
 *   blocked here (`dirty = 1` is required, as `blockedRows` always required)
 *   and so stays in pending. Not ideal — it retries — but it is never both
 *   uncounted and invisible, which is the failure this constant exists to
 *   rule out.
 *
 * `last_error` is only ever written for a PERMANENT rejection: `noteRowError`
 * returns early for anything else. So on these two tables `last_error IS NOT
 * NULL` means refused, not "a request failed once".
 */

/**
 * Offline-first session storage.
 *
 * Logging is the one thing in this app that must work with no signal at all.
 * A basement gym, a concrete-walled dojo and an aeroplane are not edge cases
 * for a training log — they're where training happens. So every read and
 * write on the session screen goes to SQLite, and the network is a
 * background reconciliation concern rather than something the UI waits on.
 *
 * The design leans entirely on two properties the API already guarantees:
 *
 *   1. The session ID is **client-generated**, so creating a session offline
 *      and pushing it later can never duplicate it — the server's create is
 *      idempotent on that ID.
 *   2. Sets are replaced as a **whole ordered list**, so the outbox needs to
 *      store desired *state*, not a log of operations. Replaying is just
 *      "send what the row says now", which means a failed push followed by
 *      three more edits still costs exactly one request.
 *
 * That second property is what keeps this simple enough to trust. An
 * operation log would need ordering, compaction and conflict resolution;
 * last-write-wins on a whole list needs none of it, and is correct because a
 * live session is edited on exactly one device at a time.
 */

export type LocalSession = Session & {
  /** True while the server doesn't yet hold this exact state. */
  dirty: boolean;
};

type Row = {
  id: string;
  user_id: string;
  workout_id: string | null;
  sport: string;
  name: string;
  /** normal / light / deload — see `SessionIntent`'s own doc comment (N474). */
  intent: string;
  started_at: string;
  ended_at: string | null;
  notes: string;
  sets_json: string;
  /**
   * The BJJ reflection, or NULL for every other sport. See the v12 note in
   * `db.ts` — NULL is what tells the push path to skip the detail call
   * entirely rather than send an empty one.
   */
  bjj_json: string | null;
  /**
   * The running track and splits, or NULL for every other sport — the exact
   * sibling of `bjj_json` (see its own comment for why NULL, not '{}').
   */
  running_json: string | null;
  dirty: number;
  /** 1 while this row's name has not reached the server. */
  name_dirty: number;
  /** 1 while this row's started_at has not reached the server — see N436. */
  started_at_dirty: number;
  remote: number;
  /** Set once the athlete deleted it; the row survives until the server agrees. */
  deleted_at: string | null;
  updated_at: string;
  /**
   * Which exercise groups are folded shut — local view state, never synced.
   * Read/written only by `readCollapsedGroups`/`saveCollapsedGroups` below;
   * `toSession` ignores it on purpose so it can never ride out on `Session`.
   */
  collapsed_json: string;
};

/**
 * Parsed BJJ reflection, or `null` if the blob is unreadable.
 *
 * Unreadable is survivable here in a way it is not for sets: the session, its
 * timing and its RPE-driven load have already been pushed, so dropping a
 * corrupt reflection costs the tags, not the training record. The push path
 * therefore skips it rather than failing the whole row.
 */
function parseBjjDetail(json: string): BjjDetail | null {
  try {
    const d = JSON.parse(json) as BjjDetail;
    // Tags absent from an older blob must read as "none recorded", not as a
    // crash in the push path.
    return { ...d, tags: d.tags ?? [] };
  } catch {
    return null;
  }
}

/**
 * Parsed running track, or `null` if the blob is unreadable.
 *
 * Unreadable is survivable exactly as it is for `parseBjjDetail`: the
 * session and its timing have already been pushed, so dropping a corrupt
 * track costs the GPS evidence, not the training record. The push path
 * therefore skips it rather than failing the whole row.
 */
function parseRunningDetail(json: string): RunningDetail | null {
  try {
    const d = JSON.parse(json) as RunningDetail;
    // Absent from an older blob must read as "none recorded", not as a crash
    // in the push path — same reasoning as bjj's `tags` default above.
    return { ...d, route_points: d.route_points ?? [], splits: d.splits ?? [] };
  } catch {
    return null;
  }
}

/**
 * Parsed sets, or `null` if the blob is unreadable.
 *
 * **THE ONE GATE, and that is why the repair lives here.** Every read of a
 * stored session goes through this — `toSession` for the screen, `pushRow` for
 * the wire — so a measure the server would refuse is corrected once, for both,
 * and a session already stranded on the device heals the next time anything
 * touches it. Repairing at the push alone would leave the screen showing `0kg`
 * for a set the server holds as unrecorded; repairing in the editor alone would
 * do nothing for the rows that are already stuck, which is the actual
 * complaint. See `repairSet` for why zero is not data.
 */
function parseSets(json: string): LoggedSet[] | null {
  try {
    // `completed` post-dates some cached rows. Defaulting it to true mirrors
    // the server migration's backfill — without it, a session cached before
    // the upgrade reads as entirely unperformed, and if it happens to be
    // dirty the next push writes those false flags straight over the
    // server's backfilled ones.
    return (JSON.parse(json) as LoggedSet[]).map((s) =>
      repairSet({ ...s, completed: s.completed ?? true }),
    );
  } catch {
    return null;
  }
}

function toSession(r: Row): LocalSession {
  // A corrupt blob must not make the session unopenable — an empty list
  // loses the sets on screen, but a throw here would lose the whole workout.
  // The push paths check `parseSets` themselves rather than trusting this,
  // because sending that empty list would turn a local read failure into
  // permanent deletion on the server.
  const sets = parseSets(r.sets_json) ?? [];
  return {
    id: r.id,
    user_id: r.user_id,
    workout_id: r.workout_id,
    sport: r.sport,
    name: r.name,
    intent: (r.intent as SessionIntent) || 'normal',
    started_at: r.started_at,
    ended_at: r.ended_at,
    notes: r.notes,
    sets,
    created_at: r.started_at,
    updated_at: r.updated_at,
    dirty: r.dirty === 1,
  };
}

/**
 * `remote` marks a session the server has acknowledged. It only ever moves
 * 0 -> 1 here (`max` in the conflict clause): a local edit can't un-create
 * something the server already holds. The one path that clears it is a 404
 * on push, in `pushRow`.
 */
/**
 * Exported ONLY so the SQLite fixture can test the tombstone backstop.
 *
 * By design no production path reaches this with a tombstoned id — the pull
 * skips them and `hydrateSession` refuses outright. That layering is what
 * makes the `WHERE deleted_at IS NULL` clause a backstop for a *future*
 * caller, and the only way to exercise a backstop is to be that caller.
 * Nothing outside the tests should import this; use the functions above.
 */
export async function upsert(
  s: LocalSession,
  userID: string,
  dirty: boolean,
  remote: boolean,
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO local_sessions
       (id, user_id, workout_id, sport, name, intent, started_at, ended_at, notes,
        sets_json, dirty, remote, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       workout_id = excluded.workout_id,
       sport      = excluded.sport,
       name       = excluded.name,
       intent     = excluded.intent,
       started_at = excluded.started_at,
       ended_at   = excluded.ended_at,
       notes      = excluded.notes,
       sets_json  = excluded.sets_json,
       dirty      = excluded.dirty,
       remote     = max(local_sessions.remote, excluded.remote),
       updated_at = excluded.updated_at
     -- Never write over a tombstone.
     --
     -- Not defensive padding: this clause IS the invariant. The SET list
     -- above clobbers dirty, and deleted_at is deliberately absent from it,
     -- so an upsert onto a deleted row would leave the tombstone in place
     -- but mark it clean -- and the delete would silently never be pushed.
     -- The pull and hydrateSession each guard against reaching here with a
     -- tombstoned id, but that is two callers remembering; a third would
     -- reintroduce the bug with nothing to catch it.
     --
     -- With this, a tombstoned row is immune to upserts until the delete
     -- completes and the row is gone for real.
     --
     -- The second clause is T8, and it is the same invariant one step over:
     -- the SERVER'S COPY MAY NOT OVERWRITE PENDING WORK.
     --
     -- The pull calls this with dirty = 0 to write what the server returned.
     -- Without a guard it wins a race it should lose: an edit landing between
     -- the pull's per-row SELECT and this upsert is replaced by the server's
     -- older copy AND marked clean, so it is never sent. The change is gone
     -- from the screen and from the outbox, pending reads zero, and the
     -- newer-than guard on the next pull stops it reconciling.
     --
     -- Read the excluded.dirty = 1 half as a BACKSTOP, not as the hot path.
     -- An earlier version of this comment claimed it protected "every ordinary
     -- edit-on-top-of-an-edit, which is the whole app", and named a
     -- saveLocalSession that does not exist. It is wrong twice: athlete edits
     -- (saveLocalSets, renameLocalSession, the delete) are direct UPDATEs that
     -- never come through here, and the only production caller passing
     -- dirty = 1 is startLocalSession, which inserts a fresh uuid and so never
     -- conflicts. Today an unconditional dirty = 0 would behave identically.
     -- The disjunct is kept for the same reason the tombstone clause above it
     -- is written as an invariant rather than left to its callers: it states
     -- which write wins, so a future caller that does conflict gets the right
     -- answer instead of silently losing an edit.
     --
     -- intent is unconditionally clobbered by excluded.intent, same as sport
     -- and name above it -- deliberately, not an oversight. N474 v1 only ever
     -- sets it at session-start (startLocalSession, below), never edits it on
     -- an existing row, so there is no in-flight local edit for a concurrent
     -- pull to lose. If a later pass adds "change intent after the session
     -- already started", it needs an intent_dirty flag alongside dirty, the
     -- same way name_dirty guards name -- see that comment below.
     --
     -- name_dirty is deliberately NOT in this clause, and that rests on
     -- renameLocalSession setting dirty = 1 ALONGSIDE name_dirty = 1, so an
     -- unsent rename is already protected by the dirty half. The workout table
     -- takes the OPPOSITE convention on purpose (see cacheWorkouts, which does
     -- have to check name_dirty). Reshape a session rename to match that and
     -- this clause quietly stops covering renames.
     --
     -- Both siblings already carry both halves -- plan.ts's upsert, whose
     -- comment describes this exact clobber, and cacheWorkouts. This was the
     -- one outbox missing it.
     --
     -- NOTE: no backticks in here. This is inside a template literal, and a
     -- backtick in a SQL comment ends the string -- which is a parse error two
     -- hundred lines away from anything that looks related.
     WHERE local_sessions.deleted_at IS NULL
       AND (excluded.dirty = 1 OR local_sessions.dirty = 0)`,
    s.id,
    userID,
    s.workout_id,
    s.sport,
    s.name,
    // Guarded like `s.notes ?? ''` just below, and for the identical reason
    // (frontend review, N474): `s` here can be the server's own response,
    // verbatim, on the pull path — a build of this app talking to an API
    // that predates migration 000088 hands back a session with no `intent`
    // field at all, and `local_sessions.intent` is NOT NULL. Without this,
    // that one row throws, the whole pull loop aborts into runSync's outer
    // catch, and every session on the device stops syncing until the API
    // catches up — not a local storage bug, a total sync outage from a
    // single stale response. `toSession`'s read side already treats a
    // missing value as 'normal' (N474); this is the write side agreeing.
    s.intent ?? 'normal',
    s.started_at,
    s.ended_at,
    s.notes ?? '',
    JSON.stringify(s.sets ?? []),
    dirty ? 1 : 0,
    remote ? 1 : 0,
    new Date().toISOString(),
  );
}

/** Starts a session locally. Returns immediately — no network involved. */
export async function startLocalSession(
  userID: string,
  input: {
    sport: string;
    name: string;
    /** normal/light/deload (N474). Omitted means `normal`. */
    intent?: SessionIntent;
    workout_id?: string | null;
    sets?: LoggedSet[];
    /**
     * When it actually happened, for a session recorded after the fact.
     *
     * Retroactive logging is first-class rather than an edge case: most BJJ
     * sessions get written down that evening, and the design that assumes
     * "now" is when training started makes every one of them wrong. Defaults
     * to now, so the live strength flow is unchanged.
     */
    started_at?: string;
    /**
     * Set when the session is already over at the moment it is created —
     * a reflection log rather than a live one.
     *
     * Not cosmetic: training history derives every duration from
     * `ended_at - started_at`, so a session created without one contributes
     * nothing to mat time no matter how long it really was.
     */
    ended_at?: string | null;
  },
): Promise<LocalSession> {
  const session: LocalSession = {
    id: randomUUID(),
    user_id: userID,
    workout_id: input.workout_id ?? null,
    sport: input.sport as Workout['sport'],
    name: input.name,
    intent: input.intent ?? 'normal',
    started_at: input.started_at ?? new Date().toISOString(),
    ended_at: input.ended_at ?? null,
    notes: '',
    sets: input.sets ?? [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    dirty: true,
  };
  // Not remote yet — nothing has been pushed.
  await upsert(session, userID, true, false);
  return session;
}

export async function readLocalSession(
  userID: string,
  id: string,
): Promise<LocalSession | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<Row>(
    `SELECT * FROM local_sessions WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    id,
    userID,
  );
  return row ? toSession(row) : null;
}

export async function listLocalSessions(userID: string, limit = 20): Promise<LocalSession[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<Row>(
    `SELECT * FROM local_sessions
     WHERE user_id = ? AND deleted_at IS NULL
     ORDER BY started_at DESC LIMIT ?`,
    userID,
    limit,
  );
  return rows.map(toSession);
}

/**
 * How much was trained in a trailing window, counted in the database.
 *
 * **This exists because `listLocalSessions` is capped by ROWS, not by days.**
 * Today reads the 30 most recent sessions and N108's `TRAINING` card wants "27
 * sessions in 28 days" — derived from that list, a heavy trainer's 28-day count
 * silently saturates at 30 and then UNDER-reports, while looking like a fact.
 * A number that is right for most athletes and quietly wrong for the most
 * active ones is the worst shape a statistic can have, so it is counted here
 * instead of filtered there.
 *
 * `days` is DISTINCT calendar days, not a second count of the same thing: two
 * sessions on one Tuesday are two sessions and one day, and the card shows both
 * because the ratio between them is the interesting part.
 *
 * The day is taken from `started_at` in **local** time via SQLite's `localtime`
 * modifier — a session begun at 8pm Pacific belongs to that day, not to the UTC
 * tomorrow it is stored as. The suite runs under `TZ=America/Los_Angeles`
 * precisely so a mistake here shows up.
 */
export async function trainingSince(
  userID: string,
  sinceISO: string,
): Promise<{ sessions: number; days: number }> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ sessions: number; days: number }>(
    `SELECT COUNT(*) AS sessions,
            COUNT(DISTINCT date(started_at, 'localtime')) AS days
       FROM local_sessions
      WHERE user_id = ? AND deleted_at IS NULL AND started_at >= ?`,
    userID,
    sinceISO,
  );
  return { sessions: row?.sessions ?? 0, days: row?.days ?? 0 };
}

/**
 * Sessions (any sport) that have finished but have not yet been offered to
 * the `biometric` module's heart-rate window read — N477/#822.
 *
 * A `LEFT JOIN ... IS NULL` against the ledger `lib/biometricSync.ts` owns,
 * rather than a second flag on `local_sessions` itself: the ledger already
 * exists for the identical HealthKit-import question (`healthkit_imports`),
 * and every session qualifies here regardless of whether it has anything to
 * do with HealthKit at all — a strength or BJJ session logged entirely by
 * hand still needs its window checked once.
 *
 * Bounded by `limit`, **newest-finished-first** — see the N523/#937 paragraph
 * at the end of this comment for why, and for the live incident that
 * overturned the previous ordering. This paragraph used to argue the
 * opposite ("oldest first, so an interrupted pass leaves the ledger
 * consistent with a contiguous prefix", borrowed from
 * `lib/healthkitSync.ts`), and that reasoning turned out to be exactly
 * backwards for THIS query: a contiguous prefix is worth having only if the
 * prefix advances, and N523 is the case where it provably never does.
 *
 * `notOlderThanISO` (N502/#873) additionally floors the walk in TIME, not
 * just per-pass count: without it, an account with a long training history
 * that only just turned the HealthKit toggle on would walk EVERY session it
 * has ever logged, `limit` at a time — including sessions that predate any
 * wearable by years, which can never gain HR evidence no matter how many
 * passes run. `biometricSync.ts` passes `SESSION_BACKFILL_FLOOR_DAYS` here;
 * optional (default: no floor) only so the existing fixture tests that call
 * this with two arguments stay meaningful — every production caller supplies
 * it.
 *
 * **No longer excludes a session with ANY ledger row (N511/#893) — only one
 * whose ledger row is TERMINAL (`hr_source = 'window'`).** It used to
 * exclude on mere existence (`LEFT JOIN ... WHERE b.session_id IS NULL`),
 * which is what made ANY attempt — including one that found zero samples
 * because the Watch hadn't synced yet — permanently final.
 *
 * This is a SQL-level pre-filter, not the full retry decision — the finer
 * cooldown timing (`RETRY_COOLDOWN_HOURS`/`RETRY_WINDOW_DAYS`) still lives in
 * `biometricSync.ts`'s `syncSessionWindows`, via `lib/biometric.ts`'s shared
 * `needsEnrichmentAttempt`. What this SQL filter is for is `limit`'s budget:
 * an early version of this fix dropped the ledger check from SQL entirely,
 * returning every finished session in the backfill window regardless of
 * state and letting `needsEnrichmentAttempt` filter them all in memory —
 * which is correct in isolation, but wrong combined with `limit`: an athlete
 * with more than `limit` finished sessions in the 180-day floor could have
 * every one of that oldest-`limit` slice already sitting at `'window'`
 * (fully enriched), so the query would return `limit` sessions, ALL get
 * filtered out by `needsEnrichmentAttempt`, and a genuinely-pending recent
 * session sorted past position `limit` would never even reach this
 * function's result — starving the pass regardless of how many times it
 * runs. Excluding `'window'` rows here keeps `limit` spent only on sessions
 * that could still need an attempt (no ledger row, or `'none'`), matching
 * what `MAX_SESSIONS_PER_PASS`'s own doc comment already assumes it bounds.
 *
 * **N523/#937 — NEWEST FIRST, and this ordering is the whole point of that
 * ticket.** N511's exclusion above closed one starvation mode (a slice of
 * already-`'window'` sessions eating `limit`); it left a second one wide
 * open, and that one reached a real athlete's phone. Live-debugged
 * 2026-09-07 against the reporting user's own device: this query, ordered
 * `ended_at ASC`, returned twenty sessions ALL ended between 2026-08-01 and
 * 2026-08-15 — and not one session from September, including a BJJ class
 * logged that same day, whose missing heart rate was the reported bug.
 *
 * The mechanism, precisely. `lib/biometric.ts`'s `needsEnrichmentAttempt`
 * opens with `if (!ledgerEntry) return true` — a session that has NEVER been
 * attempted is eligible unconditionally, with no age test and no cooldown
 * (only a session that already HAS a ledger row is subject to
 * `RETRY_COOLDOWN_HOURS`/`RETRY_WINDOW_DAYS`). So any session that never
 * completes an attempt — for whatever reason, and the reasons are not all
 * understood, see the ticket — never gains a ledger row, stays eligible
 * forever, and under `ASC` is re-selected at the FRONT of the queue on every
 * single pass. Accumulate `MAX_SESSIONS_PER_PASS` of those and the queue can
 * never advance past them: no newer session is ever reached, no matter how
 * many passes run. The athlete's symptom is total — every new session's
 * heart rate silently missing, permanently — and no per-session fix can
 * reach it, because the per-session code never runs for a new session at
 * all.
 *
 * Newest-first is also what this module's own stated priorities already
 * argued for, and `ASC` simply contradicted them: see
 * `biometricSync.ts`'s `SESSION_BACKFILL_FLOOR_DAYS` doc comment — *"A
 * session from a year before the athlete owned a wearable can never gain
 * real HR evidence no matter how many passes run, so spending passes on it
 * delays the sessions that actually CAN be enriched."* The 180-day floor
 * bounds WHICH sessions are eligible; nothing bounded the ORDER, and the
 * order was backwards. A session logged today is the one most likely to have
 * freshly-synced watch data still worth finding; one from five weeks ago has
 * most likely already lost whatever it had. Backlog still gets attempted —
 * it simply spends the budget LEFT OVER once the recent candidates are
 * exhausted, instead of consuming all of it first.
 *
 * **That last sentence is contingent, and the contingency is the same one
 * this bug violated — say so rather than imply otherwise** (found by
 * `frontend-reviewer` on this PR). "Left over" budget exists only if recent
 * candidates reliably DROP OUT of the pending set, by landing on
 * `hr_source = 'window'` or by entering `needsEnrichmentAttempt`'s cooldown
 * via a `'none'` ledger row. A session that fails to write ANY ledger row
 * never drops out — which is precisely what the twenty August sessions were
 * doing, and why the queue could not advance. So `DESC` mirrors rather than
 * eliminates the structural risk: if that same unresolved root cause (a
 * silent throw, or a pass interrupted mid-backlog — see #937, still open)
 * lands on NEW sessions instead of old ones, the newest ~`limit` stuck
 * sessions would occupy the queue and the backlog would starve instead.
 * That trade is deliberate and is still strictly better — the sessions an
 * athlete actually looks at are the recent ones, so if exactly one end of
 * the queue has to starve, it should be the end whose watch data is already
 * gone — but the real repair is making a failed attempt always leave a
 * ledger row, which is #937's own open follow-up, not this ordering.
 *
 * **W19/#985 widened the exclusion, and the widening is load-bearing.** The
 * clause used to read `hr_source != 'window'` alone, which made a `'window'`
 * row terminal HERE, in SQL, regardless of what `needsEnrichmentAttempt`
 * decided — so the pure retry rule could never see a session this query had
 * already dropped. It now also keeps a row whose `coverage` is anything but
 * `'plausible'`, which is the SQL-expressible half of that rule; the
 * time-sensitive half (cadence, retry window) still belongs to
 * `needsEnrichmentAttempt` and still runs over what this returns. The two
 * must agree on what "terminal" means or one of them is dead code — see
 * `lib/biometric.ts`'s `hrSampleCoverage` for what makes a result final.
 */
export async function sessionsNeedingBiometricSync(
  userID: string,
  limit: number,
  notOlderThanISO?: string,
): Promise<Pick<LocalSession, 'id' | 'started_at' | 'ended_at'>[]> {
  const db = await getDb();
  return db.getAllAsync<{ id: string; started_at: string; ended_at: string }>(
    `SELECT s.id, s.started_at, s.ended_at
       FROM local_sessions s
       LEFT JOIN biometric_hr_synced b ON b.user_id = s.user_id AND b.session_id = s.id
      WHERE s.user_id = ?
        AND s.deleted_at IS NULL
        AND s.ended_at IS NOT NULL
        AND (b.session_id IS NULL OR b.hr_source != 'window' OR b.coverage != 'plausible')
        AND (? IS NULL OR s.ended_at >= ?)
      ORDER BY s.ended_at DESC
      LIMIT ?`,
    userID,
    notOlderThanISO ?? null,
    notOlderThanISO ?? null,
    limit,
  );
}

/**
 * Every non-deleted local session started on or after `sinceISO`, newest
 * first — N479/#824's "has the athlete already logged this?" read for
 * `lib/detectedActivity.ts`'s `isAlreadyLogged`.
 *
 * Deliberately not scoped to `ended_at IS NOT NULL` in the SQL itself (unlike
 * `sessionsNeedingBiometricSync` above) — the pure overlap check reads
 * `endedAt` and treats a still-running session (`null`) as not yet a match,
 * so filtering it out here would be the same decision made twice in two
 * places, one of which could drift.
 */
export async function sessionsSince(
  userID: string,
  sinceISO: string,
): Promise<Pick<LocalSession, 'id' | 'started_at' | 'ended_at'>[]> {
  const db = await getDb();
  return db.getAllAsync<{ id: string; started_at: string; ended_at: string | null }>(
    `SELECT id, started_at, ended_at
       FROM local_sessions
      WHERE user_id = ?
        AND deleted_at IS NULL
        AND started_at >= ?
      ORDER BY started_at DESC`,
    userID,
    sinceISO,
  );
}

/**
 * Which exercise groups the athlete has folded shut with "Done" (N530/#961).
 *
 * Group keys, not set indices — see `lib/sessionCollapse.ts`'s `groupKeys` for
 * why. Returns `[]` for a session this device does not hold, and for a blob it
 * cannot read: the failure mode of a wrong answer here is every exercise shut
 * on a screen the athlete is trying to log into.
 */
export async function readCollapsedGroups(userID: string, id: string): Promise<string[]> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ collapsed_json: string }>(
    `SELECT collapsed_json FROM local_sessions
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    id,
    userID,
  );
  return parseCollapsed(row?.collapsed_json);
}

/**
 * Persist the folded-shut groups for one session.
 *
 * **Touches ONLY `collapsed_json`.** Not `sets_json` — Done writes nothing to
 * any set, that is the whole point (see `lib/sessionCollapse.ts`). Not `dirty`
 * — folding an exercise is not an edit the server needs to hear about, and
 * marking the row dirty would push the unchanged set list for nothing. Not
 * `updated_at` — the pull's newer-than guard reads it to decide whether the
 * server's copy may land, and bumping it here would let a view-state tap
 * block a legitimate pull. The upsert's SET list leaves this column alone for
 * the mirror reason: a pull must not reset what the athlete folded.
 */
export async function saveCollapsedGroups(
  userID: string,
  id: string,
  keys: readonly string[],
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE local_sessions SET collapsed_json = ? WHERE id = ? AND user_id = ?`,
    JSON.stringify(keys),
    id,
    userID,
  );
}

/**
 * Every local edit lands here: write, mark dirty, return.
 *
 * **Every edit also clears `last_error` (N167/#544), and so does every other
 * edit path in this file.** The recorded refusal described the PREVIOUS
 * payload — the same reason `deleteLocalSession` already gave for clearing it.
 * Until N167 only the two delete paths did, and that was harmless while
 * `countPendingSessions` counted every dirty row. Once pending stopped counting
 * blocked rows it became a trap: an athlete opens a refused session, fixes set
 * 10, and the fix keeps the stale error, so it is still classed as blocked,
 * still excluded from pending, and — because the foreground and backoff
 * triggers are gated on `pending > 0` — never sent. `sync.ts`'s
 * `refreshPending` comment records that exact failure once already: a row that
 * "could sit on the device indefinitely".
 *
 * An edit to an unrelated field of a still-doomed row therefore costs one
 * retry: pending again, pushed, refused, `noteRowError` writes the reason back.
 * That is self-correcting and user-initiated, and far cheaper than a fix that
 * silently never syncs.
 */
export async function saveLocalSets(
  userID: string,
  id: string,
  sets: LoggedSet[],
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE local_sessions SET sets_json = ?, dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ?`,
    JSON.stringify(sets),
    new Date().toISOString(),
    id,
    userID,
  );
}

/**
 * `endedAt` defaults to now — the ordinary "finished it live" case. A
 * BACKFILLED session's caller passes an explicit override (N434): without
 * one, every backfilled strength session would get `started_at` on the
 * chosen past day and `ended_at` stamped with the real moment Finish was
 * tapped, days later — a multi-day "duration" that the elapsed Stat,
 * `weekReview.ts`'s totals, `celebration.ts`'s finish card and the history
 * list all read back literally. See `app/session/[id].tsx`'s finish handler
 * for how the override is computed.
 */
export async function finishLocalSession(userID: string, id: string, endedAt?: string): Promise<void> {
  const db = await getDb();
  const ended = endedAt ?? new Date().toISOString();
  await db.runAsync(
    `UPDATE local_sessions SET ended_at = ?, dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ?`,
    ended,
    new Date().toISOString(),
    id,
    userID,
  );
}

/**
 * Store the BJJ reflection locally and mark the session for push.
 *
 * The same shape as `saveLocalSets`, deliberately: written locally first,
 * pushed by the ordinary outbox, replaced wholesale rather than merged. A
 * reflection filled in on the mat with no signal is the normal case, not the
 * edge case — the design doc puts reflection within ~20 minutes of stepping
 * off the mat, which is exactly where the signal is worst.
 */
export async function saveLocalBjjDetail(
  userID: string,
  id: string,
  detail: BjjDetail,
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE local_sessions SET bjj_json = ?, dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ?`,
    JSON.stringify(detail),
    new Date().toISOString(),
    id,
    userID,
  );
}

/**
 * Store the running track locally and mark the session for push.
 *
 * The same shape as `saveLocalBjjDetail`, deliberately: written locally
 * first, pushed by the ordinary outbox, replaced wholesale rather than
 * merged. Called both DURING a run — as GPS points come in, so a dead zone
 * or a killed app loses nothing already recorded — and once more at Finish
 * with the completed splits and totals. Either way the write is the same:
 * whatever this call is given becomes the row's current state.
 */
export async function saveLocalRunningDetail(
  userID: string,
  id: string,
  detail: RunningDetail,
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `UPDATE local_sessions SET running_json = ?, dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ?`,
    JSON.stringify(detail),
    new Date().toISOString(),
    id,
    userID,
  );
}

/**
 * The locally-held running track for a session, or null if there isn't one.
 *
 * Read from SQLite rather than the API so a run reopened offline — the app
 * killed mid-run and relaunched, say — picks up exactly where its last saved
 * point left off.
 */
export async function readLocalRunningDetail(
  userID: string,
  id: string,
): Promise<RunningDetail | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ running_json: string | null }>(
    `SELECT running_json FROM local_sessions
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    id,
    userID,
  );
  if (!row?.running_json) return null;
  return parseRunningDetail(row.running_json);
}

/**
 * Rename a session.
 *
 * BJJ sessions are named from their kind ("Class", "Rolling"), which is right
 * as a default and wrong the moment it was actually a seminar, an open mat or
 * a competition class. Marks the row dirty so the outbox carries it — the name
 * is part of the session the server already stores, so this needs no new
 * endpoint.
 *
 * Trimmed, and an empty result is refused rather than written: a session with
 * a blank name renders as a gap in the history list with nothing to tap on.
 */
export async function renameLocalSession(
  userID: string,
  id: string,
  name: string,
): Promise<boolean> {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const db = await getDb();
  await db.runAsync(
    `UPDATE local_sessions SET name = ?, dirty = 1, name_dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    trimmed,
    new Date().toISOString(),
    id,
    userID,
  );
  return true;
}

/**
 * Correct a session's own date — `started_at`, and `ended_at` too if it has
 * one, shifted by the IDENTICAL number of days so the two stay exactly as far
 * apart as they were and the session's recorded duration survives the move.
 *
 * N436: the reflection wizard (`saveLocalBjjDetail`) already lets an athlete
 * freely correct techniques, tags, rounds, gi, notes and RPE on any past
 * session — this is the one field that flow never touched, because it lives
 * on the session record itself rather than inside the `bjj_json` blob that
 * flow edits. Kept as a wholly SEPARATE function and a separate outbox flag
 * for exactly that reason: this must never share a code path with
 * `saveLocalBjjDetail`, so correcting a session's date can never blank or
 * race an in-progress reflection edit, and vice versa.
 *
 * `localDayDelta` is taken from `started_at` alone and applied to BOTH
 * timestamps via the same `addDays` — not `onLocalDay` called twice, once
 * per field. A session that ran past midnight already has `ended_at` on a
 * different calendar day than `started_at`; computing each field's shift
 * independently from its OWN day would move a midnight-spanning session's two
 * ends by different amounts and silently change how long it recorded as
 * having lasted.
 *
 * This is a single UPDATE against the exact column every local read
 * (`listLocalSessions`, `trainingSince`, Today's board, the training
 * calendar, `weekReview`, `adherence`) queries FRESH off `local_sessions`
 * on every call — there is no separate cache of "what day this session
 * belongs to" anywhere in this app for a second write to fall out of step
 * with. That is what makes this one write sufficient for every consumer to
 * re-bucket the session under its new day the next time it reads this row,
 * rather than something that has to also be taught to a cache. See
 * `apps/mobile/lib/__tests__/rescheduleRebucket.test.ts` for the property
 * itself, exercised end to end through the real SQLite fixture.
 */
export async function rescheduleLocalSession(
  userID: string,
  id: string,
  newDay: Date,
): Promise<boolean> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ started_at: string; ended_at: string | null }>(
    `SELECT started_at, ended_at FROM local_sessions
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    id,
    userID,
  );
  if (!row) return false;
  const delta = localDayDelta(row.started_at, newDay);
  const started_at = addDays(new Date(row.started_at), delta).toISOString();
  const ended_at = row.ended_at ? addDays(new Date(row.ended_at), delta).toISOString() : null;
  await db.runAsync(
    `UPDATE local_sessions
        SET started_at = ?, ended_at = ?, dirty = 1, started_at_dirty = 1, updated_at = ?, last_error = NULL
      WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    started_at,
    ended_at,
    new Date().toISOString(),
    id,
    userID,
  );
  return true;
}

/**
 * The locally-held reflection for a session, or null if there isn't one.
 *
 * Read from SQLite rather than the API so a session opened offline still
 * shows what was logged — the reflection is the thing most likely to have
 * been written offline in the first place.
 */
export async function readLocalBjjDetail(
  userID: string,
  id: string,
): Promise<BjjDetail | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ bjj_json: string | null }>(
    `SELECT bjj_json FROM local_sessions
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    id,
    userID,
  );
  if (!row?.bjj_json) return null;
  return parseBjjDetail(row.bjj_json);
}

/**
 * Delete a session — as a tombstone, not a hard delete.
 *
 * Hard-deleting the row is what made an offline delete undo itself. The row
 * vanished locally, the server still held it, and the next pull fetched it
 * straight back. Worse: with the row gone there was nothing left carrying
 * "this needs deleting", so the intent was lost the moment the fire-and-forget
 * `DELETE /v1/sessions/{id}` failed — which, offline, it always does.
 *
 * So the row stays, marked and dirty, and the ordinary push path carries the
 * delete out whenever the network allows. Reads filter tombstones, so it is
 * invisible from the moment the athlete taps Delete.
 *
 * **Always a tombstone — this does not decide whether the server knows.**
 *
 * It used to: `remote = 0` meant "never pushed, nothing to tell the server",
 * so the row was hard-deleted outright. That read is racy. A first push sets
 * `remote = 1` partway through `pushRow`, so deleting during that window sees
 * `remote = 0`, hard-deletes locally — and then the push it was racing
 * *creates the session on the server*. Local row gone, server row created,
 * next pull brings it back. The exact resurrection this whole feature exists
 * to prevent, reintroduced by the optimisation meant to avoid a pointless
 * outbox entry.
 *
 * So the decision moves to `pushRow`, which reads the row inside the
 * serialised sync and can act on what is true *then*. A never-pushed
 * tombstone costs one sync cycle and needs no network, so it clears on the
 * next attempt whether online or not.
 *
 * The interleaving is safe because the closing compare-and-swap declines, so
 * the row stays dirty and the *next* pass sees the tombstone with `remote`
 * now correctly 1.
 *
 * **That used to rest on `updated_at` alone, and it was not enough.** This
 * function stamps `updated_at` from the same wall clock the swap compares
 * against, so a delete landing in the same millisecond as that stamp wrote an
 * identical string, the swap matched, and the tombstone was marked clean —
 * never sent, because the push loop only selects rows still owed. The swap now
 * also requires `deleted_at IS NULL` (T6).
 *
 * `plan.ts` carries the same pair, and how it got them is the point: its swap
 * was written with `updated_at` alone too, and the second clause was added by a
 * `/pre-merge` review finding on that same PR (`1f746dc`). The two older
 * outboxes were never swept, so for months one of the three was guarded and the
 * reason was recorded only there.
 */
export async function deleteLocalSession(userID: string, id: string): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  await db.runAsync(
    // `last_error` is cleared: it described the PREVIOUS operation, and that
    // operation is no longer what this row is trying to do. Leaving it set
    // meant a deleted row carried a stale complaint about a push that will
    // never be retried.
    //
    // An earlier version of this comment added "and if this delete itself
    // fails, pushRow writes a fresh error describing the delete, which is the
    // one worth showing". Both halves were wrong, and review caught it.
    // `pushRow` writes no errors at all -- `noteRowError` does -- and that
    // function returns early unless the rejection is PERMANENT, in which case
    // the row has already been restored to dirty = 0, which `blockedRows`
    // filters on. So the repair screen never shows a delete's own error. What
    // the athlete sees when a delete fails is the run-level banner.
    `UPDATE local_sessions SET deleted_at = ?, dirty = 1, updated_at = ?,
            last_error = NULL
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    now,
    now,
    id,
    userID,
  );
}

/** Ids this device has deleted but the server hasn't been told about yet. */
export async function tombstonedIDs(userID: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM local_sessions WHERE user_id = ? AND deleted_at IS NOT NULL`,
    userID,
  );
  return new Set(rows.map((r) => r.id));
}

export async function countPendingSessions(userID: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM local_sessions
      WHERE user_id = ? AND dirty = 1 AND NOT (${BLOCKED_ROW})`,
    userID,
  );
  return row?.n ?? 0;
}

/**
 * Pushes one session and clears its dirty flag. Nothing else.
 *
 * This exists because the session screen called `syncSessions` on every
 * save, and `syncSessions` is a *full reconciliation*: it pushes every dirty
 * session at 2–3 requests each, then pulls the last twenty. One tick of a
 * set therefore cost `3 × dirty + 1` requests, every debounced keystroke did
 * the same, and any session that could never push stayed dirty and was
 * retried on all of them — a request storm that grew with your history
 * rather than with what you were doing.
 *
 * Editing a session should talk about that session. Reconciliation belongs
 * on screen focus, where it happens once.
 */
export async function pushSession(
  userID: string,
  id: string,
  getToken: TokenGetter,
): Promise<void> {
  const db = await getDb();
  const row = await db.getFirstAsync<Row>(
    `SELECT * FROM local_sessions WHERE id = ? AND user_id = ? AND dirty = 1`,
    id,
    userID,
  );
  if (!row) return;
  // The same deferral `syncSessions` applies, and it has to be here too.
  //
  // This runs on every debounced save from the session screen, so it is the
  // path an athlete actually hits: create a workout offline, start a session
  // from it, walk into signal, tick a set before the orchestrator's run
  // finishes. Without this the create goes out with a workout_id the server
  // has never seen, is refused 400, classifies as PERMANENT — and the screen
  // shows a fatal-looking error and files a `sync_blocked` operator report,
  // mid-workout, for a row that would have healed itself on the next run.
  if (row.workout_id) {
    const unsynced = await unsyncedWorkoutIDs(userID);
    if (unsynced.has(row.workout_id)) return;
  }
  await pushRow(db, row, userID, getToken);
}

/**
 * A HealthKit import whose UUID already belongs to a DIFFERENT session on
 * the server (N465) — the outcome of `running.ErrAlreadyExists` (migration
 * 000087's per-user unique index) reaching the client as a 409 on the
 * running-detail PUT.
 *
 * By the time this fires, `pushRow`'s create and sets-push have ALREADY
 * succeeded for this session — so the account now holds a real, but
 * detail-less, "Run" session that duplicates one it already has under a
 * different id. Leaving it would be exactly the failure this ticket's own
 * acceptance criterion ("re-running import does not duplicate previously
 * imported runs") exists to prevent, just moved from the detail row (which
 * the unique index already refuses) to the generic session around it. So
 * this device's attempt is made to disappear entirely: the real copy
 * already exists server-side and reaches this device through the ordinary
 * session pull, the same way any session created on another device does.
 *
 * Deleted server-side FIRST, then the local row is dropped OUTRIGHT — a
 * hard delete, not a tombstone. There is nothing to reconcile: this local
 * row never held anything the account doesn't already have under a
 * different id, unlike an ordinary athlete-initiated delete (see
 * `deleteLocalSession`'s doc comment), which has to survive being offline.
 *
 * The `healthkit_imports` ledger row for this uuid is deliberately left
 * untouched, still pointing at this now-deleted session id — its only job
 * is "has this device already dealt with this uuid", and leaving it is what
 * stops the next import pass from fetching the same workout and hitting
 * this exact 409 again, forever.
 */
async function abandonDuplicateHealthKitImport(
  db: SQLite.SQLiteDatabase,
  getToken: TokenGetter,
  sessionID: string,
  userID: string,
): Promise<void> {
  try {
    await deleteSession(getToken, sessionID);
  } catch (err) {
    // A 404 here is fine — the session may already be gone (deleted on
    // another device, or this is itself a retry of this same cleanup).
    // Anything else is a TRANSIENT failure to reach the server: mark this
    // row a tombstone rather than hard-deleting it, so the ordinary
    // delete-outbox path (the `row.deleted_at` branch at the top of
    // `pushRow`) retries the server delete on the next sync instead of
    // leaving an orphan session server-side with no local trace left to
    // notice it.
    if (!(err instanceof ApiError && err.status === 404)) {
      const now = new Date().toISOString();
      await db.runAsync(
        `UPDATE local_sessions SET deleted_at = ?, dirty = 1, updated_at = ?, last_error = NULL
         WHERE id = ? AND user_id = ?`,
        now,
        now,
        sessionID,
        userID,
      );
      return;
    }
  }
  await db.runAsync(`DELETE FROM local_sessions WHERE id = ? AND user_id = ?`, sessionID, userID);
}

/**
 * Pushes one row's state to the server and clears its dirty flag.
 *
 * Shared by `pushSession` and `syncSessions` rather than written twice: the
 * ordering, the idempotency assumptions and the compare-and-swap below are
 * all load-bearing, and two copies of that would drift.
 */
async function pushRow(
  db: SQLite.SQLiteDatabase,
  row: Row,
  userID: string,
  getToken: TokenGetter,
): Promise<void> {
  // A tombstone is a delete, not an update — carry it out and drop the row.
  //
  // A 404 counts as success: the server agreeing it isn't there is precisely
  // the state we were asking for. Without that, a session deleted twice (or
  // deleted on the web first) would keep a tombstone forever, so `pending`
  // never reached 0 and the retry ladder ground on for the life of the
  // install.
  if (row.deleted_at) {
    // Never reached the server, so there is nothing to tell it. Decided HERE
    // rather than at delete time because `remote` is only trustworthy inside
    // the serialised sync — see deleteLocalSession.
    if (row.remote === 0) {
      await db.runAsync(`DELETE FROM local_sessions WHERE id = ? AND user_id = ?`, row.id, userID);
      return;
    }

    try {
      await deleteSession(getToken, row.id);
    } catch (err) {
      // A 404 is success: the server agreeing it isn't there is the state
      // being asked for. Without this, deleting twice — or deleting on the
      // web first — leaves a tombstone that can never clear.
      if (isNotFound(err)) {
        // fall through to the local delete
      } else if (isPermanentRejection(err)) {
        // The server will refuse this identically forever. Leaving the
        // tombstone would hide the session for the life of the install while
        // `pending` stayed above zero and every foreground retried a doomed
        // request — the failure PR2 fixed for updates and did not apply here.
        //
        // So restore the row. The session was NOT deleted, and continuing to
        // hide it would be a lie about what the server holds. Rethrown so the
        // sync reports it rather than swallowing a delete that silently
        // didn't happen.
        // `dirty = 0` is a small lie in one edge case: unsynced SET edits made
        // before the delete are marked clean and will not push. Accepted
        // because this branch is near-unreachable for a DELETE (404 is
        // success, 401/408/429 retry, and the id is a client UUID so there is
        // no validation failure to hit) and because the alternative — leaving
        // it dirty — re-pushes a session the server just refused to let us
        // touch. Worth knowing rather than discovering.
        //
        // `name_dirty` goes too, and it is the one flag this branch used to
        // leave behind. It is the only real producer of `name_dirty = 1` with
        // `dirty = 0`, and the session loop selects on `dirty` alone — so a
        // renamed-then-deleted session whose DELETE was permanently refused
        // kept a name the phone would never send again, stranded until some
        // later edit happened to re-dirty the row. The workout twin self-heals
        // because `workoutOwed` also reads `name_dirty`; this one did not.
        // Clearing it matches the posture stated above: the server refused to
        // let us touch this row, so we stop owing it anything.
        await db.runAsync(
          `UPDATE local_sessions SET deleted_at = NULL, dirty = 0, name_dirty = 0
             WHERE id = ? AND user_id = ?`,
          row.id,
          userID,
        );
        throw err;
      } else {
        // Transient — the row stays dirty and goes out with the next sync.
        throw err;
      }
    }
    await db.runAsync(`DELETE FROM local_sessions WHERE id = ? AND user_id = ?`, row.id, userID);
    return;
  }

  // Not `toSession`, which papers over a corrupt blob with an empty list.
  // `pushSets` *replaces* the server's list, so pushing that empty array
  // would turn a local read failure into permanent remote deletion.
  const parsed = parseSets(row.sets_json);
  if (parsed === null) throw new Error('This session is corrupted on this device and was not synced.');
  // Reassigned by `dropRefusedGrips` below, so a repair reaches everything
  // downstream of it — the create's retry AND the sets push — rather than only
  // the one call that happened to be refused.
  let sets = parsed;

  const s = toSession(row);
  let remote = row.remote === 1;
  // Captured BEFORE the create flips `remote`, because the create already
  // carries the name — re-sending it would add a wasted round trip to the
  // one path that is already two.
  const wasRemote = remote;

  /**
   * Settle a grip the server refused: drop every grip, persist that, and say
   * whether the retry may go ahead.
   *
   * The compare-and-swap is the load-bearing half, and it guards a race this
   * file treats as ordinary elsewhere. `saveLocalSets` bumps `updated_at` on
   * every edit and a live session pushes on every debounced save, so an athlete
   * ticking a set mid-push is the normal state, not an exotic one. Without
   * `AND updated_at = ?` this writes the list read at the top of `pushRow` back
   * over that newer edit — the athlete's last reps deleted locally, silently,
   * to settle a disagreement about a different field. Declining instead costs a
   * sync cycle and nothing else: the row stays dirty, and the next push re-reads
   * the fresh sets and repairs those. Same reasoning, and the same clause, as
   * the `dirty = 0` swap at the end of this function.
   *
   * Deliberately does NOT mark the row dirty or bump `updated_at` — this is the
   * push settling with the server, not the athlete editing. Bumping it would
   * also defeat that terminal swap and cost a second wasted cycle.
   */
  const dropRefusedGrips = async (): Promise<boolean> => {
    const withoutGrip = sets.map((set) => ({ ...set, grip: null }));
    const { changes } = await db.runAsync(
      `UPDATE local_sessions SET sets_json = ? WHERE id = ? AND user_id = ? AND updated_at = ?`,
      JSON.stringify(withoutGrip),
      s.id,
      userID,
      row.updated_at,
    );
    if (changes === 0) return false;
    sets = withoutGrip;
    return true;
  };

  /**
   * The session was deleted on another device. Forget that it's remote so the
   * next attempt recreates it — the device actively logging holds the live copy,
   * and dropping the sets to honour a delete made elsewhere would lose work that
   * only exists here.
   */
  const forgetRemoteOn404 = async (err: unknown): Promise<void> => {
    if (err instanceof ApiError && err.status === 404) {
      await db.runAsync(
        `UPDATE local_sessions SET remote = 0 WHERE id = ? AND user_id = ?`,
        s.id,
        userID,
      );
    }
  };

  // Only until the server has acknowledged it. The create is idempotent, so
  // repeating it was harmless — but it doubled the cost of every keystroke
  // and made the server re-validate the workout template each time.
  if (!remote) {
    const create = () =>
      pushCreate(getToken, {
        id: s.id,
        sport: s.sport,
        name: s.name,
        intent: s.intent,
        workout_id: s.workout_id,
        started_at: s.started_at,
        // Sent on the create, not left to the finish call below.
        //
        // A session that was already over when it was first pushed — every BJJ
        // reflection log — must land complete in one request. Relying on the
        // follow-up finish meant anything that could fail in between took the
        // session's duration with it, and since history derives all duration
        // from `ended_at - started_at`, "no duration" means the session counts
        // for nothing. The optional reflection could therefore cost the
        // mandatory floor its mat time, which inverts the whole point of the
        // floor being independent.
        ended_at: s.ended_at,
        sets,
      });
    try {
      await create();
    } catch (err) {
      // The create refuses a grip exactly as the sets push below does — it
      // runs the same `validateSets` BEFORE it touches the repository, so even
      // an idempotent replay is validated. And this is the path that matters
      // most: `remote = 0` is every session logged offline, the case the whole
      // store exists for. Repaired only below, an unknown grip on a
      // never-acknowledged session threw from here, outside that catch —
      // permanently refused, dirty forever, and unreachable by any screen,
      // since no editor can turn a value it does not recognise back into a
      // legal one.
      if (!isUnknownGrip(err) || !(await dropRefusedGrips())) throw err;
      // `create` reads `sets`, which the repair has just replaced.
      await create();
    }
    remote = true;
    await db.runAsync(`UPDATE local_sessions SET remote = 1 WHERE id = ? AND user_id = ?`, s.id, userID);
  }

  try {
    // Always, even straight after a create: `POST /v1/sessions` ignores the
    // sets in the body on a replay, so they need their own call regardless.
    await pushSets(getToken, s.id, sets);
  } catch (err) {
    // A grip THIS BUILD sent that the server does not know. The only rejection
    // the phone can settle by itself, and the reason it is worth settling: a
    // 4xx classifies as permanent, so without this the session stays dirty
    // forever, sits on the repair screen forever, and no screen can edit an
    // unrecognised value back into legality.
    //
    // Repaired HERE rather than in `repairSet` deliberately, and that is the
    // whole of T4. `repairSet` runs on every read and cannot know the server's
    // vocabulary — it knows a fixed list, the server decides how many exist. It
    // used to null anything outside its own list, which is right for garbage
    // and WRONG for a value a newer server legitimately added: an older phone
    // would read a valid `mixed`, null it, and this very PUT would write that
    // null back over real data, silently. So the client now sends what it holds
    // and only drops a grip the server has actually refused, by code.
    if (!isUnknownGrip(err) || !(await dropRefusedGrips())) {
      await forgetRemoteOn404(err);
      throw err;
    }
    try {
      await pushSets(getToken, s.id, sets);
    } catch (retryErr) {
      // The retry can 404 for the same reason the first call can, and reaching
      // it is not exotic: the server validates sets before it checks the
      // session exists, so "deleted on another device AND holding a grip this
      // server refuses" answers `invalid_grip` first and 404 only now.
      await forgetRemoteOn404(retryErr);
      throw retryErr;
    }
    // Falls through rather than returning, so `ended_at` and the BJJ detail
    // below stay on their normal path. Returning here would let an unknown
    // grip cost the session its duration — the "optional half costing the
    // mandatory one" failure the comment under this block exists to prevent.
  }

  // Before the reflection, deliberately. The finish is what the session's
  // duration depends on; the reflection is optional. Ordered the other way
  // round, a permanently-refused reflection (a 400 from a retired technique
  // id, say) throws before this line is ever reached and the session is left
  // with no `ended_at` at all — the optional half silently costing the
  // mandatory one. Redundant now that the create carries `ended_at` too,
  // and kept because two independent guarantees is the right number for the
  // one field that decides whether a session counts.
  if (s.ended_at) await pushFinish(getToken, s.id, s.ended_at);

  // The BJJ half, if this is one. After the session exists server-side,
  // same as the sets push and for the same reason: the server rejects it
  // with a 404 until it does.
  //
  // NULL means "not a BJJ session" and skips the call entirely — which is
  // why the column is nullable rather than defaulted to an empty object.
  if (row.bjj_json) {
    const detail = parseBjjDetail(row.bjj_json);
    // A corrupt blob is not a reason to fail the whole push: the session and
    // its timing have already landed and are worth keeping. Same posture as
    // the catalog's pre-v10 rows — degrade, don't discard.
    if (detail !== null) {
      try {
        await pushBjjDetail(getToken, s.id, detail);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          await db.runAsync(
            `UPDATE local_sessions SET remote = 0 WHERE id = ? AND user_id = ?`,
            s.id,
            userID,
          );
        }
        throw err;
      }
    }
  }

  // The running half, if this is one. Same shape and same reasoning as the
  // BJJ block immediately above — including a corrupt blob degrading rather
  // than failing the push, and a 404 forgetting `remote` so the create is
  // retried rather than the session staying invisible forever.
  if (row.running_json) {
    const detail = parseRunningDetail(row.running_json);
    if (detail !== null) {
      try {
        await pushRunningDetail(getToken, s.id, detail);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          await db.runAsync(
            `UPDATE local_sessions SET remote = 0 WHERE id = ? AND user_id = ?`,
            s.id,
            userID,
          );
          throw err;
        }
        // N465: a HealthKit import whose UUID already belongs to a
        // DIFFERENT session server-side — running.ErrAlreadyExists
        // (migration 000087's per-user unique index) reaching the client as
        // a 409. This is the reinstall/second-device case the local ledger
        // (`healthkit_imports`) cannot catch on its own: THIS device has
        // never seen the uuid before, so it created a brand-new session,
        // pushed it (the create above and the sets push before this block
        // both already succeeded), and only NOW discovers the account
        // already has this run under a different session id.
        //
        // Gated on `detail.source === 'healthkit'` even though this
        // endpoint has no other 409 source today: a future one added here
        // without updating this branch must not silently delete an
        // unrelated session.
        if (err instanceof ApiError && err.status === 409 && detail.source === 'healthkit') {
          await abandonDuplicateHealthKitImport(db, getToken, s.id, userID);
          return;
        }
        throw err;
      }
    }
  }

  // The name, LAST, and only when it actually changed.
  //
  // `POST /v1/sessions` is ON CONFLICT DO NOTHING, so a replayed create does
  // not carry a later rename — without this the phone renamed locally, marked
  // the row clean, and the change never left the device.
  //
  // Ordered after the reflection for the same reason the finish is ordered
  // before it: the server bounds the name at 120 characters and rejects a
  // longer one PERMANENTLY. Sent first, that 400 aborted the row before the
  // reflection ever went out, and every retry replayed the same doomed
  // request — one over-long name stranding a session's evidence forever.
  // Last means the worst case costs only the name.
  //
  // The flag is NOT cleared here. It used to be, in its own statement with no
  // compare-and-swap at all — no `updated_at`, no `deleted_at` — and that made
  // a rename landing mid-push a PERMANENT loss rather than a delayed one:
  //
  //   1. push starts with name "A", snapshot taken
  //   2. athlete renames to "B" — sets `dirty = 1`, `name_dirty = 1`, and a new
  //      `updated_at`
  //   3. `pushRename` sends "A"; the unguarded clear sets `name_dirty = 0`
  //   4. the terminal swap below CORRECTLY declines on `updated_at`, so the row
  //      stays `dirty = 1` and is picked up again
  //   5. the next pass sends the sets — and never the name, because
  //      `name_dirty` is 0 now
  //
  // Local keeps "B", the server keeps "A", and the pull's newer-than guard
  // stops the server copy overwriting the local one, so nothing ever
  // reconciles. Unlike T6 this does not self-heal; it is silent divergence
  // forever. `workout_cache` never had it — it clears both flags inside its
  // guarded swap, which is the shape copied below.
  if (wasRemote && row.name_dirty === 1) {
    await pushRename(getToken, s.id, s.name);
  }

  // The date correction, same shape as the rename immediately above and for
  // the identical reason — including the exact T7 race this guards against,
  // which applies here unchanged: an athlete rescheduling mid-push must leave
  // `started_at_dirty = 1` if the terminal swap below declines, or the
  // corrected date is sent once, the flag clears anyway, and the phone and
  // server diverge forever with nothing left to notice.
  //
  // Only for a row the server already knows about — a session rescheduled
  // before its first push is CREATED with the corrected `started_at`
  // (`toSession(row)` above reads the row as it stands NOW, after the local
  // reschedule already wrote it), so there is nothing left to PATCH.
  if (wasRemote && row.started_at_dirty === 1) {
    await pushReschedule(getToken, s.id, s.started_at);
  }

  await db.runAsync(
    // ALL THREE flags, in the one guarded statement. Declining has to leave
    // the row owing everything it owed, and clearing any of them anywhere
    // else is what made that untrue for `name_dirty` — see above.
    `UPDATE local_sessions SET dirty = 0, name_dirty = 0, started_at_dirty = 0 WHERE id = ? AND user_id = ?
     -- Only if nothing changed underneath us mid-push, or we'd mark a newer
     -- edit as already sent and silently drop it.
     AND updated_at = ?
     -- And never on a row that became a TOMBSTONE while this push was in
     -- flight. updated_at is millisecond-resolution ISO text and the delete
     -- stamps it from the same wall clock, so a delete landing in the same
     -- millisecond as the snapshot writes an IDENTICAL string, the swap above
     -- matches, and the tombstone is marked as already sent. The push loop
     -- selects on dirty = 1, so it is then never sent at all: gone from this
     -- phone, alive on the server, pending reading zero, nothing retrying.
     -- Reproduced before it was fixed; tombstoneRace.test.ts holds it.
     AND deleted_at IS NULL`,
    s.id,
    userID,
    row.updated_at,
  );
}

/**
 * How a sync failed, classified where the error object still exists.
 *
 * `error` is a display string, and a display string is all it is — the API
 * conventions are explicit that codes are contract and messages are not.
 * Classifying by pattern-matching that string (the orchestrator briefly did,
 * on `/reach VOLA/`) is the exact thing `apiError.ts` warns against: it
 * survives a server rewording but breaks the moment someone edits our own UI
 * copy, and it breaks *silently, inverted*.
 *
 * - `offline` — never reached the server. Retrying is the whole plan.
 * - `permanent` — the server answered and will answer the same way forever
 *   (a 404, a 409, a validation error). Retrying is pointless, and retrying
 *   forever is what made a single refused row cost 2-3 doomed requests per
 *   foreground for the life of the install.
 * - `transient` — anything else worth another go.
 *
 * Worst-case wins, not last-row-wins: with several failing rows the old code
 * kept the final row's message, so an offline failure followed by a
 * validation error classified as online.
 */
export type SyncErrorKind = 'offline' | 'permanent' | 'transient';

export type SessionSyncResult = {
  pushed: number;
  pulled: number;
  failed: number;
  /**
   * Rows held back because something they depend on has not synced yet.
   *
   * Counted apart from `failed` on purpose. A session whose workout has not
   * reached the server is *waiting*, and calling that a failure would both
   * alarm the athlete and — since the FK error is a 4xx, and 4xx classifies
   * as permanent — make the orchestrator give up retrying it.
   */
  deferred: number;
  error?: string;
  errorKind?: SyncErrorKind;
  /**
   * The largest `Retry-After` seen on any row this run, in milliseconds
   * (F17, #403) — `undefined` when nothing failed with one.
   *
   * A MAXIMUM, not the last one seen: several rows can fail in one run, and
   * the point of carrying this at all is to feed `sync.ts`'s backoff, which
   * cares about the longest wait the server actually asked for, not
   * whichever row happened to fail last.
   */
  retryAfterMs?: number;
};

/**
 * Keep the most actionable classification seen this run.
 *
 * `offline` outranks the rest: if we couldn't reach the server at all, that is
 * the fact worth acting on, whatever else also went wrong.
 */
function worseKind(a: SyncErrorKind | undefined, b: SyncErrorKind): SyncErrorKind {
  if (a === 'offline' || b === 'offline') return 'offline';
  if (a === 'permanent' || b === 'permanent') return 'permanent';
  return 'transient';
}

/**
 * Fold one row's `Retry-After` into the run's running maximum (F17, #403).
 *
 * Mutates `result` in place, matching how `result.errorKind` is already
 * accumulated at every one of these call sites — a returned value here would
 * need the same `result.retryAfterMs = noteRetryAfter(...)` boilerplate at
 * every one of them for no benefit.
 */
function noteRetryAfter(result: { retryAfterMs?: number }, err: unknown): void {
  const ms = retryAfterOf(err);
  if (ms != null) result.retryAfterMs = Math.max(result.retryAfterMs ?? 0, ms);
}

function classify(err: unknown): SyncErrorKind {
  if (isTransportFailure(err)) return 'offline';
  if (isPermanentRejection(err)) return 'permanent';
  return 'transient';
}

/**
 * Record — or clear — why one row could not sync.
 *
 * Only PERMANENT rejections are stored. A transient failure is the ordinary
 * state of a phone in a basement, and writing "Network request failed" onto
 * every row would turn a repair list into a list of everything you have ever
 * logged offline. What belongs here is the row the server will refuse
 * forever, which is the only kind a person can act on.
 *
 * Cleared on success, so a row that was refused and later accepted (the
 * server was fixed, the workout it referenced finally landed) stops being
 * reported as broken.
 */
async function noteRowError(
  db: SQLite.SQLiteDatabase,
  table: 'local_sessions' | 'workout_cache',
  id: string,
  userID: string,
  err: unknown,
): Promise<void> {
  if (err !== null && !isPermanentRejection(err)) return;
  const message = err === null ? null : err instanceof Error ? err.message : String(err);
  // The table name is interpolated, never the values: it comes from this
  // function's own literal union, so there is no path from user input to it.
  //
  // The CODE is written beside the message (N565/#1108): the stuck-row report
  // groups by it, because the message is the server's prose and never leaves
  // the device. `db.ts`'s trigger also clears it whenever `last_error` goes
  // NULL, so the many edit paths that clear only the message cannot strand one.
  await db.runAsync(
    `UPDATE ${table} SET last_error = ?, last_error_code = ? WHERE id = ? AND user_id = ?`,
    message,
    err === null ? null : refusalCodeOf(err),
    id,
    userID,
  );
}

/** A row the server has refused, with what it said. */
export type BlockedRow = {
  kind: 'session' | 'workout';
  id: string;
  name: string;
  lastError: string;
  /**
   * Which screen owns this row, so the repair list can open it.
   *
   * Carried rather than derived at the call site, because a BJJ session and a
   * strength session are different SCREENS and the repair list is the one place
   * that holds both. Empty for a workout, which has only one destination.
   *
   * Without it the list was a dead end: it named the session and the server's
   * complaint about set 10 and gave no way to reach set 10.
   */
  sport: string;
};

/**
 * Everything that cannot sync and needs a person.
 *
 * Deliberately not merged into `pending`: these are rows that will never
 * clear on their own, so counting them as "waiting" would be a lie that
 * never resolves.
 */
/**
 * The rows the repair screen shows: something failed to push and is still
 * queued.
 *
 * **Tombstones are excluded, which every other read here already did** — F5.
 * This was the one SELECT in the file without the clause, and the cost was not
 * cosmetic in the way it first looked. The screen's primary action is "Open the
 * session", and `readLocalSession` filters tombstones, so a deleted row on this
 * list offered a button that navigated to a screen showing nothing. A row you
 * are told to go and fix, which cannot be opened, about a session you already
 * deleted.
 *
 * A failing DELETE does not become invisible by being dropped from here. It
 * still counts toward the pending badge, which deliberately does not filter
 * tombstones — `countPendingSessions` for a session, and `countPendingWorkouts`
 * via `workoutOwed` for a plan. (An earlier version of this note credited only
 * the sessions counter, leaving the plan half of the claim resting on a
 * function it did not name.) What it loses is a
 * repair affordance that never worked for it: a tombstone has nothing to edit,
 * and the retry it needs is the ordinary sync, not a screen.
 *
 * `last_error` is cleared by the delete itself (see `deleteLocalSession`), so
 * in the common case — a blocked row the athlete then deletes — the row leaves
 * this list because it is deleted AND because the stale error about the
 * previous operation is gone.
 */
export async function blockedRows(userID: string): Promise<BlockedRow[]> {
  const db = await getDb();
  const sessions = await db.getAllAsync<{
    id: string;
    name: string;
    last_error: string;
    sport: string;
  }>(
    `SELECT id, name, last_error, sport FROM local_sessions
      WHERE user_id = ? AND ${BLOCKED_ROW}
      ORDER BY started_at DESC`,
    userID,
  );
  const workouts = await db.getAllAsync<{ id: string; name: string; last_error: string }>(
    `SELECT id, name, last_error FROM workout_cache
      WHERE user_id = ? AND ${BLOCKED_ROW}
      ORDER BY name`,
    userID,
  );
  return [
    ...sessions.map((r) => ({
      kind: 'session' as const,
      id: r.id,
      name: r.name,
      lastError: r.last_error,
      sport: r.sport,
    })),
    ...workouts.map((r) => ({
      kind: 'workout' as const, id: r.id, name: r.name, lastError: r.last_error, sport: '',
    })),
  ];
}

/**
 * How many rows `blockedRows` would list, without reading every message —
 * N167/#544.
 *
 * Feeds `SyncState.needsAttention`, which is what keeps a blocked row
 * discoverable once it stops inflating `pending`. Without it a cold start with
 * one refused session reads `pending: 0` and no `lastError` (that lives only in
 * memory), the chip renders nothing, and the repair screen holding the row has
 * no route to it.
 *
 * Built on `BLOCKED_ROW` so it cannot disagree with the list it summarises.
 */
export async function countBlockedRows(userID: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM local_sessions WHERE user_id = ? AND ${BLOCKED_ROW})
          + (SELECT COUNT(*) FROM workout_cache  WHERE user_id = ? AND ${BLOCKED_ROW}) AS n`,
    userID,
    userID,
  );
  return row?.n ?? 0;
}

/**
 * Try one blocked row again.
 *
 * **The message is now cleared only when the row actually goes clean.** It used
 * to be cleared FIRST, before the push, so that a row which now succeeds would
 * not keep a stale message — and clearing was the whole of it. A still-doomed
 * row was therefore cleared, pushed, refused, and nobody wrote the refusal
 * back: unlike `syncSessions`'s loop, this path had no `noteRowError(err)` on
 * the way out. The repair screen reloaded, found no message, and announced
 * **"Nothing is stuck"** about a row that was still stuck and still dirty. The
 * next background sync pushed it, failed, recorded the message again, and the
 * row reappeared.
 *
 * That is the reported *"I press it, it disappears, and then it comes back"* —
 * not a display glitch, but one code path telling the screen the truth and
 * another telling it a blank.
 */
export async function retryBlockedRow(
  userID: string,
  row: BlockedRow,
  getToken: TokenGetter,
): Promise<void> {
  const db = await getDb();
  const table = row.kind === 'session' ? 'local_sessions' : 'workout_cache';

  try {
    if (row.kind === 'session') {
      await pushSession(userID, row.id, getToken);
    } else {
      const w = await db.getFirstAsync<WorkoutRow>(
        `SELECT * FROM workout_cache WHERE id = ? AND user_id = ?`,
        row.id,
        userID,
      );
      if (w) await pushWorkoutRow(db, w, userID, getToken);
    }
  } catch (err) {
    // Only a PERMANENT refusal is written — `noteRowError` enforces that, and
    // the silence is right: a retry that died in a dead spot leaves the row
    // waiting rather than broken, and its existing message still describes why
    // it is on this list.
    await noteRowError(db, table, row.id, userID, err);
    throw err;
  }

  // Success is the row going CLEAN, not the push resolving. Two paths resolve
  // without having sent anything — `pushSession` returns early when the
  // session's workout has not synced yet, and `pushRow`'s compare-and-swap
  // declines to clear `dirty` if the row moved mid-push — and clearing the
  // message on either is what made the screen announce a fix that had not
  // happened. `blockedRows` filters on this same flag, so agreeing with it is
  // the point.
  const after = await db.getFirstAsync<{ dirty: number }>(
    // Interpolated from this function's own literal union, exactly as
    // `noteRowError` does; no user input reaches it.
    `SELECT dirty FROM ${table} WHERE id = ? AND user_id = ?`,
    row.id,
    userID,
  );
  if (after && after.dirty === 0) {
    await noteRowError(db, table, row.id, userID, null);
  }
}

/**
 * Reconciles local and remote.
 *
 * Push first, then pull. The order is not incidental: pulling first would
 * overwrite unsynced local work with the server's older copy — the exact
 * data loss the offline store exists to prevent.
 *
 * A dirty session is pushed as create-then-replace rather than one call.
 * `POST /v1/sessions` is idempotent on the ID, but on a replay it returns
 * the *existing* row and ignores the sets in the body — correct for its own
 * purposes, and precisely why the sets need their own PUT behind it. Two
 * requests, and both are safe to repeat.
 */
/**
 * One sync at a time, process-wide.
 *
 * **`lib/sync.ts` is the only permitted caller** — it owns when sync happens.
 * This inner queue predates it and is kept as a backstop, but it is exactly
 * the kind of safety net that would silently rescue a new direct caller and
 * let the seven-scattered-call-sites problem creep back unnoticed. If you are
 * about to call this from a screen: don't, call `request()` instead.
 *
 * Callers keep their fire-and-forget shape — a queued run resolves with the
 * result of the run that actually happened for it.
 */
let syncInFlight: Promise<SessionSyncResult> | null = null;

/**
 * How many sessions the routine pull below asks for on a device that already
 * holds SOME local history. Deliberately small: this pull runs on every
 * screen focus, every edit and every session start (see `runSync`'s own
 * comment on why pull races push), so its job is catching up on what changed
 * recently, not re-fetching a career each time the athlete looks at Today.
 */
const ROUTINE_PULL_LIMIT = 20;

/**
 * The page size used ONLY for the fresh-install backfill in `runSync`.
 * Matches the backend's own `maxLimit` (`session/postgres.go`) exactly, so a
 * page is never silently clamped to fewer rows than asked for — which would
 * look like "the server has nothing left" to the loop below when it is
 * really just the server's ceiling.
 */
const BACKFILL_PAGE = 200;

/**
 * A hard ceiling on how many pages one sync call will fetch during a
 * fresh-install backfill, so a very long career can't turn a single
 * `runSync` into an unbounded fetch loop. `BACKFILL_MAX_PAGES * BACKFILL_PAGE`
 * = 2,000 sessions deliberately matches `TrainingCalendar.tsx`'s own
 * documented ceiling for browsing back through months.
 */
const BACKFILL_MAX_PAGES = 10;

export function syncSessions(
  userID: string,
  getToken: TokenGetter,
): Promise<SessionSyncResult> {
  const run = (syncInFlight ?? Promise.resolve(null)).catch(() => null).then(() =>
    runSync(userID, getToken),
  );
  syncInFlight = run.catch(
    () => ({ pushed: 0, pulled: 0, failed: 0, deferred: 0 }) as SessionSyncResult,
  );
  return run;
}

async function runSync(
  userID: string,
  getToken: TokenGetter,
): Promise<SessionSyncResult> {
  const db = await getDb();
  const result: SessionSyncResult = { pushed: 0, pulled: 0, failed: 0, deferred: 0 };

  const dirty = await db.getAllAsync<Row>(
    `SELECT * FROM local_sessions WHERE user_id = ? AND dirty = 1 ORDER BY started_at`,
    userID,
  );

  // WORKOUTS FIRST, and not merely as a preference.
  //
  // sessions.workout_id is a real FK server-side, so a session referencing a
  // workout the server has never seen is refused — and a 4xx classifies as
  // `permanent`, which would make the orchestrator stop retrying training
  // that is perfectly fine and report it as doomed. So the order is load
  // bearing, and so is the deferral below.
  const dirtyWorkouts = await db.getAllAsync<WorkoutRow>(
    `SELECT * FROM workout_cache WHERE user_id = ? AND ${workoutOwed} ORDER BY updated_at`,
    userID,
  );
  for (const w of dirtyWorkouts) {
    try {
      await pushWorkoutRow(db, w, userID, getToken);
      result.pushed++;
      await noteRowError(db, 'workout_cache', w.id, userID, null);
    } catch (err) {
      result.failed++;
      result.error = err instanceof Error ? err.message : String(err);
      result.errorKind = worseKind(result.errorKind, classify(err));
      noteRetryAfter(result, err);
      await noteRowError(db, 'workout_cache', w.id, userID, err);
    }
  }

  // Whatever the server still has not acknowledged AFTER that attempt. A
  // session pointing at one of these is waiting on a dependency, not broken.
  const unsynced = await unsyncedWorkoutIDs(userID);

  for (const row of dirty) {
    // Held back, and deliberately NOT counted as a failure: reporting it
    // would tell the athlete their training failed to sync when the only
    // thing wrong is that its plan has not landed yet. It stays dirty and
    // goes out on the next pass, which is what `pending` already means.
    if (row.workout_id && unsynced.has(row.workout_id)) {
      result.deferred++;
      continue;
    }
    try {
      await pushRow(db, row, userID, getToken);
      result.pushed++;
      await noteRowError(db, 'local_sessions', row.id, userID, null);
    } catch (err) {
      result.failed++;
      result.error = err instanceof Error ? err.message : String(err);
      result.errorKind = worseKind(result.errorKind, classify(err));
      noteRetryAfter(result, err);
      await noteRowError(db, 'local_sessions', row.id, userID, err);
    }
  }

  // Pull only what we don't hold dirty — the server is authoritative for
  // everything the device isn't currently editing.
  //
  // `remote` is a snapshot from *before* the loop, and the local row can move
  // underneath us between the fetch and the check. That is not hypothetical:
  // adding an exercise mid-session fires one sync from the picker and another
  // from the session screen's refocus, so two runs overlap by construction.
  // The sequence that bit an athlete:
  //
  //   run A: pullSessions() -> snapshot WITHOUT the new exercise
  //   picker: writes the new exercise locally, dirty = 1
  //   run B: pushes it, sets dirty = 0
  //   run A: reads dirty = 0, upserts its stale snapshot -> exercise gone
  //   later: another pull brings it back
  //
  // Which is exactly "apparently the exercise was added but would just load
  // without my intervention". The push side already guards against its own
  // version of this with a CAS on `updated_at`; the pull side had nothing.
  //
  // NOTE: an earlier commit on this branch claimed the cause was a stale
  // debounce racing the picker, and "fixed" it by flushing before navigating.
  // That was wrong — both entry points already flushed — and the wrong
  // diagnosis is recorded here so it is not re-derived.
  try {
    // Ids this device has deleted but hasn't managed to tell the server about.
    // The server still lists them, so without this the pull writes each one
    // straight back — the exact resurrection tombstones exist to stop. Read
    // once per run rather than per row.
    const buried = await tombstonedIDs(userID);

    // N85 — on a FRESH INSTALL this device holds zero rows for this athlete,
    // and the routine pull below (`ROUTINE_PULL_LIMIT`, unchanged at 20) only
    // ever fetches the most recent ones — so every older session was
    // permanently unreachable, with nothing on screen saying so
    // (`docs/decisions/phone-impossible-audit.md` row 12). Detected by an
    // empty local table rather than a persisted flag: the first backfilled
    // page makes the table non-empty, so this branch stops firing on its own
    // once history has landed, with no extra state to keep in sync with
    // reality.
    //
    // Paged rather than one unbounded request, per CLAUDE.md's "which
    // platform gets a feature" rule and this ticket's own guidance — a
    // multi-year career becomes a handful of 200-row requests instead of one
    // request the server (or a slow connection) has to hold open. Bounded at
    // `BACKFILL_MAX_PAGES` so a pathological history can't turn one sync call
    // into an unbounded fetch loop; `BACKFILL_MAX_PAGES * BACKFILL_PAGE` =
    // 2,000 sessions deliberately matches `TrainingCalendar.tsx`'s own
    // documented ceiling for the same reason.
    const localCount = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM local_sessions WHERE user_id = ?`,
      userID,
    );
    const freshInstall = (localCount?.n ?? 0) === 0;

    let offset = 0;
    for (let page = 0; page < (freshInstall ? BACKFILL_MAX_PAGES : 1); page++) {
      const limit = freshInstall ? BACKFILL_PAGE : ROUTINE_PULL_LIMIT;
      const remote = await pullSessions(getToken, { limit, offset });
      for (const r of remote) {
        if (buried.has(r.id)) continue;
        const local = await db.getFirstAsync<{ dirty: number; updated_at: string }>(
          `SELECT dirty, updated_at FROM local_sessions WHERE id = ? AND user_id = ?`,
          r.id,
          userID,
        );
        if (local?.dirty === 1) continue;
        // Refuse to go backwards. If the local row is newer than the copy we
        // fetched, this snapshot is stale and writing it would erase whatever
        // landed in between.
        if (local && local.updated_at > r.updated_at) continue;
        await upsert({ ...r, dirty: false }, userID, false, true);
        result.pulled++;
      }
      // A short page means the server has nothing left to give — stop rather
      // than spend another round trip confirming that.
      if (remote.length < limit) break;
      offset += limit;
    }
  } catch (err) {
    if (result.failed === 0) {
      result.failed++;
      result.error = err instanceof Error ? err.message : String(err);
    }
    // Classified even when a push already failed: the kinds combine, and the
    // pull failing offline is worth knowing regardless of what the push hit.
    result.errorKind = worseKind(result.errorKind, classify(err));
    noteRetryAfter(result, err);
  }

  return result;
}

/**
 * Fetches one session from the server into the local store, for a session
 * this device has never seen — started on the web, say. A no-op offline.
 */
export async function hydrateSession(
  userID: string,
  id: string,
  getToken: TokenGetter,
): Promise<LocalSession | null> {
  // Never hydrate something this device has deleted.
  //
  // `readLocalSession` filters tombstones, so a screen opened on a deleted id
  // finds nothing locally and falls through to here — which would fetch the
  // server's copy and upsert it with `dirty = 0`. The row would stay hidden
  // (reads filter it), but the tombstone would no longer be dirty, so the
  // push would never carry the delete out. A delete that silently never
  // happens is worse than one that visibly fails.
  const db = await getDb();
  const buried = await db.getFirstAsync<{ id: string }>(
    `SELECT id FROM local_sessions
     WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL`,
    id,
    userID,
  );
  if (buried) return null;

  try {
    const { session } = await pullSession(getToken, id);
    await upsert({ ...session, dirty: false }, userID, false, true);
    return { ...session, dirty: false };
  } catch {
    return null;
  }
}

// --- plan cache -----------------------------------------------------------

/**
 * Workouts are cached per user because they *are* the offline plan. Caching
 * the catalog but not the templates left the start screen claiming you had
 * no workouts — a lie told at the exact moment you're standing in a gym.
 */
export async function cacheWorkouts(userID: string, list: Workout[]): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  // Serialised against every other transaction — this one and `cacheExercises`
  // used to overlap on the shared connection and destroy each other's. See
  // `withTransaction`.
  await withTransaction(db, async () => {
    // RECONCILE, don't just accumulate.
    //
    // This only ever upserted, and nothing anywhere deleted from the table —
    // so a workout deleted on this phone or on the web stayed cached forever.
    // With the Plan tab now reading the cache first, that means the deleted
    // template flashes back on every tab focus until the network answers, and
    // offline it is simply listed as still existing, dead-ending on tap.
    //
    // Safe because both callers pass the COMPLETE `mine` list: anything of
    // this athlete's not in it no longer exists.
    //
    // Nor is absence evidence for one uploaded after the list was asked for.
    const keep = [...list.map((w) => w.id), ...idsPushedSince(list)];
    await db.runAsync(
      `DELETE FROM workout_cache
       WHERE user_id = ?
         AND id NOT IN (${keep.map(() => '?').join(',') || "''"})
         -- Absent from the server list is only evidence of deletion for rows
         -- the server KNOWS about. A workout created here and not yet pushed
         -- is absent because the server has never heard of it -- reconciling
         -- it away would silently destroy the athlete's new plan. Same for a
         -- pending local edit or delete.
         AND dirty = 0 AND remote = 1 AND deleted_at IS NULL`,
      userID,
      ...keep,
    );

    for (const w of list) {
      // Older than what this phone has uploaded since: writing it would undo an
      // edit, or bring back a delete. The next list has it. Asked here, right
      // before the write, because a push can land while this loop runs.
      if (pushedSince(list, w.id)) continue;
      await db.runAsync(
        `INSERT INTO workout_cache
           (id, user_id, sport, name, goal, items_json, owner_user_id, visibility, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           sport = excluded.sport, name = excluded.name, goal = excluded.goal,
           items_json = excluded.items_json, cached_at = excluded.cached_at,
           owner_user_id = excluded.owner_user_id, visibility = excluded.visibility
         -- Never write over a local edit or a tombstone. Rows arriving here
         -- come FROM the server, so they are by definition older than
         -- anything this device has not pushed yet. Same backstop shape as
         -- local_sessions, and for the same reason: the pull skips these
         -- rows anyway, but relying on every caller to remember is how the
         -- session store nearly lost a delete.
         WHERE workout_cache.dirty = 0 AND workout_cache.name_dirty = 0
           AND workout_cache.deleted_at IS NULL`,
        w.id,
        userID,
        w.sport,
        w.name,
        w.goal,
        JSON.stringify(w.items ?? []),
        // Stored as the server reports them. A VOLA template has no owner,
        // and `canEdit` keys off exactly this — see the column comment.
        w.owner_user_id,
        w.visibility,
        now,
      );
    }
  });
}

/**
 * Cached workouts, optionally narrowed to one discipline.
 *
 * Omitting the sport returns everything cached for this athlete — what the
 * Plan tab needs, since it lists across disciplines. Same shape as
 * `cachedExercises`.
 */
export async function cachedWorkouts(userID: string, sport?: string): Promise<Workout[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: string;
    sport: string;
    name: string;
    goal: string | null;
    items_json: string;
    owner_user_id: string | null;
    visibility: string;
  }>(
    sport
      ? `SELECT * FROM workout_cache
           WHERE user_id = ? AND sport = ? AND deleted_at IS NULL ORDER BY name`
      : `SELECT * FROM workout_cache
           WHERE user_id = ? AND deleted_at IS NULL ORDER BY name`,
    ...(sport ? [userID, sport] : [userID]),
  );

  return rows.map((r) => {
    let items: WorkoutItem[] = [];
    try {
      items = JSON.parse(r.items_json) as WorkoutItem[];
    } catch {
      items = [];
    }
    return {
      id: r.id,
      // The truth, not `userID`. Hardcoding the reader's own id here made
      // every cached workout look editable offline — including VOLA's
      // ownerless templates and other athletes' public ones — because
      // `workout/[id].tsx` derives `canEdit` from this field.
      owner_user_id: r.owner_user_id,
      name: r.name,
      sport: r.sport as Workout['sport'],
      // Cached alongside the plan since schema v6. It decides the rep range
      // the progression rule works inside, and a null here would start an
      // offline session on a different range than the session screen uses.
      goal: r.goal as Workout['goal'],
      notes: '',
      visibility: r.visibility as Workout['visibility'],
      items,
      created_at: '',
      updated_at: '',
    };
  });
}

// --- catalog cache --------------------------------------------------------

/**
 * The catalog cache is what makes a session *readable* offline. Without it
 * the screen has set rows and no idea what exercise they belong to, which
 * measures to render, or what to call them — a log you can write but not
 * read isn't offline support.
 */
export async function cacheExercises(list: Exercise[]): Promise<void> {
  if (list.length === 0) return;
  const db = await getDb();
  const now = new Date().toISOString();
  await withTransaction(db, async () => {
    for (const e of list) {
      await db.runAsync(
        `INSERT INTO exercise_cache
           (id, sport, name, movement_pattern, load_type, is_unilateral, thumbnail_url,
            payload_json, cached_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           sport = excluded.sport, name = excluded.name,
           movement_pattern = excluded.movement_pattern,
           load_type = excluded.load_type,
           is_unilateral = excluded.is_unilateral,
           thumbnail_url = excluded.thumbnail_url,
           payload_json = excluded.payload_json,
           cached_at = excluded.cached_at`,
        e.id,
        e.sport,
        e.name,
        e.movement_pattern,
        e.load_type,
        e.is_unilateral ? 1 : 0,
        e.media.find((m) => m.kind === 'thumbnail' && m.url)?.url ?? null,
        JSON.stringify(e),
        now,
      );
    }
  });
}

/** Reads the cache back in the shape the screens already expect. */
/**
 * The cached catalog, optionally narrowed to one discipline.
 *
 * Omitting the sport returns everything cached — what the records view needs,
 * since a shortlist can span disciplines and it only wants names.
 */
export async function cachedExercises(sport?: string): Promise<Exercise[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<{
    id: string;
    sport: string;
    name: string;
    movement_pattern: string;
    load_type: string;
    is_unilateral: number;
    thumbnail_url: string | null;
    payload_json: string | null;
  }>(
    sport
      ? `SELECT * FROM exercise_cache WHERE sport = ? ORDER BY name`
      : `SELECT * FROM exercise_cache ORDER BY name`,
    ...(sport ? [sport] : []),
  );

  return rows.map((r) => {
    // The stored payload IS the exercise the API sent, so prefer it whole.
    //
    // The reconstruction below it is not an equivalent fallback — it fabricates
    // empty muscles, empty equipment and empty instructions, which is why the
    // Library used to look gutted offline rather than merely cached. It stays
    // only for rows written before v10, which have no payload to read and
    // nothing to backfill from; the next catalog fetch replaces them.
    if (r.payload_json) {
      try {
        return JSON.parse(r.payload_json) as Exercise;
      } catch {
        // A corrupt blob falls through to the typed columns rather than
        // dropping the exercise from the list entirely — a searchable name
        // with no detail beats an exercise you cannot find.
      }
    }
    return {
      id: r.id,
      name: r.name,
      sport: r.sport,
      movement_pattern: r.movement_pattern,
      movement_pattern_detail: '',
      primary_muscles: [],
      secondary_muscles: [],
      equipment: [],
      load_type: r.load_type as Exercise['load_type'],
      is_unilateral: r.is_unilateral === 1,
      instructions: '',
      media: r.thumbnail_url
        ? [
            {
              kind: 'thumbnail' as const,
              storage_key: '',
              url: r.thumbnail_url,
              content_type: '',
              width: null,
              height: null,
              position: 0,
              is_default: false,
            },
          ]
        : [],
    };
  });
}

// --- workouts, writable offline ------------------------------------------

/**
 * Create a workout on this device.
 *
 * The id is generated here, which is what makes the push idempotent: the
 * server does `ON CONFLICT (id) DO NOTHING`, so a retry after a lost response
 * is a no-op rather than a duplicate plan. Same contract sessions already use.
 *
 * `remote = 0` because the server has never heard of it. That flag is what the
 * session push consults before sending anything that references this workout.
 */
export async function createLocalWorkout(
  userID: string,
  input: { name: string; sport: string; goal: string | null; visibility: string },
): Promise<Workout> {
  const db = await getDb();
  const now = new Date().toISOString();
  const w: Workout = {
    id: randomUUID(),
    owner_user_id: userID,
    name: input.name,
    sport: input.sport as Workout['sport'],
    goal: input.goal as Workout['goal'],
    notes: '',
    visibility: input.visibility as Workout['visibility'],
    items: [],
    created_at: now,
    updated_at: now,
  };
  await db.runAsync(
    `INSERT INTO workout_cache
       (id, user_id, sport, name, goal, items_json, owner_user_id, visibility,
        dirty, remote, deleted_at, updated_at, cached_at)
     VALUES (?, ?, ?, ?, ?, '[]', ?, ?, 1, 0, NULL, ?, ?)`,
    w.id, userID, w.sport, w.name, w.goal, userID, w.visibility, now, now,
  );
  return w;
}

/** Replace a workout's exercises locally. Owed to the server afterwards. */
export async function saveLocalWorkoutItems(
  userID: string,
  id: string,
  items: WorkoutItem[],
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  const r = await db.runAsync(
    `UPDATE workout_cache SET items_json = ?, dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    JSON.stringify(items), now, id, userID,
  );
  // Zero rows means the workout is gone from under us — deleted on the web
  // and reconciled away, most likely. Returning quietly would have the
  // screen report a successful save of work that now exists nowhere; the
  // caller already has an honest "Couldn't save on this device" path.
  if (r.changes === 0) throw new Error('This workout no longer exists on this device.');
}

/**
 * A workout row still owes the server something.
 *
 * `dirty` is the item list; `name_dirty` is the name; a tombstone sets `dirty`.
 * Written once and reused, because the failure mode of adding a third flag to
 * the push loop but not to the pending count is a sync that never finishes
 * with nothing on screen explaining why.
 */
const workoutOwed = '(dirty = 1 OR name_dirty = 1)';

/**
 * Rename a workout template locally. Owed to the server afterwards.
 *
 * Trims and refuses a blank, so the local row can never hold something the
 * server will reject — an outbox entry that is permanently invalid is worse
 * than a refused edit, because nothing on the screen ever explains why the
 * pending count will not go down.
 *
 * Returns false rather than throwing on a blank: the caller's response is to
 * put the old name back and close the field, not to show an alert. A missing
 * row still throws, because that one is genuinely surprising.
 */
export async function renameLocalWorkout(
  userID: string,
  id: string,
  name: string,
): Promise<boolean> {
  const trimmed = name.trim();
  if (trimmed === '') return false;
  const db = await getDb();
  const now = new Date().toISOString();
  const r = await db.runAsync(
    // `name_dirty` ONLY — deliberately NOT `dirty`.
    //
    // `dirty` means "the item list is owed to PUT /items", and setting it here
    // made a rename re-send `items_json` — which is exactly the silent rewrite
    // this endpoint was added to prevent. It is reachable: the detail screen
    // fetches the server's copy into React state but never writes it back to
    // the cache, so add an exercise on the web, open the workout on the phone,
    // rename it, and the push replaces the server's list with the phone's older
    // one. The new exercise is gone with no signal anywhere.
    //
    // Every "is this row owed anything" query therefore has to test BOTH flags;
    // they are listed at `workoutOwed` below.
    `UPDATE workout_cache SET name = ?, name_dirty = 1, updated_at = ?, last_error = NULL
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    trimmed, now, id, userID,
  );
  if (r.changes === 0) throw new Error('This workout no longer exists on this device.');
  return true;
}

/**
 * Delete a workout — a tombstone, same rules as sessions.
 *
 * Always marked, never hard-deleted here: deciding on `remote` at this point
 * races a first push that flips it mid-flight, which is exactly how a delete
 * ended up resurrecting in the session store. The push decides.
 */
export async function deleteLocalWorkout(userID: string, id: string): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  const r = await db.runAsync(
    // `last_error` cleared for the same reason as the session delete above.
    `UPDATE workout_cache SET deleted_at = ?, dirty = 1, updated_at = ?,
            last_error = NULL
     WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    now, now, id, userID,
  );
  if (r.changes === 0) {
    // Zero rows has two meanings and they need different answers. Already
    // tombstoned: the caller is asking for a state that already holds, so
    // succeed quietly — a delete that is not idempotent is a worse bug than
    // this one. Genuinely absent (deleted on the web and reconciled away):
    // say so, or the screen navigates back as though it had deleted
    // something.
    const still = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM workout_cache WHERE id = ? AND user_id = ?`, id, userID,
    );
    if (!still) throw new Error('This workout no longer exists on this device.');
    return;
  }
  // Cut the link the same way the server would, and for the same reason.
  //
  // sessions.workout_id is ON DELETE SET NULL server-side. Locally it was
  // left pointing at the deleted plan, which stranded the session
  // *deterministically* rather than as a race: the workout tombstone is
  // pushed first by design, its row then leaves the cache, so
  // `unsyncedWorkoutIDs` no longer lists it, the session is not deferred,
  // and its create is refused with 400 "unknown workout" — a permanent
  // rejection, so retries stop and the training is lost with no repair path.
  //
  // Nulling here mirrors what the server does, so both sides converge. The
  // link is metadata; the training is the data, and only one of them is
  // irreplaceable. `dirty` is deliberately NOT set: an already-synced session
  // needs no push for this, because the server performs the same nulling
  // itself when the delete lands.
  await db.runAsync(
    `UPDATE local_sessions SET workout_id = NULL WHERE workout_id = ? AND user_id = ?`,
    id, userID,
  );
}

/**
 * Workout ids holding local edits the server hasn't got.
 *
 * Distinct from `unsyncedWorkoutIDs`, which asks whether the workout EXISTS
 * server-side (`remote`). This asks whether our copy is newer (`dirty`), which
 * is the question a screen needs before letting a network response overwrite
 * what is on screen.
 *
 * Returned as ids rather than added to `Workout` because that type is the wire
 * contract; local sync bookkeeping does not belong in it.
 */
export async function dirtyWorkoutIDs(userID: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM workout_cache WHERE user_id = ? AND ${workoutOwed}`,
    userID,
  );
  return new Set(rows.map((r) => r.id));
}

/** Workout ids this device holds that the server has not acknowledged. */
export async function unsyncedWorkoutIDs(userID: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM workout_cache WHERE user_id = ? AND remote = 0`,
    userID,
  );
  return new Set(rows.map((r) => r.id));
}

/** Workouts with local changes the server hasn't got. */
export async function countPendingWorkouts(userID: string): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM workout_cache
      WHERE user_id = ? AND ${workoutOwed} AND NOT (${BLOCKED_ROW})`,
    userID,
  );
  return row?.n ?? 0;
}

type WorkoutRow = {
  id: string;
  sport: string;
  name: string;
  goal: string | null;
  items_json: string;
  visibility: string;
  remote: number;
  dirty: number;
  name_dirty: number;
  deleted_at: string | null;
  updated_at: string;
};

/**
 * Push one workout's local state to the server.
 *
 * Mirrors `pushRow` for sessions, including the parts that were learned the
 * hard way there: a tombstone is carried out and only then hard-deleted, a 404
 * counts as success, a permanent refusal restores the row rather than hiding
 * it forever, and the clean-up CASes on `updated_at` so an edit that landed
 * mid-push is not marked as already sent.
 */
async function pushWorkoutRow(
  db: SQLite.SQLiteDatabase,
  row: WorkoutRow,
  userID: string,
  getToken: TokenGetter,
): Promise<void> {
  if (row.deleted_at) {
    // Never pushed, so there is nothing to tell the server. Decided HERE, not
    // at delete time, because `remote` is only trustworthy inside the
    // serialised sync.
    if (row.remote === 0) {
      await db.runAsync(`DELETE FROM workout_cache WHERE id = ? AND user_id = ?`, row.id, userID);
      return;
    }
    try {
      await deleteWorkout(getToken, row.id);
    } catch (err) {
      if (isNotFound(err)) {
        // The server agreeing it is gone IS the state being asked for.
      } else if (isPermanentRejection(err)) {
        // It will refuse identically forever. Keeping the tombstone would
        // hide the plan for the life of the install while pending never
        // reached zero. Restore it: the workout was not deleted.
        await db.runAsync(
          `UPDATE workout_cache SET deleted_at = NULL, dirty = 0 WHERE id = ? AND user_id = ?`,
          row.id, userID,
        );
        throw err;
      } else {
        throw err;
      }
    }
    notePushed(row.id);
    await db.runAsync(`DELETE FROM workout_cache WHERE id = ? AND user_id = ?`, row.id, userID);
    return;
  }

  // Captured BEFORE the create below, because the guard on the rename needs to
  // know whether the workout already existed server-side. Reading `row.remote`
  // afterwards is no good — and neither is re-reading the row, which is what an
  // earlier attempt did: the DB was updated but the in-memory `row` still said
  // `name_dirty = 1`, so the PATCH went out anyway.
  const wasRemote = row.remote === 1;

  if (row.remote === 0) {
    await createWorkout(getToken, {
      id: row.id,
      name: row.name,
      sport: row.sport as Workout['sport'],
      goal: row.goal as Workout['goal'],
      visibility: row.visibility as Workout['visibility'],
    });
    await db.runAsync(`UPDATE workout_cache SET remote = 1 WHERE id = ? AND user_id = ?`,
      row.id, userID);
  }

  let items: WorkoutItem[] = [];
  try {
    items = JSON.parse(row.items_json) as WorkoutItem[];
  } catch {
    // A corrupt blob must not be pushed: replaceItems REPLACES the server's
    // list, so sending [] would turn a local read failure into permanent
    // remote deletion. Same guard sessions carry.
    throw new Error('This workout is corrupted on this device and was not synced.');
  }
  // Each call guarded by its own flag. An ordinary item edit must not also
  // PATCH the name (the extra request per debounced write `local_sessions`
  // learned to avoid), and — the one that actually loses data — a rename must
  // not PUT an item list it may hold a stale copy of.
  if (row.dirty === 1) {
    await replaceItems(getToken, row.id, items);
  }

  // The rename goes LAST, matching `pushRow` for sessions, whose ordering was
  // settled by a real incident. The first cut here did the opposite, reasoning
  // that a failed rename after a successful item push leaves "new items under
  // the old name". It does — but that state is transient, the row stays dirty,
  // and the next pass fixes it. Rename-first trades it for a worse one: a
  // PERMANENTLY refused name aborts the row before the items go out, so every
  // retry replays the same doomed request and the item edits never land at all.
  // That is not hypothetical — an app deployed ahead of the API gets 405 on
  // this route, which `isPermanentStatus` classifies as permanent.
  //
  // `wasRemote` matters: a workout created offline and renamed before its first
  // push is CREATED with the new name already, so a PATCH behind it re-sends the
  // same string. Sessions carry the identical guard.
  if (wasRemote && row.name_dirty === 1) {
    await renameWorkout(getToken, row.id, row.name);
  }

  notePushed(row.id);
  await db.runAsync(
    `UPDATE workout_cache SET dirty = 0, name_dirty = 0 WHERE id = ? AND user_id = ?
     -- Only if nothing changed underneath us mid-push, or we would mark a
     -- newer edit as already sent and silently drop it.
     AND updated_at = ?
     -- And never on a row that became a TOMBSTONE while this push was in
     -- flight. updated_at is millisecond-resolution ISO text and the delete
     -- stamps it from the same wall clock, so a delete landing in the same
     -- millisecond as the snapshot writes an IDENTICAL string, the swap above
     -- matches, and the tombstone is marked as already sent. The push loop
     -- selects on workoutOwed -- (dirty = 1 OR name_dirty = 1) -- so it is
     -- then never sent at all: gone from this phone, alive on the server,
     -- pending reading zero, nothing retrying. Note this statement clears BOTH
     -- flags, which is the only reason declining it is sufficient here.
     -- Reproduced before it was fixed; tombstoneRace.test.ts holds it.
     AND deleted_at IS NULL`,
    row.id, userID, row.updated_at,
  );
}
