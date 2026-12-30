import "server-only";

import { auth } from "@clerk/nextjs/server";
import { newTraceId, traceparent } from "./trace";
import { isTimeout, withDeadline } from "./deadline";
import { API_BASE } from "./apiConfig";
import { failureDigest, kindForStatus, withFailureDigest } from "./adminFailure";

export type AdminUserSummary = {
  user_id: string;
  display_name: string | null;
  /** Sessions logged, all time. Was `activity_count`, from a table nothing writes. */
  session_count: number;
  /** Most recent session start — the best liveness signal that exists. */
  last_session_at: string | null;
  /** Sets logged. Separates "started two sessions" from "trained twice". */
  set_count: number;
  /** Enabled disciplines, resolved server-side through the registry. */
  modules: string[];
  created_at: string | null;
  /**
   * Whether this account has an uploaded avatar (N12) — no URL, just the
   * fact that decides whether "Remove avatar" is a real action on this
   * account's page. Seeing the image itself means opening the account in
   * the app; this console has no presigning of its own to show one.
   */
  has_avatar: boolean;
};

/** Carries the HTTP status so the error boundary can tell 403 from 5xx. */
export class ApiError extends Error {
  /**
   * How `error.tsx` tells 403 from 5xx — F65 (#1182). It used to find the
   * status in `message`, and a production build never sends a Server Component
   * error's message to the browser, so every failure there read as "confirm the
   * API is running". `digest` is the field that crosses; `adminFailure.ts` has
   * the measurement and the format.
   */
  readonly digest: string;

  constructor(
    public readonly status: number,
    path: string,
    /** The backend's error code — the part of the shape that is contractual. */
    public readonly code = "",
    /** The backend's own message, when it sent one worth showing. */
    public readonly detail = "",
  ) {
    // The status stays in the message for the server log, which is where the
    // message still arrives. The boundary no longer reads it (see `digest`).
    // Callers that want clean copy read `detail`.
    super(detail ? `API responded ${status} for ${path}: ${detail}` : `API responded ${status} for ${path}`);
    this.name = "ApiError";
    this.digest = failureDigest(kindForStatus(status), status);
  }
}

/**
 * `adminFetchUnbounded` under the deadline (N159, #576): a hung backend ends a
 * render with a `TimeoutError` instead of holding it until the runtime gives up.
 */
async function adminFetch<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  try {
    return await withDeadline(undefined, {}, (signal) => adminFetchUnbounded<T>(path, init, signal));
  } catch (err) {
    // F65: `ApiError` stamps its own digest. A `TimeoutError` is deadline.ts's
    // class — a copy of web's, kept free of admin-only concerns — so it is
    // classified here, at the one door every admin read goes through.
    if (isTimeout(err)) throw withFailureDigest(err, "timeout");
    throw err;
  }
}

/**
 * Server-side fetch against the admin-only backend endpoints. The backend
 * independently enforces the ADMIN_USER_IDS allowlist (auth.RequireAdmin) —
 * this app's own gate in users/layout.tsx is defence in depth for the UI,
 * not the security boundary.
 *
 * `cache: "no-store"` because admin views must show current state, never a
 * stale render of someone's account.
 */
async function adminFetchUnbounded<T>(
  path: string,
  init: { method: string; body: unknown } | undefined,
  signal: AbortSignal,
): Promise<T> {
  const { getToken } = await auth();
  const token = await getToken();
  if (!token) {
    // Without this, the header becomes the literal "Bearer null" and the
    // backend's 401 looks like a server fault rather than a missing session.
    throw new ApiError(401, path);
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        // Correlates this admin read with the API's structured logs, same as
        // apps/web and apps/mobile already do for their own calls.
        traceparent: traceparent(newTraceId()),
        ...(init ? { "Content-Type": "application/json" } : {}),
      },
      body: init ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      signal,
    });
  } catch (err) {
    // The deadline's own abort lands here too, and `withDeadline` names that
    // one a TimeoutError. Anything else is the connection failing — refused,
    // DNS, TLS — which is the one failure "confirm the API is running" is the
    // right advice for (F65).
    if (signal.aborted) throw err;
    throw withFailureDigest(err, "unreachable");
  }

  if (!res.ok) {
    throw await apiErrorFrom(res, path);
  }
  // 204 (adminClearAvatar, N12) has no body — every call site before it
  // returned JSON, so nothing here needed this until now. `res.json()` on an
  // empty body throws a SyntaxError that reads as a fault in the request
  // rather than in this function's own assumption.
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/**
 * Reads the backend's `{error:{code,message}}` body so a write can show the
 * operator what was actually wrong.
 *
 * The messages here are worth surfacing verbatim rather than replacing with a
 * generic one: content authoring has eighteen fields, and the API deliberately
 * names the offending value and the legal set ("position %q is not one the
 * library uses — pick one of: …"). Swallowing that means opening the source to
 * find out which field was rejected.
 *
 * Branch on `code`, never on `message` — the codes are the contract, the
 * messages are not.
 */
async function apiErrorFrom(res: Response, path: string): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body?.error?.message) {
      return new ApiError(res.status, path, body.error.code ?? "", body.error.message);
    }
  } catch {
    // A non-JSON body (a proxy's HTML 502, say) is not worth failing over —
    // fall through to the status-only error.
  }
  return new ApiError(res.status, path);
}

export async function listUsers(): Promise<AdminUserSummary[]> {
  const data = await adminFetch<{ users: AdminUserSummary[] }>("/admin/users");
  return data.users;
}

export type AdminSessionSummary = {
  id: string;
  sport: string;
  name: string;
  started_at: string;
  /** Null means still in progress — at a week old, that is itself a finding. */
  ended_at: string | null;
  set_count: number;
};

export type AdminUserDetail = {
  user: AdminUserSummary;
  recent_sessions: AdminSessionSummary[];
};

/**
 * One athlete: the summary row plus the sessions behind it.
 *
 * A single request — the summary and the session list are batched into one
 * round trip server-side rather than fetched as two calls from here.
 *
 * Throws ApiError(404) for an id nobody has ever used, which the page turns
 * into a real not-found. The old activities-only page could not tell a wrong
 * id from an empty account and said so in its own copy.
 */
export async function getUserDetail(userID: string): Promise<AdminUserDetail> {
  return adminFetch<AdminUserDetail>(`/admin/users/${encodeURIComponent(userID)}`);
}

/**
 * BJJ rank, admin's read-only half of `internal/modules/bjj`.
 *
 * `current` is DERIVED server-side from `promotions`, not stored — see the
 * backend's `StandingFrom`. Admin never edits a rank; it only shows one
 * beside the athlete, so there's no input type here, only the read shape.
 */
export type BjjBelt = "white" | "blue" | "purple" | "brown" | "black";

export type BjjRank = {
  belt: BjjBelt;
  stripes: number;
  /** Black-belt degrees. 0 on every other belt. */
  degree: number;
};

export type BjjStanding = {
  /** Null means no rank recorded — a real state, not a loading placeholder. */
  current: BjjRank | null;
  time_at_current_days: number | null;
};

/**
 * A user with no promotions answers 200 with `current: null` — the same as a
 * real account that has never recorded one. This endpoint doesn't distinguish
 * "no such user" from "no rank yet", so callers only fetch it for a user
 * `getUserDetail` has already confirmed exists.
 */
export async function getUserBjjStanding(userID: string): Promise<BjjStanding> {
  return adminFetch<BjjStanding>(`/admin/users/${encodeURIComponent(userID)}/bjj/standing`);
}

/**
 * N12's moderation answer: remove a specific account's avatar. There is no
 * in-app report flow yet, so this is reached however a complaint reaches an
 * operator today (email, a DM) — the same way every other admin action in
 * this console is initiated.
 */
export async function clearAvatar(userID: string): Promise<void> {
  await adminFetch<void>(`/admin/users/${encodeURIComponent(userID)}/avatar`, {
    method: "DELETE",
    body: undefined,
  });
}

// `listUserActivities` and the `Activity` type lived here. Both are gone:
// nothing rendered them once the detail page moved to sessions, and the table
// they read has had no writer since the in-app logging form was removed. The
// backend route survives as the only read path for the rows that predate that.

export type HealthEventKind = "server_error" | "slow_request" | "client_error" | "sync_blocked";

export type HealthEvent = {
  id: number;
  occurred_at: string;
  /**
   * `api` was measured by the server; `client` was claimed by an app. Kept
   * distinct on screen too — an operator needs to know which of the two they
   * are looking at before deciding how much to trust it.
   */
  source: "api" | "client";
  kind: HealthEventKind;
  user_id: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  duration_ms: number | null;
  error_code: string;
  message: string;
  /** Pivot from this row to the full request in the log stream. */
  request_id: string;
  trace_id: string;
  details: Record<string, unknown> | null;
};

export type HealthSummary = {
  since: string;
  /** Every event, stuck-row reports included: `by_kind` plus `stuck_row_reports`. */
  total: number;
  /** `sync_blocked` here counts give-ups only, never the daily stuck-row reports (F66). */
  by_kind: Record<string, number>;
  /** Distinct people, not events — see the API description for why. */
  affected_users: number;
  slowest_paths_ms: Record<string, number>;
  stuck_row_reports: number;
  stuck_row_athletes: number;
  /** From each athlete's latest report, most athletes first. */
  stuck_rows: HealthStuckRowGroup[];
};

export type HealthStuckRowGroup = {
  /** The device's sync domain, as the report names it. */
  entity: string;
  state: "blocked" | "refused";
  /** A contract error code, or `unknown`, `no_http_code` or `other`. */
  code: string;
  athletes: number;
  rows: number;
};

export type HealthReport = { summary: HealthSummary; events: HealthEvent[] };

/**
 * Recent operational problems.
 *
 * `userID` narrows to one athlete — the question "is this specific person
 * having trouble?", which had no answer at all before this because the logs
 * carried no user id. The user-detail page is now that consumer.
 */
export async function fetchHealth(opts: { hours?: number; userID?: string } = {}) {
  const params = new URLSearchParams();
  if (opts.hours) params.set("hours", String(opts.hours));
  if (opts.userID) params.set("user_id", opts.userID);
  const qs = params.toString();
  return adminFetch<HealthReport>(`/admin/health${qs ? `?${qs}` : ""}`);
}

/**
 * A technique as the catalog stores it.
 *
 * snake_case throughout, matching the wire and the Postgres columns 1:1 — see
 * docs/architecture/api-conventions.md. No camelCase mapping layer on purpose:
 * a second set of names is a second thing to keep in step with eighteen fields.
 */
export type Technique = {
  id: string;
  name: string;
  aliases: string[];
  category: string;
  /** advance | reverse | escape | control | finish, or empty. */
  function?: string;
  position: string;
  position_detail: string;
  /** Where it LEAVES you. Empty means not recorded, never "goes nowhere". */
  to_position?: string;
  gi_no_gi: string;
  typical_belt: string;
  description: string;
  when_to_use: string;
  setup_from: string[];
  common_next_moves: string[];
  common_counters: string[];
  video_reference: string;
  source_notes: string;
  ibjjf_ruleset_id: string;
  /**
   * "admin" for everything the admin list returns.
   *
   * Only populated on `/admin/techniques` — the public `GET /techniques/{id}`
   * does not select it and the contract does not promise it there. Do not
   * derive ownership from this field on a technique read the public way: it
   * comes back undefined, which reads as "not admin" and marks everything
   * deploy-owned. Use membership of `listAuthoredTechniques()` instead.
   */
  source?: string;
  /**
   * "published", "draft" or "retired" (F23/#523); absent means published.
   *
   * Present on every `/admin/*` response. On the public read
   * (`getTechnique`), absent means published exactly as before — but a
   * RETIRED technique now comes back too (unlike a draft, which still 404s
   * there), with `status: "retired"` so a screen reached from an existing
   * curriculum item or session tag can say "no longer taught" rather than
   * nothing.
   */
  status?: string;
  created_at?: string;
  updated_at?: string;
};

/**
 * The techniques the console owns, or — with a query — any technique at all.
 *
 * The authored set is the default because it is what you were just working on,
 * and what `exportcontent -adopt` drains. Search reaches the rest: since the
 * authoring spreadsheet was retired every row is editable, so a console that
 * could only show its own handful could not fix the typo you came to fix.
 *
 * The two are one endpoint rather than two because they return the same shape
 * and the screen renders them the same way; only the heading differs.
 */
export async function listAuthoredTechniques(query?: string): Promise<Technique[]> {
  const q = query?.trim();
  const data = await adminFetch<{ techniques: Technique[] }>(
    q ? `/admin/techniques?q=${encodeURIComponent(q)}` : "/admin/techniques",
  );
  return data.techniques;
}

/**
 * The position vocabulary, DERIVED server-side from the catalog rather than
 * listed here.
 *
 * A hardcoded copy is how the editor's dropdown and the validator drift apart,
 * and the failure that follows is the quiet kind: a technique filed under a
 * position no filter matches renders fine and returns nothing forever.
 */
export async function listPositions(): Promise<string[]> {
  const data = await adminFetch<{ positions: string[] }>("/admin/techniques/positions");
  return data.positions;
}

/**
 * One technique, full detail, from the public read path.
 *
 * Note the shape difference, which is easy to get wrong and fails silently:
 * this endpoint returns the technique at the TOP LEVEL, while the admin write
 * endpoints wrap theirs in `{ "technique": … }`. Reading `.technique` here
 * yields undefined rather than an error, so the edit page rendered a 404 for
 * an id that plainly exists — caught in the browser, not by the typechecker,
 * because the assertion was the lie.
 */
export async function getTechnique(id: string): Promise<Technique> {
  return adminFetch<Technique>(`/techniques/${encodeURIComponent(id)}`);
}

/**
 * The admin-writable surface.
 *
 * `id` and `source` are absent deliberately, matching the backend's own
 * request type: the id is derived from the name at creation and immutable
 * after, because it is already a foreign key in athletes' training records.
 */
export type TechniqueWrite = Omit<
  Technique,
  "id" | "source" | "created_at" | "updated_at"
>;

export async function createTechnique(body: TechniqueWrite): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>("/admin/techniques", {
    method: "POST",
    body,
  });
  return data.technique;
}

/**
 * One recorded state of a catalog row, as it looked after a console write.
 *
 * `T` is REQUIRED rather than defaulting to `Technique`. It defaulted for as
 * long as techniques were the only catalog with a history; now that exercises
 * have one too, a default silently types an exercise revision as a technique
 * one and compiles for exactly as long as nobody reads a field the two do not
 * share. One explicit `Revision<Technique>` per call site is the cheaper half
 * of that trade.
 */
export type Revision<T> = {
  revision: number;
  actor: string;
  // "retire" and "reactivate" (F23/#523) only ever appear on a Technique
  // revision — the exercise catalog has no retire path.
  action: "create" | "update" | "publish" | "restore" | "retire" | "reactivate";
  payload: T;
  created_at: string;
};

/**
 * A technique's history, newest first.
 *
 * Empty is the NORMAL case, not an error: the 542 seeded techniques have no
 * history until someone edits one, so the screen has to render "nothing yet"
 * rather than treat it as a fault.
 */
export async function listRevisions(id: string): Promise<Revision<Technique>[]> {
  const data = await adminFetch<{ revisions: Revision<Technique>[] }>(
    `/admin/techniques/${encodeURIComponent(id)}/revisions`,
  );
  return data.revisions;
}

/**
 * Roll a technique back to an earlier revision. Appends rather than truncates,
 * so the state you rolled back from stays in the history and the rollback is
 * itself undoable. Content only — it never changes whether athletes can see it.
 */
export async function restoreRevision(id: string, revision: number): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>(
    `/admin/techniques/${encodeURIComponent(id)}/revisions/${revision}/restore`,
    { method: "POST", body: {} },
  );
  return data.technique;
}

/**
 * Publish a draft. One-way, and a separate call rather than a field on the
 * PATCH body — the backend refuses to make visibility something a partial
 * update can change by accident.
 *
 * A 404 here means "no draft with that id", which in practice means it was
 * already published and this page is stale.
 */
export async function publishTechnique(id: string): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>(
    `/admin/techniques/${encodeURIComponent(id)}/publish`,
    { method: "POST", body: {} },
  );
  return data.technique;
}

/**
 * Retire a live technique (F23/#523). Never a delete — the row survives with
 * every existing curriculum item and session tag still naming it; this only
 * removes it from `GET /techniques`, search and any tagging picker. Unlike
 * `publishTechnique`, this is reversible — see `reactivateTechnique`.
 *
 * A 404 means "no published technique with that id" — it may be a draft
 * (nothing to retire from) or already retired, and either way the caller is
 * working from a stale view.
 */
export async function retireTechnique(id: string): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>(
    `/admin/techniques/${encodeURIComponent(id)}/retire`,
    { method: "POST", body: {} },
  );
  return data.technique;
}

/**
 * Undo a retirement, back to `published`. The inverse of `retireTechnique`.
 *
 * A 404 means "no such id" or "not currently retired".
 */
export async function reactivateTechnique(id: string): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>(
    `/admin/techniques/${encodeURIComponent(id)}/reactivate`,
    { method: "POST", body: {} },
  );
  return data.technique;
}

/**
 * PATCH is a partial update on the wire, but this console always sends the
 * whole form.
 *
 * That is deliberate and it is the safe direction: the form is populated from
 * the stored row, so every field it sends is either unchanged or edited on
 * purpose. Sending only the dirty fields would be smaller and would reintroduce
 * the failure the backend's pointer-typed request exists to survive — a form
 * that omits `description` erasing the prose.
 */
export async function updateTechnique(
  id: string,
  body: TechniqueWrite,
): Promise<Technique> {
  const data = await adminFetch<{ technique: Technique }>(
    `/admin/techniques/${encodeURIComponent(id)}`,
    { method: "PATCH", body },
  );
  return data.technique;
}

/**
 * An exercise as the catalog stores it.
 *
 * `media` is present but not writable — it lives in its own table with no upload
 * path, so the console never sends it and an edit can never clear it. Shown
 * read-only so an operator can see an exercise has assets rather than wondering.
 */
export type Exercise = {
  id: string;
  name: string;
  sport: string;
  movement_pattern: string;
  movement_pattern_detail: string;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string[];
  load_type: string;
  /**
   * Which number the athlete types: `total`, or `per_side` for ONE implement
   * of a pair. A dumbbell exercise left at `total` reports half its real
   * tonnage — which is what every exercise authored in this console did before
   * the field was writable here.
   *
   * Not the same question as `is_unilateral`: 34 catalog rows are both, and
   * those are entered per hand while the load does NOT double.
   */
  load_mode: string;
  /**
   * How many implements of the logged weight move in one rep — the tonnage
   * factor. 1 for a barbell or a single dumbbell; 2 for a pair.
   *
   * NOT the same question as `is_unilateral` (how many limbs work). A dumbbell
   * walking lunge is two implements and one leg — the case the old derived
   * rule could not express, which is why the lunge family contradicted itself.
   */
  implements: number;
  is_unilateral: boolean;
  instructions: string;
  /**
   * The optional line explaining why this exercise's values are what they are.
   *
   * OPTIONAL because absent is the normal case — 5 of 762 seeded rows carry
   * one, and the API omits the key entirely when empty. Absent and empty mean
   * the same thing, so there is no third state; render nothing at all rather
   * than an empty section.
   *
   * Not `instructions`: that says how to PERFORM the movement, this says how it
   * is RECORDED and why. It exists because human rulings settled several
   * `implements` values the names could not, and an unexplained ruling reads as
   * a mistake to whoever finds it next.
   */
  note?: string;
  media?: { kind: string; url: string; is_default: boolean }[];
  /** "admin" for everything this console lists. Same caveat as Technique.source:
   *  populated only on /admin/*, so never derive ownership from it elsewhere. */
  source?: string;
  /**
   * "published" or "draft"; absent means published. Only present on `/admin/*`
   * responses — the public read does not select it, and a technique fetched the
   * public way is published by definition, because the API filters drafts out.
   */
  status?: string;
  created_at?: string;
  updated_at?: string;
};

/**
 * The exercises the console authored, or — with a query — any exercise at all.
 * Same split as the technique list, for the same reason.
 */
export async function listAuthoredExercises(query?: string): Promise<Exercise[]> {
  const q = query?.trim();
  const data = await adminFetch<{ exercises: Exercise[] }>(
    q ? `/admin/exercises?q=${encodeURIComponent(q)}` : "/admin/exercises",
  );
  return data.exercises;
}

/** Publish a draft exercise. One-way, and a separate call from the PATCH. */
export async function publishExercise(id: string): Promise<Exercise> {
  const data = await adminFetch<{ exercise: Exercise }>(
    `/admin/exercises/${encodeURIComponent(id)}/publish`,
    { method: "POST", body: {} },
  );
  return data.exercise;
}

/** An exercise's history, newest first. Empty is normal, not an error. */
export async function listExerciseRevisions(id: string): Promise<Revision<Exercise>[]> {
  const data = await adminFetch<{ revisions: Revision<Exercise>[] }>(
    `/admin/exercises/${encodeURIComponent(id)}/revisions`,
  );
  return data.revisions;
}

/** Roll an exercise back to an earlier revision. Appends; content only. */
export async function restoreExerciseRevision(id: string, revision: number): Promise<Exercise> {
  const data = await adminFetch<{ exercise: Exercise }>(
    `/admin/exercises/${encodeURIComponent(id)}/revisions/${revision}/restore`,
    { method: "POST", body: {} },
  );
  return data.exercise;
}

/**
 * The closed sets an exercise write must pick from.
 *
 * Served rather than hardcoded here so the dropdowns and the validator cannot
 * disagree. `movement_patterns` is the COARSE vocabulary the cross-sport rules
 * read — an exercise filed outside it renders perfectly and is silently
 * invisible to every rule, which is the one failure that looks like success.
 */
export type ExerciseVocabularies = {
  sports: string[];
  movement_patterns: string[];
  load_types: string[];
};

export async function listExerciseVocabularies(): Promise<ExerciseVocabularies> {
  return adminFetch<ExerciseVocabularies>("/admin/exercises/vocabularies");
}

/**
 * One exercise from the public read path.
 *
 * Returns the exercise at the TOP LEVEL, like the technique detail endpoint and
 * unlike the admin writes, which wrap theirs. Reading `.exercise` here yields
 * undefined rather than an error — that exact mistake made the technique edit
 * page 404 on an id that plainly exists.
 */
export async function getExercise(id: string): Promise<Exercise> {
  return adminFetch<Exercise>(`/exercises/${encodeURIComponent(id)}`);
}

export type ExerciseWrite = Omit<
  Exercise,
  "id" | "source" | "media" | "created_at" | "updated_at"
> & {
  // REQUIRED on the write side even though it is optional on the read side,
  // and the asymmetry is the point.
  //
  // `bodyFrom` documents its contract as "the whole form, every save", which is
  // what makes an emptied textarea CLEAR the note. Inherited as optional, that
  // contract is convention only: delete the `note:` line from `bodyFrom` and
  // this still typechecks, while the API — which reads an absent key as "leave
  // alone" — would silently make notes unclearable. `instructions` gets this
  // guarantee for free by being required on `Exercise`; `note` cannot, because
  // absent genuinely is the normal case on a read.
  note: string;
};

export async function createExercise(body: ExerciseWrite): Promise<Exercise> {
  const data = await adminFetch<{ exercise: Exercise }>("/admin/exercises", {
    method: "POST",
    body,
  });
  return data.exercise;
}

export async function updateExercise(id: string, body: ExerciseWrite): Promise<Exercise> {
  const data = await adminFetch<{ exercise: Exercise }>(
    `/admin/exercises/${encodeURIComponent(id)}`,
    { method: "PATCH", body },
  );
  return data.exercise;
}

export type RecapReleaseState = "off" | "scheduled" | "live";

/** Whether the year recap is open, and the year "live" would open early. */
export type RecapRelease = { state: RecapReleaseState; year: number };

export async function getRecapRelease(): Promise<RecapRelease> {
  return adminFetch<RecapRelease>("/admin/recap");
}

export async function setRecapRelease(release: RecapRelease): Promise<RecapRelease> {
  return adminFetch<RecapRelease>("/admin/recap", { method: "PUT", body: release });
}
