import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { currentAppState } from './appState';
import { isOffline, retryAfterOf } from './apiError';
import { countBlockedRows, countPendingSessions, countPendingWorkouts, syncSessions } from './sessionStore';
import { countPendingPlans, countRefusedPlans, syncPlans } from './plan';
import { pendingFoodCount, syncFood } from './foodLog';
import { pendingSequenceCount, syncSequences } from './sequences';
import { countRejectedRows } from './rejectedRows';
import { reportStuckRows } from './stuckRows';
import { pendingTrackerCount, syncTrackers } from './trackers';
import type { SyncErrorKind } from './sessionStore';
import type { TokenGetter } from './useAuthToken';

/**
 * When training gets off this phone, and who decides.
 *
 * **Before this, nobody decided.** `syncSessions` was fired and forgotten from
 * seven call sites — session focus, the exercise picker, finishing a session,
 * starting one, Today's mount, a manual Retry. Each was a guess that *now*
 * might be a good moment. The consequence an athlete meets: log a whole
 * session in a basement gym, walk out into signal, and nothing happens. The
 * training sits on the phone until you happen to open a screen whose mount
 * fires a sync. There is no timer, no connectivity trigger, and nothing that
 * notices you came back.
 *
 * So this module owns the question. The call sites keep saying *"something
 * changed"*; this decides when to act on it.
 *
 * **Reachability, not radio state.** There is deliberately no
 * `expo-network`/NetInfo dependency here. The question worth answering is "can
 * I reach VOLA", and the OS answers a different one — a phone associated with
 * gym wifi that has no upstream reports itself perfectly connected, which is
 * exactly the case that started this whole thread. So online/offline is
 * inferred from whether requests actually succeed: an `OfflineError` means
 * offline, a completed sync means online. The OS listener is worth adding
 * later purely to *shorten* the wait after signal returns — it would be an
 * optimisation over the backoff below, not the source of truth.
 *
 * **What it does NOT do:** background sync. Nothing runs while the app is
 * killed or suspended — iOS would need a background task capability, and
 * pretending otherwise in the UI would be worse than the honest "syncs when
 * you open it" this gives.
 */

/** Everything the UI needs to say something truthful about sync state. */
export type SyncState = {
  /** A run is in progress right now. */
  syncing: boolean;
  /**
   * Rows holding local edits the server hasn't got and that WILL go out on
   * their own — queued, or retrying.
   *
   * Excludes rows waiting on a person (N167/#544): a row the server refused
   * permanently used to count here forever, so the badge could never reach
   * zero and the foreground trigger re-sent a request that would be refused
   * identically on every app open. Those rows are `needsAttention` now.
   */
  pending: number;
  /**
   * Rows held back this run because something they depend on hasn't synced.
   *
   * Separate from an error on purpose: a session whose workout has not
   * reached the server is *waiting*, and saying "sync failed" would both
   * alarm the athlete and misdescribe a state that resolves itself.
   */
  deferred: number;
  /**
   * Rows that will not sync until a person acts — N167/#544.
   *
   * Sessions and workouts the server refused but the phone still owes
   * (`countBlockedRows`), plus food entries and sequences it refused and has
   * stopped sending (`countRejectedRows`), plus plans in either state
   * (`countRefusedPlans`, N564/#1106 — a refused plan, and a removal the server
   * refused and the phone put back). Separate from `pending` because
   * they answer opposite questions: pending is "this resolves itself",
   * needsAttention is "this never will".
   *
   * It exists so a refused row stays DISCOVERABLE once it leaves `pending`.
   * `lastError` alone cannot do that job: it lives in memory, so a cold start
   * has none, and the chip — the only route to the repair screen — would
   * render nothing while a refused session sat on that screen.
   */
  needsAttention: number;
  /** When a run last completed with nothing failing. */
  lastSyncAt: number | null;
  /**
   * Why the last run failed, or null.
   *
   * Held separately from `pending` because they answer different questions:
   * pending>0 with no error is "not yet", pending>0 with an error is "and
   * here is what went wrong".
   */
  lastError: string | null;
  /**
   * Last observed reachability. Starts optimistic — assuming offline before
   * trying would delay the first sync for no reason.
   */
  online: boolean;
};

/**
 * Backoff between automatic retries, in ms.
 *
 * Ends at five minutes rather than growing forever: the thing being waited on
 * is usually a person walking out of a basement, and a schedule that has
 * drifted to an hour would leave a finished workout unsynced long after the
 * phone had signal again. The last entry repeats.
 *
 * **This is a FLOOR, not the whole answer (F17, #403).** A 429 tells us
 * exactly how long the server wants us to wait, via `Retry-After`, and this
 * ladder used to be blind to it — a 300s server limit got hit again at the
 * 5s/15s/60s marks before the ladder ever caught up, three wasted attempts
 * against a budget the server had already named. `schedule()` now takes the
 * LONGER of this ladder's step and the most recent run's `Retry-After`, never
 * the shorter: a server delay under the current step must not shorten it —
 * the ladder already backs off for reasons the server said nothing about
 * (repeated transient failures), and a lenient 429 must not undo that.
 */
const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000];

let state: SyncState = {
  syncing: false,
  pending: 0,
  deferred: 0,
  needsAttention: 0,
  lastSyncAt: null,
  lastError: null,
  online: true,
};

const listeners = new Set<(s: SyncState) => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let failures = 0;
/**
 * The longest `Retry-After` the most recent run's failures carried, in ms —
 * 0 when none did (F17, #403).
 *
 * Deliberately recomputed FRESH from each run's own failures rather than
 * accumulated across runs: a run that fails for an unrelated reason (offline,
 * a 5xx) has no `Retry-After` to report, and `schedule()` reading a stale
 * value from three runs ago would hold up a sync the server said nothing
 * about this time. `run()` overwrites this every time it emits a failure.
 */
let pendingRetryAfterMs = 0;
/** Set while a run is in flight, so overlapping requests coalesce. */
let running: Promise<void> | null = null;
/** A change arrived while a run was in flight — run once more after it. */
let dirtyAgain = false;
let creds: { userID: string; getToken: TokenGetter } | null = null;

function emit(next: Partial<SyncState>): void {
  state = { ...state, ...next };
  for (const l of listeners) {
    try {
      l(state);
    } catch {
      // One throwing subscriber must not abort the rest, nor reject the
      // un-awaited run and leave `syncing: true` stuck on forever.
    }
  }
}

export function subscribeSync(fn: (s: SyncState) => void): () => void {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

export function syncState(): SyncState {
  return state;
}

/**
 * Who to sync as. Set once the athlete is known, cleared on sign-out.
 *
 * Held here rather than passed per call so the AppState listener and the
 * backoff timer — neither of which has a React context — can run a sync.
 */
export function setSyncIdentity(userID: string | null, getToken: TokenGetter | null): void {
  if (!userID || !getToken) {
    creds = null;
    cancelTimer();
    failures = 0;
    pendingRetryAfterMs = 0;
    // Not a "synced" state — an unknown one. Reporting 0 pending for a
    // signed-out app would let the UI claim everything is safely on the
    // server when we simply have no one to ask about.
    emit({ syncing: false, pending: 0, deferred: 0, needsAttention: 0, lastError: null, lastSyncAt: null });
    return;
  }
  creds = { userID, getToken };
  void refreshPending();
  request('sign-in');
}

function cancelTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/**
 * Recount what's waiting, without syncing. Cheap: two indexed COUNTs.
 *
 * Workouts are counted as well as sessions, and not for the badge's sake:
 * `pending` gates the machinery. `schedule()` refuses to set a retry timer
 * when it reads 0, and the foreground trigger declines to sync. So while this
 * counted sessions only, an edited plan that failed transiently — a 5xx,
 * which leaves `online: true` — got no backoff retry and no foreground retry,
 * and could sit on the device indefinitely until some unrelated action
 * happened to call `request()`. The offline case survived only by accident,
 * because `!state.online` trips the foreground gate on its own.
 */
export async function refreshPending(): Promise<void> {
  if (!creds) return;
  try {
    const [sessions, workouts, plans, sequences, food, trackers] = await Promise.all([
      countPendingSessions(creds.userID),
      countPendingWorkouts(creds.userID),
      countPendingPlans(creds.userID),
      // Counted here too, or a chain captured in a dead-spot sits in the
      // outbox while the sync screen reports nothing owed — which reads as
      // "it saved" and is exactly the reassurance that must not be false.
      pendingSequenceCount(creds.userID),
      pendingFoodCount(creds.userID),
      // Counted here too, for the reason the sequences line above records: a
      // cup tapped in a dead spot must not sit in the outbox while the sync
      // screen reports nothing owed — which reads as "it saved".
      pendingTrackerCount(creds.userID),
    ]);
    emit({ pending: sessions + workouts + plans + sequences + food + trackers });
  } catch {
    // A failed count must not break anything; the number is advisory.
  }
  // Its own step, after `pending` and outside its try: N167's first slice
  // shipped — and review caught — a `Promise.all` that let a failing new read
  // blank an existing one. A failing attention count must never cost the
  // pending count, which gates the retry machinery — and that guarantee lives
  // in `refreshNeedsAttention` being unable to reject, not in this call site.
  await refreshNeedsAttention();
}

/**
 * Recount the rows that need a person — N167/#544.
 *
 * Emitted only when EVERY part was read (three since N564 added plans). Half a count is not a smaller
 * truth, it is a wrong one: if the half that failed held the only refused row,
 * emitting the other half would paint `0` and the chip would say nothing is
 * wrong. So a failed read leaves the last known value standing — the
 * conservative direction for a number whose job is to keep a problem visible.
 * This is the opposite of the sync screen's lists (three since N564), which
 * render independently, and deliberately so: there each list is complete in itself,
 * here one number is the sum.
 */
async function refreshNeedsAttention(): Promise<void> {
  // TOTAL: this function cannot reject, and the first version could.
  //
  // It was written with `Promise.allSettled` and a comment promising that a
  // failing attention count could never cost the retry machinery. Both were
  // true only for an ASYNC failure. `allSettled` settles promises; it does not
  // catch a SYNCHRONOUS throw while its input array is being built — so
  // `countBlockedRows(userID)` throwing before returning a promise escaped it,
  // and because `refreshPending` awaits this outside its own try, the throw
  // rejected `refreshPending` itself and took the backoff ladder and the
  // foreground trigger with it. `sync.test.ts` caught it: 32 tests, one
  // error. That file's own comments record the same shape three times over,
  // each time an outbox joined the count — this was the fourth, and the first
  // to escape the swallowing catch rather than land in it.
  //
  // The try/catch is what makes the call-site comment in `refreshPending`
  // true. `allSettled` stays for what it is actually good at: one half
  // failing asynchronously must not be read as the other half's answer.
  try {
    if (!creds) return;
    const userID = creds.userID;
    const [blocked, refused, plans] = await Promise.allSettled([
      countBlockedRows(userID),
      countRejectedRows(userID),
      countRefusedPlans(userID),
    ]);
    // An account switch mid-await must not paint the previous athlete's count.
    if (creds?.userID !== userID) return;
    if (
      blocked.status !== 'fulfilled' ||
      refused.status !== 'fulfilled' ||
      plans.status !== 'fulfilled'
    ) {
      return;
    }
    emit({ needsAttention: blocked.value + refused.value + plans.value });
  } catch {
    // Advisory, like `pending`. The last known value stands — the conservative
    // direction for a number whose job is to keep a problem visible.
  }
}

/**
 * "Something changed, or might have" — the only thing call sites need to say.
 *
 * Deliberately fire-and-forget and cheap to call: screens should not be
 * choosing sync moments, and should not have to care whether one is already
 * running. Overlapping requests coalesce into the run in flight plus at most
 * one more, so a burst of set edits does not become a burst of syncs.
 */
export function request(reason: string): void {
  if (!creds) return;
  if (running) {
    dirtyAgain = true;
    return;
  }
  cancelTimer();
  void run(reason);
}

/**
 * The most actionable classification across both outboxes.
 *
 * `offline` outranks everything — if the server could not be reached at all,
 * that is the fact worth acting on. `transient` outranks `permanent` because
 * it is the one that must keep the retry ladder alive: a run containing both
 * a doomed row and a retryable one still has work to come back for.
 */
function rankKind(
  a: SyncErrorKind | undefined,
  b: SyncErrorKind | undefined,
): SyncErrorKind | undefined {
  if (a === 'offline' || b === 'offline') return 'offline';
  if (a === 'transient' || b === 'transient') return 'transient';
  return a ?? b;
}

async function run(reason: string): Promise<void> {
  if (!creds || running) return;
  const { userID, getToken } = creds;

  // Assigned before the emit: listeners run synchronously, and one that
  // called `request()` would otherwise see `running === null` and start a
  // second run.
  running = (async () => {
    let retry = false;
    // Whether this pass demonstrably reached the server — N565/#1108. Only
    // then is the stuck-row report worth attempting: it is when refusals get
    // written, and a flush with no signal only turns a report into a loss.
    let reachedServer = false;
    try {
      const sessionResult = await syncSessions(userID, getToken);

      // Plans AFTER sessions, and the order is load bearing.
      //
      // `syncSessions` is what pushes dirty workouts, and `plans.workout_id` is
      // a real FK server-side — so a plan whose template has not landed is
      // refused with a 4xx, which classifies as `permanent` and would make the
      // orchestrator give up on a plan that is perfectly fine. Running plans
      // second means `unsyncedWorkoutIDs` is accurate when the plan push reads
      // it to decide what to defer.
      const planResult = await syncPlans(userID, getToken);

      // Sequences LAST, and unlike the plans ordering above this one is not
      // load-bearing — a sequence references techniques from the shared
      // library, which the server already has, so it has no local dependency
      // to wait for. Ordered last simply because it is the newest and least
      // proven of the three; if it ever starts throwing, the two outboxes that
      // carry an athlete's actual training have already drained.
      const sequenceResult = await syncSequences(userID, getToken);

      // Food last, like sequences: nothing depends on it having landed, and a
      // failure here must not stop a session or a plan from being pushed. Both
      // outboxes are independent of the FK ordering above.
      const foodResult = await syncFood(userID, getToken);

      // Trackers last, like sequences and food: nothing else depends on a cup
      // having landed, and a failure here must not stop a session being pushed.
      // Its own two queues are ordered internally — definitions before entries,
      // because tracker_id is a real foreign key server-side.
      const trackerResult = await syncTrackers(userID, getToken);

      // Merged so one failing half cannot be masked by the other succeeding.
      // Both surfaces — the pending count and the error banner — describe the
      // whole outbox, not one table of it.
      //
      // `errorKind` is RANKED, not `??`-ed. With `??` the classification is
      // order-dependent and sessions always win, so a permanently-refused
      // session — which stays dirty with a `last_error` indefinitely — would
      // report `permanent` forever and `retry = kind !== 'permanent'` below
      // would stop retrying a plan that failed on a perfectly retryable 5xx.
      // It would also claim `online: true` while the device was offline, if
      // the offline half happened to be the plans. Both modules define a
      // precedence for exactly this; discarding it at the merge point undoes
      // the work.
      const result = {
        failed:
          sessionResult.failed +
          planResult.failed +
          sequenceResult.failed +
          foodResult.failed +
          trackerResult.failed,
        // Neither sequences nor food have deferred state: nothing about a
        // captured chain or a logged meal can be waiting on another local row
        // to land first, so there is nothing to add here. Written out rather
        // than omitted, because a `+ 0` that is actually a missing term is the
        // kind of thing that reads as a bug.
        deferred: sessionResult.deferred + planResult.deferred,
        error:
          sessionResult.error ??
          planResult.error ??
          sequenceResult.error ??
          foodResult.error ??
          trackerResult.error,
        // RANKED across all three, for the reason spelled out above: `??` makes
        // the classification order-dependent, so a permanently-refused session
        // would mask a sequence that failed on a perfectly retryable 5xx and
        // the orchestrator would stop retrying it.
        errorKind: rankKind(
          rankKind(
            rankKind(
              rankKind(sessionResult.errorKind, planResult.errorKind),
              sequenceResult.errorKind,
            ),
            foodResult.errorKind,
          ),
          trackerResult.errorKind,
        ),
        // The MAXIMUM across all five, not the last one seen (F17, #403):
        // whichever queue hit the longest server-advertised wait is the one
        // that should set the pace, the same reasoning `errorKind`'s ranking
        // above already applies to classification.
        retryAfterMs: Math.max(
          sessionResult.retryAfterMs ?? 0,
          planResult.retryAfterMs ?? 0,
          sequenceResult.retryAfterMs ?? 0,
          foodResult.retryAfterMs ?? 0,
          trackerResult.retryAfterMs ?? 0,
        ),
      };

      // The account may have changed while this ran.
      if (creds?.userID !== userID) return;

      reachedServer = result.errorKind !== 'offline';
      emit({ deferred: result.deferred });

      if (result.failed > 0) {
        failures++;
        // Recomputed from THIS run's failures, not accumulated — see the
        // module-level doc comment on `pendingRetryAfterMs`.
        pendingRetryAfterMs = result.retryAfterMs;
        const kind: SyncErrorKind = result.errorKind ?? 'transient';
        emit({
          lastError: result.error ?? 'Sync failed.',
          // Classified server-side of this boundary, from the error object.
          // This used to match on the message text, which the API conventions
          // forbid — and which would have inverted silently the first time
          // someone reworded our own offline copy.
          online: kind !== 'offline',
        });
        // A permanent rejection will be refused identically forever. Retrying
        // it costs a doomed request every backoff tick and every foreground,
        // for the life of the install, and the row stays dirty so `pending`
        // never reaches 0 to stop it. The error is already surfaced; leave it
        // to the athlete (or a later tombstone/repair path) rather than
        // grinding.
        retry = kind !== 'permanent';
      } else {
        failures = 0;
        pendingRetryAfterMs = 0;
        emit({ lastError: null, lastSyncAt: Date.now(), online: true });
      }
    } catch (err) {
      // Same recheck as the success path: without it, a sign-out or account
      // switch mid-run leaves the previous athlete's error on screen.
      if (creds?.userID !== userID) return;
      failures++;
      // Defensive, not load-bearing: the five outboxes above catch per-row
      // and never throw a raw `ApiError` up to here, so this branch is for
      // something unexpected — but if it ever IS one, the same rule applies
      // as everywhere else: recomputed fresh, not accumulated.
      pendingRetryAfterMs = retryAfterOf(err) ?? 0;
      emit({
        lastError: err instanceof Error ? err.message : String(err),
        // **`isOffline`, deliberately narrow.** This drives the word
        // "Connected"/"No connection" on the sync screen, so it is the one
        // place the N55 distinction changes an answer rather than preserving
        // one: a `RequestDroppedError` was thrown *because* VOLA answered a
        // probe, and reporting "No connection" over the top of that evidence
        // is the same confident false statement in a smaller font.
        online: !isOffline(err),
        // Cleared, not carried. The run threw before reporting a count, so
        // the previous run's number describes nothing that is true now.
        deferred: 0,
      });
      retry = true;
    } finally {
      if (creds?.userID !== userID) {
        // Torn down mid-run. Do not write this run's counts over the state
        // `setSyncIdentity` just cleared.
        emit({ syncing: false });
        return;
      }
      emit({ syncing: false });
      // Recount BEFORE deciding to retry. `schedule()` refuses to set a timer
      // with nothing pending, and reading a stale count here would skip the
      // retry for exactly the rows that need it — a session created moments
      // ago whose count hadn't been refreshed yet still reads as 0.
      await refreshPending();
      if (retry) schedule();
      // Fire-and-forget, AFTER the retry decision, and unable to reject
      // (`reportStuckRows` catches everything): a report must never delay or
      // break the machinery that gets training off the phone. It decides for
      // itself whether one is due — at most daily unless the counts change.
      if (reachedServer) {
        void reportStuckRows(userID, { isCurrent: () => creds?.userID === userID });
      }
    }
  })();

  emit({ syncing: true });

  try {
    await running;
  } finally {
    running = null;
    if (dirtyAgain) {
      dirtyAgain = false;
      // Something landed mid-run; it was not included, so go again.
      request(`${reason}+queued`);
    }
  }
}

/**
 * Retry later, and only if there is something to retry for.
 *
 * Scheduling a timer with nothing pending would wake the app up to do
 * nothing, forever, on the chance the network improved.
 */
function schedule(): void {
  cancelTimer();
  if (state.pending === 0) return;
  // Clamped at both ends. `syncNow` zeroes `failures`, and it can do so while
  // a failing run is suspended on an await — so this can be reached with
  // failures === 0 and read BACKOFF_MS[-1], i.e. undefined, i.e. setTimeout
  // fires immediately.
  const step = BACKOFF_MS[Math.max(0, Math.min(failures - 1, BACKOFF_MS.length - 1))];
  // THE LADDER IS A FLOOR (F17, #403). `Math.max`, never `??` and never a
  // straight substitution: a server delay SHORTER than the current step must
  // not shorten it (the ladder is already backing off for reasons the server
  // said nothing about), and a server delay LONGER than the step must be
  // honoured rather than burning a retry under it. Equal to the step changes
  // nothing either way, which is exactly what "floor" means at the boundary.
  const wait = Math.max(step, pendingRetryAfterMs);
  timer = setTimeout(() => {
    timer = null;
    request('backoff');
  }, wait);
}

/**
 * Sync when the app comes back to the foreground.
 *
 * This is the trigger that matters most, and the one that was missing: the
 * common shape is *finish a workout in a basement, pocket the phone, walk
 * out, open the app later*. That last step is a foreground transition, and
 * nothing was listening for it.
 *
 * Registered once at module scope rather than per screen — a listener per
 * mounted screen is how you get five syncs for one transition.
 */
let appStateSub: { remove: () => void } | null = null;

export function startSyncOrchestrator(): () => void {
  appStateSub?.remove();
  let previous: AppStateStatus = currentAppState();
  appStateSub = AppState.addEventListener('change', (next) => {
    // Compared, not regex-matched. `AppState.currentState` is documented as
    // possibly null at startup (and is not a string under jest), so calling
    // `.match` on it throws — taking the foreground trigger down with it, and
    // silently, since this runs inside a listener nobody awaits. A test found
    // this before a device did.
    const wasAway = previous === 'background' || previous === 'inactive';
    const returned = wasAway && next === 'active';
    previous = next;
    if (!returned) return;
    // A resume is also the moment to re-check what is waiting: the app may
    // have been killed and relaunched with rows still dirty.
    void refreshPending().then(() => {
      if (state.pending > 0 || !state.online) request('foreground');
    });
  });
  return () => {
    appStateSub?.remove();
    appStateSub = null;
    cancelTimer();
  };
}

/**
 * Sync state, for anything that wants to say something about it.
 *
 * A subscription rather than a context: the orchestrator is module state
 * because timers and the AppState listener live outside React, and wrapping
 * that in a provider would only add a layer that forwards it.
 */
export function useSyncState(): SyncState {
  const [s, setS] = useState<SyncState>(syncState);
  useEffect(() => subscribeSync(setS), []);
  return s;
}

/**
 * Sync now, and tell me how it went.
 *
 * For the one place a person explicitly asked — a Retry button. Everything
 * else should use `request`, which is allowed to decide that now is not the
 * moment. This always attempts, and resolves when the attempt is over so the
 * caller can report the outcome rather than guessing.
 */
export async function syncNow(): Promise<SyncState> {
  if (!creds) return state;
  cancelTimer();
  failures = 0;
  // A LOOP, not a single await. `run`'s finally re-fires when `dirtyAgain` is
  // set, occupying `running` again in the same microtask that resolves our
  // await — so a single `await running` then hits `run`'s in-flight guard and
  // returns having done nothing, while reporting the previous run's error and
  // stopping the spinner. That interleaving is reachable on exactly the tap
  // this button exists for: every foreground with pending rows sets
  // `dirtyAgain`.
  while (running) await running.catch(() => {});
  await run('manual').catch(() => {});
  return state;
}
