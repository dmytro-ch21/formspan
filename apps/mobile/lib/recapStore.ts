/**
 * The year recap on this phone (N593): fetched from the server, which decides
 * everything in it, and kept so it opens without signal after one load.
 *
 * A read cache like `bodyCache.ts`: nothing here is ever sent anywhere, and
 * every row is keyed by athlete, so a second account on the same phone sees
 * nothing of the first's.
 */
import { ApiError, isNotFound } from './apiError';
import { apiRequest } from './apiRequest';
import { getDb } from './db';
import type { RecapWeek } from './recapRidge';
import type { TokenGetter } from './useAuthToken';

export type RecapShape =
  'trailhead' | 'high_plateau' | 'twin_peaks' | 'late_summit' | 'strong_start' | 'centre_peak';

/** A lift's weights are set weights as logged: one dumbbell of a pair. */
export type RecapLift = { exercise: string; from_kg: number; to_kg: number; session_id: string; };

export type Recap = {
  year: number;
  /** `YYYY-MM-DD` of the first and last session. */
  from: string;
  to: string;
  edition: 'full' | 'trailhead';
  ridge: {
    shape: RecapShape;
    weeks: RecapWeek[];
    peak: { start: string; minutes: number };
  };
  totals: { sessions: number };
  // The fact cards (N597). Null means there is no such card; absent means the
  // copy was kept from before the server sent them.
  mat?: { minutes: number; sessions: number } | null;
  iron?: { tonnage_kg: number; lift: RecapLift | null } | null;
  game?: { technique: string; landed: number; sessions: number } | null;
  promotion?: {
    belt: string;
    stripes: number;
    degree: number;
    promoted_on: string;
  } | null;
  /** Earned ones only, oldest first. Absent in a copy kept from before. */
  badges?: { kind: string; achieved_on: string }[];
};

export type StoredRecap = {
  recap: Recap | null;
  dismissed: boolean;
  /** When the server last answered, or null if it never has. */
  fetchedAt: string | null;
};

/** The recap is about the year that has finished. */
export function recapYear(now: Date = new Date()): number {
  return now.getFullYear() - 1;
}

/**
 * The recap to show today: this year's if it has been opened early (N601),
 * otherwise the finished year's.
 */
export async function readShownRecap(
  userID: string,
  now: Date = new Date(),
): Promise<StoredRecap & { year: number }> {
  const current = now.getFullYear();
  const early = await readRecap(userID, current, now);
  if (early.recap) return { ...early, year: current };
  return { ...(await readRecap(userID, recapYear(now), now)), year: recapYear(now) };
}

/** Asks the server about this year first, then the finished one. */
export async function refreshShownRecap(
  userID: string,
  tz: string,
  getToken: TokenGetter,
  now: Date = new Date(),
): Promise<'fresh' | 'none' | 'failed'> {
  // One token for both requests: asking again after the first could hand back
  // another athlete's, if the account changed while it was in flight.
  let token: ReturnType<TokenGetter> | undefined;
  const once: TokenGetter = () => (token ??= getToken());
  const early = await refreshRecap(userID, now.getFullYear(), tz, once);
  if (early === 'fresh') return early;
  return refreshRecap(userID, recapYear(now), tz, once);
}

/** Guards the render against a payload this build cannot draw. */
function parse(payload: string | null): Recap | null {
  if (!payload) return null;
  try {
    const r = JSON.parse(payload) as Recap;
    return Array.isArray(r?.ridge?.weeks) && r.ridge.weeks.length > 0 && r.totals ? r : null;
  } catch {
    return null;
  }
}

export async function readRecap(
  userID: string,
  year: number,
  now: Date = new Date(),
): Promise<StoredRecap> {
  const db = await getDb();
  const row = await db.getFirstAsync<{
    payload: string | null;
    dismissed: number;
    fetched_at: string;
  }>(
    'SELECT payload, dismissed, fetched_at FROM recap_cache WHERE user_id = ? AND year = ?',
    userID,
    year,
  );
  return {
    recap: parse(row?.payload ?? null),
    // 2 is a dismissal made while the year was still running (N601): it does
    // not hide the announcement once the year has ended.
    dismissed: row?.dismissed === 1 || (row?.dismissed === 2 && year === now.getFullYear()),
    fetchedAt: row?.fetched_at ?? null,
  };
}

/**
 * Sessions from that year this phone still owes the server, so the recap may be
 * missing them or showing an older copy. Deleted and unfinished ones are never
 * part of a recap.
 */
export async function countUnsyncedForRecap(userID: string, year: number): Promise<number> {
  const db = await getDb();
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM local_sessions
      WHERE user_id = ? AND dirty = 1 AND deleted_at IS NULL AND ended_at IS NOT NULL
        AND sport IN ('strength', 'bjj', 'running')
        AND julianday(started_at) >= julianday(?) AND julianday(started_at) < julianday(?)`,
    userID,
    new Date(year, 0, 1).toISOString(),
    new Date(year + 1, 0, 1).toISOString(),
  );
  return row?.n ?? 0;
}

async function store(userID: string, year: number, payload: string | null): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO recap_cache (user_id, year, payload, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, year) DO UPDATE SET payload = excluded.payload,
       fetched_at = excluded.fetched_at`,
    userID,
    year,
    payload,
    new Date().toISOString(),
  );
}

/**
 * Asks the server again. `none` means it answered that there is no recap, which
 * clears the stored one; `failed` means it was not reached, and changes nothing.
 */
export async function refreshRecap(
  userID: string,
  year: number,
  tz: string,
  getToken: TokenGetter,
): Promise<'fresh' | 'none' | 'failed'> {
  try {
    const recap = await apiRequest<Recap>(
      getToken,
      `/recaps/${year}?${new URLSearchParams({ tz })}`,
    );
    const payload = JSON.stringify(recap);
    if (!parse(payload)) return 'failed';
    await store(userID, year, payload);
    return 'fresh';
  } catch (err) {
    if (!isNotFound(err) || (err as ApiError).code !== 'not_found') return 'failed';
    await store(userID, year, null);
    return 'none';
  }
}

export async function dismissRecap(
  userID: string,
  year: number,
  now: Date = new Date(),
): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    'UPDATE recap_cache SET dismissed = ? WHERE user_id = ? AND year = ?',
    year === now.getFullYear() ? 2 : 1,
    userID,
    year,
  );
}
