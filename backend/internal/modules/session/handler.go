package session

import (
	"github.com/dmytro-ch21/vola/backend/internal/platform/discipline"

	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
	"github.com/dmytro-ch21/vola/backend/internal/platform/httplog"
)

// newRecommendationEngineFlag gates ProgressV2 (progression_v2.go, N473/#812)
// — the flag itself is seeded disabled (featureflag/postgres_test.go pins
// that default), so a Handler built with a nil FlagSource, or one backed by
// an unseeded key, always takes the v1 Progress path. Note that v1 is no
// longer the UNFIXED path it was: N450 fixed the cross-weight recombination
// in Progress too, precisely because this flag has never been enabled. The
// flag still gates everything else v2 does.
const newRecommendationEngineFlag = "new_recommendation_engine"

// FlagSource is the one feature-flag operation this package needs — not
// featureflag.Repository's full List, which would make every test double
// here carry Postgres-shaped list semantics for a single yes/no question.
// featureflag.PostgresRepository satisfies this structurally (see its
// Enabled method) without importing that package here.
type FlagSource interface {
	Enabled(ctx context.Context, key string) (bool, error)
}

type Handler struct {
	repo     Repository
	flags    FlagSource
	workouts WorkoutProtocolSource
}

// NewHandler takes an optional FlagSource and an optional
// WorkoutProtocolSource. Nil is valid and deliberate for both: every
// existing caller that doesn't care about the new engine (main tests, a
// handler built only to exercise Create/ReplaceSets) keeps compiling and
// keeps taking the v1 path, which is exactly the "unaffected for anyone not
// on the flag" contract N473/#812 requires — and a nil workouts source
// (N494/#864) means Suggestions simply never has per-item configuration to
// consult, the same "abstain to legacy behaviour" ResolveProtocol's own doc
// comment describes for a nil Protocol.
func NewHandler(repo Repository, flags FlagSource, workouts WorkoutProtocolSource) *Handler {
	return &Handler{repo: repo, flags: flags, workouts: workouts}
}

// newEngineEnabled resolves the flag defensively: a nil FlagSource, or the
// flag lookup itself failing, both read as "stay on v1" rather than as a
// request error — a feature flag that can 500 the suggestions endpoint on a
// transient flags-table hiccup would be a worse failure mode than serving
// the (already shipped, already tolerated) old behaviour for one request.
func (h *Handler) newEngineEnabled(ctx context.Context) bool {
	if h.flags == nil {
		return false
	}
	enabled, err := h.flags.Enabled(ctx, newRecommendationEngineFlag)
	if err != nil {
		return false
	}
	return enabled
}

// maxSets bounds a single session. No real session comes close; anything
// larger is a mistake or an attempt to make the database work for nothing,
// and each set is a statement in a batch.
const maxSets = 500

// maxSessionBody bounds a Create/ReplaceSets request before it is buffered
// (N164/#541). Each Set (exercise_id, a handful of numeric fields, a couple
// of enum-ish strings) runs well under 300 bytes even fully populated with
// field names included, so maxSets sets is comfortably under 150 KiB; 256 KiB
// is generous headroom over that — the same figure bjj's PutDetail already
// uses for a similarly-shaped "many small rows" body — while still refusing
// an unbounded request.
const maxSessionBody = 256 << 10

// maxNameLen bounds a session name. Long enough for "Tuesday no-gi open mat
// with the comp team", short enough that the column is not an essay field.
const maxNameLen = 120

// distanceMDecodeMessage names N507/#884's exact trigger: `Set.DistanceM` is
// `*int` (matching `distance_m INTEGER` in
// backend/migrations/000010_create_sessions.up.sql), so a fractional
// distance — a haversine sum, a HealthKit `HKQuantity.doubleValue`, anything
// derived from a real GPS or watch measurement — fails to decode at all.
// `encoding/json` refuses the type mismatch (`UnmarshalTypeError`) before
// `validateSets` ever runs, and the decoder that catches it could only ever
// report ONE error for the whole body, so this never competes with a
// concurrent grip/RPE failure the way `validateSets`'s per-set messages do.
//
// Told apart from every other decode failure deliberately: the mobile app
// now rounds before it ever sends this (see `roundDistanceM` in
// `apps/mobile/lib/sessions.ts`), so reaching this case server-side means
// either an older build still in the field or a non-VOLA client — either
// way, "invalid JSON body" gives them nothing to act on, and this does.
// Chosen over silently rounding server-side: `distance_m` is documented as a
// whole number of metres on the wire (`contracts/public.openapi.yaml`), and
// a server that quietly accepts and rounds a fraction would hide a client
// bug instead of surfacing one — the same reasoning `validateSets` already
// applies to a zero weight/RPE-out-of-range rather than silently clamping
// it.
//
// `Field` is the full dotted path `encoding/json` reports for the offending
// value inside a slice of structs — "sets.distance_m" here, for a set at any
// position — never "sets[2].distance_m", so a suffix match is both correct
// and stable across which set in the body triggered it.
func distanceMDecodeMessage(err error) (string, bool) {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) && strings.HasSuffix(typeErr.Field, "distance_m") {
		return "sets[].distance_m must be a whole number of metres, not a fraction", true
	}
	return "", false
}

func writeErr(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "session not found")
	case errors.Is(err, ErrAlreadyExists):
		apihttp.WriteError(w, http.StatusConflict, apihttp.CodeAlreadyExists, "session id already in use")
	case errors.Is(err, ErrInvalidGrip):
		// BEFORE the ErrInvalidInput case below, which it also satisfies —
		// order is what keeps this code reachable at all.
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidGrip, err.Error())
	case errors.Is(err, ErrSportMismatch), errors.Is(err, ErrInvalidInput):
		// Safe to surface: these name an exercise or a value the caller sent,
		// never anything internal.
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, err.Error())
	default:
		apihttp.WriteInternal(w, r, "session", err)
	}
}

// gripError is the one validateSets failure carrying its own wire code, so it
// needs both the sentinel chain and a message shaped like its siblings.
//
// A `%w` of ErrInvalidGrip cannot give both: wrapping necessarily concatenates
// that sentinel's own text, so the repair screen showed an athlete
// "session: invalid input: unknown grip (set 2)" on a list where every other
// line reads "set 2: RPE must be between 1 and 10". `Unwrap` keeps
// `errors.Is(err, ErrInvalidGrip)` — and through it `ErrInvalidInput` — working
// exactly as the wrapped form did, so `writeErr`'s ordering still decides the
// code; only the sentence changes.
type gripError struct{ set int }

func (e gripError) Error() string { return "set " + strconv.Itoa(e.set) + ": unknown grip" }
func (e gripError) Unwrap() error { return ErrInvalidGrip }

// validateSets checks what the database's CHECK constraints would catch
// anyway, but with a message naming the offending set — a 400 saying "set 3:
// RPE must be 1-10" is actionable in a way "a value is out of range" isn't.
func validateSets(sets []Set) error {
	for i, s := range sets {
		at := "set " + strconv.Itoa(i+1) + ": "
		if s.ExerciseID == "" {
			return errors.New(at + "every set needs an exercise_id")
		}
		if s.SetType != "" && !ValidSetType(s.SetType) {
			return errors.New(at + "unknown set type")
		}
		// nil is legal and means unrecorded; a PRESENT value has to be one of
		// the four. An empty string is rejected rather than read as "clear it",
		// because the client that wants no grip omits the field or sends null.
		//
		// Reaching the CHECK instead would still be a 400 — `translatePgError`
		// maps 23514 to ErrInvalidInput — but a vague one, with no set number
		// and no mention of grip. What this buys is the message, not the status.
		if s.Grip != nil && !ValidGrip(*s.Grip) {
			return gripError{set: i + 1}
		}
		if s.RPE != nil && (*s.RPE < 1 || *s.RPE > 10) {
			return errors.New(at + "RPE must be between 1 and 10")
		}
		if s.RIR != nil && (*s.RIR < 0 || *s.RIR > 20) {
			return errors.New(at + "RIR must be between 0 and 20")
		}
		// The measures the migration's CHECK enforces. Without these the
		// database answers "a value is out of range" with no set number,
		// which is exactly what this function exists to avoid.
		if s.Reps != nil && *s.Reps <= 0 {
			return errors.New(at + "reps must be greater than 0")
		}
		if s.WeightKg != nil && *s.WeightKg <= 0 {
			return errors.New(at + "weight must be greater than 0")
		}
		if s.Seconds != nil && *s.Seconds <= 0 {
			return errors.New(at + "seconds must be greater than 0")
		}
		if s.DistanceM != nil && *s.DistanceM <= 0 {
			return errors.New(at + "distance must be greater than 0")
		}
		// Checked here as well as by the CHECK, for the reason stated above:
		// the database's message names no set. Zero is legal — "none of them
		// were assisted" is a real answer, distinct from not recording it.
		if s.AssistedReps != nil {
			if *s.AssistedReps < 0 {
				return errors.New(at + "assisted reps cannot be negative")
			}
			if s.Reps == nil {
				return errors.New(at + "assisted reps need a rep count to be part of")
			}
			if *s.AssistedReps > *s.Reps {
				return errors.New(at + "assisted reps cannot exceed the reps performed")
			}
		}
	}
	return nil
}

// List returns the caller's sessions, newest first.
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	q := r.URL.Query()

	if s := q.Get("sport"); s != "" && !discipline.ValidSport(s) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"sport must be one of: "+discipline.SportList())
		return
	}
	limit := 0
	if l := q.Get("limit"); l != "" {
		n, err := strconv.Atoi(l)
		if err != nil || n < 1 {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"limit must be a positive integer")
			return
		}
		limit = n
	}
	offset := 0
	if o := q.Get("offset"); o != "" {
		n, err := strconv.Atoi(o)
		if err != nil || n < 0 {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"offset must be zero or a positive integer")
			return
		}
		offset = n
	}
	// Bounded like every other free-text input here. A search box is the
	// easiest place to hand the database a megabyte.
	query := strings.TrimSpace(q.Get("q"))
	if len(query) > 100 {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"q must be 100 characters or fewer")
		return
	}

	// Optional date bounds, so the history page can list exactly the period
	// its calendar and totals describe. Resolved in the caller's zone for the
	// same reason History's are.
	loc := time.UTC
	if tz := q.Get("tz"); tz != "" {
		l, ok := parseZone(tz)
		if !ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"tz must be an IANA timezone name, e.g. Europe/Berlin")
			return
		}
		loc = l
	}
	var from, to time.Time
	if v := q.Get("from"); v != "" {
		t, ok := parseDay(v, loc)
		if !ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"from must be a date in YYYY-MM-DD form")
			return
		}
		from = t
	}
	if v := q.Get("to"); v != "" {
		t, ok := parseDay(v, loc)
		if !ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"to must be a date in YYYY-MM-DD form")
			return
		}
		to = t.AddDate(0, 0, 1) // inclusive of the named day
	}
	// History rejects this; so should the listing the same page calls
	// alongside it, rather than silently returning nothing.
	if !from.IsZero() && !to.IsZero() && to.Before(from) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"to must not be before from")
		return
	}

	page, err := h.repo.List(r.Context(), claims.UserID, Filter{
		Sport:      q.Get("sport"),
		ExerciseID: q.Get("exercise_id"),
		From:       from,
		To:         to,
		Query:      query,
		Limit:      limit,
		Offset:     offset,
	})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	// `sessions` stays the top-level key it has always been, so existing
	// callers that ignore the paging fields keep working unchanged.
	apihttp.WriteJSON(w, http.StatusOK, page)
}

// maxHistoryDays bounds a history range. Five years is longer than anyone has
// been using this app and keeps a single request from scanning a career.
const maxHistoryDays = 366 * 5

// History answers "what has my training looked like" over a date range:
// per-day totals for the calendar, period totals, and the same totals for the
// preceding window so the numbers can be read as a direction rather than a
// quantity.
func (h *Handler) History(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	q := r.URL.Query()

	if s := q.Get("sport"); s != "" && !discipline.ValidSport(s) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"sport must be one of: "+discipline.SportList())
		return
	}

	// The caller's timezone decides which calendar day a session falls on.
	// Defaulting to UTC rather than guessing keeps the failure mode boring:
	// a client that doesn't send one gets consistent days, just not local ones.
	tz := q.Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	loc, ok := parseZone(tz)
	if !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"tz must be an IANA timezone name, e.g. Europe/Berlin")
		return
	}

	// Dates, not timestamps: the caller is asking about calendar days, and
	// midnight is resolved in their zone rather than the server's.
	from, ok := parseDay(q.Get("from"), loc)
	if !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"from must be a date in YYYY-MM-DD form")
		return
	}
	to, ok := parseDay(q.Get("to"), loc)
	if !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"to must be a date in YYYY-MM-DD form")
		return
	}
	if to.Before(from) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"to must not be before from")
		return
	}
	// `to` names a day the caller wants included, so the range runs to the
	// end of it. An off-by-one here silently drops today's session — the one
	// most likely to be looked for.
	to = to.AddDate(0, 0, 1)
	if to.Sub(from) > maxHistoryDays*24*time.Hour {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"range must be five years or less")
		return
	}

	history, err := h.repo.History(r.Context(), claims.UserID, HistoryFilter{
		Sport: q.Get("sport"),
		From:  from,
		To:    to,
		TZ:    tz,
	})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, history)
}

// parseZone resolves an IANA name that *both* Go and Postgres will accept.
//
// The two disagree on exactly one name that matters: Go resolves "Local" to
// the server's own zone, Postgres rejects it outright. Letting it through
// meant the handler validated it happily and `AT TIME ZONE` then failed
// downstream, turning a bad parameter into a 500 — and the contract promises
// a 400. Every other divergence I could find (Zulu, EST5EDT, US/Pacific,
// Etc/GMT+5) is accepted by both.
//
// "Local" is also meaningless over HTTP: whose local? The caller's zone is
// the one thing the server can't infer, which is why `tz` exists at all.
func parseZone(tz string) (*time.Location, bool) {
	if tz == "" || strings.EqualFold(tz, "Local") {
		return nil, false
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return nil, false
	}
	return loc, true
}

// parseDay reads YYYY-MM-DD as midnight in loc. An empty string is rejected:
// the range is required, and defaulting it would make "no dates" mean
// something different from what any caller intended.
func parseDay(s string, loc *time.Location) (time.Time, bool) {
	if s == "" {
		return time.Time{}, false
	}
	t, err := time.ParseInLocation("2006-01-02", s, loc)
	if err != nil {
		return time.Time{}, false
	}
	return t, true
}

// maxSuggestionIDs bounds a suggestions request. A workout is a handful of
// movements; anything larger is a scrape of the catalog.
const maxSuggestionIDs = 100

// maxInSessionSetEntries bounds `today_sets` (below). A real session logs a
// few dozen sets at most across every exercise in it; anything past this is
// either a client bug or an attempt to make this endpoint do more work than
// "what should I load today" ever needs to.
const maxInSessionSetEntries = 500

// maxInSessionWeightKg is a sanity ceiling on one `today_sets` entry, not a
// real-world claim about the heaviest lift ever performed. The heaviest
// competition deadlift on record is under 500kg; 2000kg leaves an enormous
// margin while still ruling out the entries that matter here — a value near
// math.MaxFloat64 that parses as an ordinary finite float but overflows to
// +Inf the moment several of them are summed for the average.
const maxInSessionWeightKg = 2000.0

// parseInSessionWeights reads `today_sets`: a comma-separated list of
// `<exercise_id>:<weight_kg>` pairs, one per already-logged WORKING set for
// that exercise so far in the session making this request. See the N191 note
// on Progress (progression.go) for why this travels in the request rather
// than being looked up server-side from a session id.
//
// A malformed entry is dropped rather than failing the whole request: this
// is advisory data (see Plan.InSessionSignal), and refusing a legitimate
// suggestion because one entry didn't parse would be a worse outcome than
// quietly reasoning from the entries that did. The one thing this refuses
// outright is too MANY entries — a bound, not a validation.
func parseInSessionWeights(raw string) (map[string][]float64, error) {
	out := map[string][]float64{}
	if raw == "" {
		return out, nil
	}
	items := strings.Split(raw, ",")
	if len(items) > maxInSessionSetEntries {
		return nil, errors.New("too many today_sets entries")
	}
	for _, item := range items {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		exID, wStr, ok := strings.Cut(item, ":")
		if !ok {
			continue
		}
		exID = strings.TrimSpace(exID)
		w, err := strconv.ParseFloat(strings.TrimSpace(wStr), 64)
		// NOT just `w <= 0`: that alone lets NaN and +Inf through, because
		// both comparisons are false for them (`NaN <= 0` is false by IEEE
		// 754, `+Inf <= 0` is false because +Inf is positive). ParseFloat
		// happily parses "NaN"/"Inf"/"Infinity" — found by backend-reviewer
		// on N191, and confirmed: `today_sets=squat:NaN` reached
		// applyInSessionSignal, produced an AverageWeightKg of NaN, and
		// WriteJSON's json.Encode failed AFTER WriteHeader(200) had already
		// gone out — an unrecoverable 200 with an empty body for every
		// exercise in the request, not just the poisoned one. maxInSessionWeightKg
		// also closes the finite-but-enormous case: 500 entries near
		// math.MaxFloat64 sum to +Inf even though every individual value
		// parses as ordinary and finite.
		if err != nil || w <= 0 || w > maxInSessionWeightKg ||
			math.IsNaN(w) || math.IsInf(w, 0) || exID == "" {
			continue
		}
		out[exID] = append(out[exID], w)
	}
	return out, nil
}

// decisionRecordWriteTimeout bounds recordAfterResponse's detached write —
// this table's own budget, not the request's, so one stuck Postgres call
// can never accumulate goroutines across a busy session.
const decisionRecordWriteTimeout = 10 * time.Second

// recordAfterResponse runs fn on a goroutine, DETACHED from the request's
// own lifecycle — found in backend review, N513/#901.
//
// Every one of this file's three decision-record writes was written with a
// comment claiming it runs "after the response" so it can never cost
// logging-path latency. That claim was FALSE as originally written: calling
// fn synchronously, in the same goroutine, before the handler returns, does
// not achieve it — `apihttp.Compress`/`apihttp.ConditionalGet`
// (internal/platform/apihttp) both BUFFER THE ENTIRE RESPONSE BODY and do
// not flush a byte to the actual client until `next.ServeHTTP` returns, so
// a synchronous call here sits IN the response path, not beside it. This
// was invisible to `handler_test.go`'s own tests because they call the
// handler directly against an `httptest.ResponseRecorder`, bypassing
// `apihttp.Assemble`'s middleware stack entirely — exactly the "verify that
// a check can fail" gap CLAUDE.md warns about landing on this file's own
// central non-functional claim.
//
// `context.WithoutCancel(ctx)` keeps every value already on the request's
// context (httplog.FromContext reads context VALUES, which WithoutCancel
// preserves) while dropping the Done channel net/http closes the instant
// `ServeHTTP` returns — without it, the goroutine below would race its own
// cancellation on every single call. `decisionRecordWriteTimeout` is this
// table's own independent bound on top of that.
func recordAfterResponse(ctx context.Context, logMsg string, fn func(context.Context) error) {
	detached, cancel := context.WithTimeout(context.WithoutCancel(ctx), decisionRecordWriteTimeout)
	go func() {
		defer cancel()
		if err := fn(detached); err != nil {
			httplog.FromContext(detached).Warn(logMsg, "err", err)
		}
	}()
}

// Suggestions answers "what should I load today" for a list of exercises.
// The prescription itself (Code/Reason/TargetWeightKg/TargetReps) is still
// purely what the caller did LAST TIME — see the N191 note on Progress in
// progression.go for why. `today_sets` layers an ADDITIONAL, separately
// labelled signal on top, when the caller has already logged working sets
// for the same exercise earlier in the session making this request.
func (h *Handler) Suggestions(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	raw := r.URL.Query().Get("exercise_ids")
	ids := []string{}
	for _, id := range strings.Split(raw, ",") {
		if id = strings.TrimSpace(id); id != "" {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"exercise_ids is required")
		return
	}
	if len(ids) > maxSuggestionIDs {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"too many exercise_ids")
		return
	}

	// The rep range is a property of the session's goal, not the exercise —
	// the same squat is a 3-rep lift in a strength block and a 10-rep lift in
	// a hypertrophy one. The client knows which workout it's starting, so it
	// passes the goal rather than the server re-deriving it. Unknown or absent
	// values fall through to the general range, which is why this isn't
	// validated: a goal the server doesn't recognise is not a bad request, it
	// just doesn't narrow anything.
	goal := strings.TrimSpace(r.URL.Query().Get("goal"))

	// Same pattern as goal above, for ProgressV2's rounding (item 8, see
	// progression_v2.go's doc comment on roundToPlateV2) — the client already
	// knows the athlete's own unit preference and passes it along rather
	// than this handler reaching into the profile module for it. Not
	// validated for the same reason goal isn't: anything other than exactly
	// "imperial" reads as metric, which is the rounding this endpoint has
	// always done, so an old client that never sends this is unaffected.
	unitSystem := strings.TrimSpace(r.URL.Query().Get("unit_system"))

	todaySets, err := parseInSessionWeights(r.URL.Query().Get("today_sets"))
	if err != nil {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"too many today_sets entries")
		return
	}

	// N494/#864 (phase 2 of #753): which workout the caller is asking about,
	// so ProgressV2 can consult that item's own configured protocol instead
	// of only the workout-wide goal-based range. Optional and unvalidated,
	// same reasoning as goal/unit_system above — a caller not yet updated to
	// send this (or asking outside any workout context, e.g. the exercise
	// detail screen) simply gets no per-item configuration, which reads as
	// ProtocolSourceAbstain and falls back to exactly today's behaviour.
	workoutID := strings.TrimSpace(r.URL.Query().Get("workout_id"))
	var protocols map[string]workout.ItemProtocol
	var isProgram bool
	if workoutID != "" && h.workouts != nil {
		// A lookup failure (a deleted workout, a transient error) must not
		// fail the whole suggestions request — the workout_id is enrichment,
		// not the thing being asked for. Failing open here means "no
		// configuration found", the same safe reading newEngineEnabled
		// already gives a flag-read failure above.
		if p, prog, err := h.workouts.ItemProtocols(r.Context(), claims.UserID, workoutID); err == nil {
			protocols, isProgram = p, prog
		}
	}

	// Resolved BEFORE the history read, not after: which repository method
	// runs is part of what the flag decides, not just which pure function
	// gets called afterward. See RecentEffortsV2's doc comment (postgres.go)
	// for why a Go-side filter over RecentEfforts' own results is not
	// equivalent to ranking finished-only in the first place — found in
	// backend review, N473/#812. Resolved once per request, not once per
	// exercise: it's one global flag (see FlagSource/newEngineEnabled's doc
	// comments), not a per-exercise decision. Disabled — including a nil
	// h.flags — means every exercise in this response takes the v1 path,
	// reading from the v1 query. ("Unchanged" until N450, which fixed v1's
	// cross-weight recombination because this flag has never been enabled;
	// the query is untouched.)
	v2 := h.newEngineEnabled(r.Context())

	var efforts map[string]ProgressionInput
	if v2 {
		efforts, err = h.repo.RecentEffortsV2(r.Context(), claims.UserID, ids)
	} else {
		efforts, err = h.repo.RecentEfforts(r.Context(), claims.UserID, ids)
	}
	if err != nil {
		writeErr(w, r, err)
		return
	}

	best, err := h.repo.BestOneRMs(r.Context(), claims.UserID, ids)
	if err != nil {
		writeErr(w, r, err)
		return
	}

	// N513/#901: the workout_id a decision record is scoped to, mirrored
	// from the same trimmed query param already parsed above — nil rather
	// than "" so it round-trips through the nullable `workout_id` column
	// exactly like Session.WorkoutID does everywhere else in this package.
	var decisionWorkoutID *string
	if workoutID != "" {
		decisionWorkoutID = &workoutID
	}

	now := time.Now().UTC()
	suggestions := make([]Suggestion, 0, len(ids))
	decisions := make([]NewDecisionRecord, 0, len(ids))
	for _, id := range ids {
		// Zero value is the "never logged" case, and Progress reads it as
		// such — no history, so no claim.
		in := efforts[id]
		in.ExerciseID, in.Goal, in.UnitSystem = id, goal, unitSystem
		in.InSessionWorkingWeightsKg = todaySets[id]

		// N494/#864: resolved ONLY for v2 — v1's Progress never reads
		// ProgressionInput.Protocol and must not start, per progression.go's
		// own doc comment on that field. `program`/`athleteCfg` are sorted
		// into the right priority slot by workout ownership (isProgram),
		// resolved once per request above, not per exercise.
		//
		// `profile` is hoisted out of the `if v2` block below (N495/#865)
		// because GenerateWarmupRamp, further down, needs the SAME classified
		// profile ResolveProtocol already used — recomputing it a second time
		// would risk the two silently drifting apart. Its zero value ("") is
		// never ProfilePrimaryCompound, so under v1 (where it's never
		// assigned) the warm-up engine's heavy-compound rung simply never
		// applies, which matches v1 never generating a ramp at all.
		var profile workout.ExerciseProfile
		if v2 {
			var program, athleteCfg *workout.ItemProtocol
			if proto, ok := protocols[id]; ok {
				p := proto
				if isProgram {
					program = &p
				} else {
					athleteCfg = &p
				}
			}
			profile = ClassifyExerciseProfile(in.MovementPattern, in.MovementPatternDetail, in.LoadType)
			resolved := ResolveProtocol(program, athleteCfg, profile)
			in.Protocol = &resolved
		}

		var plan Plan
		if v2 {
			plan = ProgressV2(in, now)
		} else {
			plan = Progress(in, now)
		}

		// N495/#865 (phase 3 of #753): a warm-up ramp is generated ONLY once
		// a working-set prescription is actually known — plan.TargetWeightKg
		// nil covers every v2 code that carries no numeric target
		// (abstain/effort_conflict/no_history/not_applicable alike) plus the
		// whole of v1, which must see no warm-up field at all, matching every
		// OTHER v2-only addition in this file. See warmup.go for the engine
		// itself — deliberately a separate code path from ProgressV2, called
		// only from here, never from inside it.
		if v2 && plan.TargetWeightKg != nil {
			plan.Warmup, _ = GenerateWarmupRamp(*plan.TargetWeightKg, profile, DefaultWarmupPolicy,
				func(kg float64) float64 { return roundForProtocolV2(in, kg) })
		}
		s := Suggestion{ExerciseID: id, Plan: plan}

		// Estimated off the same top set the plan reasons from, so the two
		// always agree about which set they're describing.
		if s.LastWeightKg != nil && s.LastReps != nil {
			// Through the set-aware estimator, so a spotted top set is measured
			// by what it demonstrated unaided. Estimating off the full count
			// overstates by roughly 10% on a set where a spotter took three,
			// and this figure is shown next to a record.
			if est, ok := EstimateSetOneRM(Set{
				Reps: s.LastReps, WeightKg: s.LastWeightKg,
				RIR: s.LastRIR, RPE: s.LastRPE, AssistedReps: s.LastAssistedReps,
			}); ok {
				s.EstimatedOneRMKg = &est
			}
		}
		if b, ok := best[id]; ok {
			v := b
			s.BestOneRMKg = &v
		}
		suggestions = append(suggestions, s)

		// N513/#901: recorded for EVERY exercise, regardless of Code —
		// including abstain/effort_conflict/no_history. See
		// decisionrecord.go's own doc comment for why a no-op result is
		// itself a decision worth recording.
		decisions = append(decisions, BuildDecisionRecord(claims.UserID, id, decisionWorkoutID, v2, in, plan))
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"suggestions": suggestions})

	// Detached — see recordAfterResponse's own doc comment for why a
	// synchronous call here would sit IN the response path, not beside it.
	// Secondary bookkeeping on a path mobile calls after every completed set
	// (see docs/decisions/history.md's N513 entry for the measured call
	// frequency); failure is logged, never surfaced. One batched call for
	// the whole request, not one per exercise.
	recordAfterResponse(r.Context(), "session: could not record progression decisions",
		func(ctx context.Context) error { return h.repo.RecordDecisions(ctx, decisions) })
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	// `tz` decides which calendar day the session started on, and so which
	// check-in counts as "on or before" it (N453). The contract is History's:
	// an IANA name, UTC when absent, 400 when unusable.
	tz := r.URL.Query().Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	if _, ok := parseZone(tz); !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"tz must be an IANA timezone name, e.g. Europe/Berlin")
		return
	}

	s, bw, err := h.repo.GetDetail(r.Context(), claims.UserID, r.PathValue("sessionID"), tz)
	if err != nil {
		writeErr(w, r, err)
		return
	}

	// The bodyweight sits BESIDE the session, as `volume` does, and is never
	// written into a set.
	//
	// Beside rather than inside, because every write endpoint also returns a
	// `session` and none of them derives this. A `bodyweight_kg: null` on those
	// responses would claim "no check-in" about a session nobody looked up.
	// Never folded into `weight_kg`, because `Summarise` below reads that for
	// tonnage: bodyweight is DISPLAY ONLY until the open decision on tonnage,
	// 1RM and records is taken.
	//
	// Both keys are always present. Null is "no weigh-in on or before that
	// day", and a client must be able to tell that from an older server that
	// never sent the field.
	resp := map[string]any{
		// The volume summary travels with the session so both clients report
		// identical numbers rather than each rolling their own arithmetic.
		"session":                s,
		"volume":                 Summarise(s.Sets),
		"bodyweight_kg":          nil,
		"bodyweight_measured_on": nil,
	}
	if bw != nil {
		resp["bodyweight_kg"] = bw.WeightKg
		resp["bodyweight_measured_on"] = bw.MeasuredOn
	}
	apihttp.WriteJSON(w, http.StatusOK, resp)
}

type createRequest struct {
	ID        string  `json:"id"`
	WorkoutID *string `json:"workout_id"`
	Sport     string  `json:"sport"`
	Name      string  `json:"name"`
	// Intent: empty/absent means IntentNormal — see NewSession's own doc
	// comment. Omitting it is the common case and must keep meaning exactly
	// what it always did.
	Intent    SessionIntent `json:"intent"`
	StartedAt *time.Time    `json:"started_at"`
	EndedAt   *time.Time    `json:"ended_at"`
	Notes     string        `json:"notes"`
	Sets      []Set         `json:"sets"`
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req createRequest
	if err := apihttp.DecodeJSONError(w, r, maxSessionBody, &req); err != nil {
		if msg, ok := distanceMDecodeMessage(err); ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, msg)
			return
		}
		apihttp.WriteDecodeError(w, err)
		return
	}
	if req.ID == "" {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "id is required")
		return
	}
	if !discipline.ValidSport(req.Sport) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"sport must be one of: "+discipline.SportList())
		return
	}
	if len(req.Sets) > maxSets {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "too many sets")
		return
	}
	if err := validateSets(req.Sets); err != nil {
		// A grip rejection routes through writeErr so it keeps its own code;
		// everything else keeps the message it already had, unwrapped.
		if errors.Is(err, ErrInvalidGrip) {
			writeErr(w, r, err)
			return
		}
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, err.Error())
		return
	}
	if req.StartedAt == nil {
		// Client-supplied normally — the whole point is that logging can
		// happen after the fact — but defaulting to now keeps the simple
		// "start a session" call from needing a timestamp.
		now := time.Now().UTC()
		req.StartedAt = &now
	}

	s, err := h.repo.Create(r.Context(), NewSession{
		ID:        req.ID,
		UserID:    claims.UserID, // never from the body
		WorkoutID: req.WorkoutID,
		Sport:     req.Sport,
		Name:      req.Name,
		Intent:    req.Intent,
		StartedAt: *req.StartedAt,
		EndedAt:   req.EndedAt,
		Notes:     req.Notes,
		Sets:      req.Sets,
	})
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})
}

type replaceSetsRequest struct {
	Sets []Set `json:"sets"`
}

// ReplaceSets swaps a session's whole ordered set list — the natural shape
// for "log another set" and "fix a typo in set 2" alike.
func (h *Handler) ReplaceSets(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req replaceSetsRequest
	if err := apihttp.DecodeJSONError(w, r, maxSessionBody, &req); err != nil {
		if msg, ok := distanceMDecodeMessage(err); ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, msg)
			return
		}
		apihttp.WriteDecodeError(w, err)
		return
	}
	if len(req.Sets) > maxSets {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "too many sets")
		return
	}
	if err := validateSets(req.Sets); err != nil {
		// A grip rejection routes through writeErr so it keeps its own code;
		// everything else keeps the message it already had, unwrapped.
		if errors.Is(err, ErrInvalidGrip) {
			writeErr(w, r, err)
			return
		}
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, err.Error())
		return
	}

	s, err := h.repo.ReplaceSets(r.Context(), claims.UserID, r.PathValue("sessionID"), req.Sets)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})

	// N513/#901: correlates this save back to whatever decision record(s) it
	// answers — see decisionrecord.go and ResolveDecisionOutcomes' own doc
	// comment for why this is scoped to s.WorkoutID and is a no-op when nil.
	// Detached — see recordAfterResponse's own doc comment: a set the
	// athlete just logged must never fail to save, or arrive late, because
	// this audit correlation couldn't complete.
	recordAfterResponse(r.Context(), "session: could not resolve progression decision outcomes",
		func(ctx context.Context) error {
			return h.repo.ResolveDecisionOutcomes(ctx, claims.UserID, s.WorkoutID, s.ID, s.Sets)
		})
}

type finishRequest struct {
	EndedAt *time.Time `json:"ended_at"`
}

func (h *Handler) Finish(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req finishRequest
	// An empty body is fine — "finish now" is the common case. Any decode
	// failure is deliberately ignored here too, same as before N164/#541 —
	// only the size bound is new.
	_ = apihttp.DecodeJSONError(w, r, 8<<10, &req)
	end := time.Now().UTC()
	if req.EndedAt != nil {
		end = *req.EndedAt
	}

	s, err := h.repo.Finish(r.Context(), claims.UserID, r.PathValue("sessionID"), end)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})

	// N513/#901: closes out any decision record for this workout run that
	// ResolveDecisionOutcomes never resolved — the suggestion was seen and
	// never acted on. See DismissPendingDecisions' own doc comment for why
	// this is scoped to s.WorkoutID and a no-op when nil. Detached — see
	// recordAfterResponse's own doc comment.
	recordAfterResponse(r.Context(), "session: could not dismiss pending progression decisions",
		func(ctx context.Context) error {
			return h.repo.DismissPendingDecisions(ctx, claims.UserID, s.WorkoutID, s.ID)
		})
}

type renameRequest struct {
	Name string `json:"name"`
}

// Rename is PATCH rather than PUT: it changes one field and leaves the rest,
// which is exactly what PATCH means. A PUT would imply the body is the whole
// session and that omitting `sets` should empty them.
func (h *Handler) Rename(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req renameRequest
	if err := apihttp.DecodeJSON(w, r, 8<<10, &req); err != nil {
		return
	}
	name := strings.TrimSpace(req.Name)
	// Refused rather than stored: a blank name renders as a gap in the history
	// list with nothing to identify or tap.
	if name == "" {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "Name is required.")
		return
	}
	// Runes, not bytes. `len()` on a Go string counts bytes, which would cap a
	// Japanese or Portuguese name at 40-60 characters against a limit the
	// contract publishes as 120 — in a product whose domain vocabulary is
	// exactly those languages ("kesa gatame", "raspagem").
	if utf8.RuneCountInString(name) > maxNameLen {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "Name is too long.")
		return
	}

	s, err := h.repo.Rename(r.Context(), claims.UserID, r.PathValue("sessionID"), name)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})
}

type setIntentRequest struct {
	Intent SessionIntent `json:"intent"`
}

// SetIntent is PATCH, same reasoning as Rename (N474): the body carries the
// one field being corrected, and editing intent must not require resending
// every set.
//
// Reachable both before a session starts (the "Normal · Light · Deload"
// picker at session start is just this call made early) and afterward — an
// athlete who only realises partway through, or scrolling history days
// later, that a session wasn't a normal one gets the same correction path
// Rename already gives a mistyped name.
func (h *Handler) SetIntent(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req setIntentRequest
	if err := apihttp.DecodeJSON(w, r, 8<<10, &req); err != nil {
		return
	}
	if !req.Intent.Valid() {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"intent must be one of: normal, light, deload")
		return
	}

	s, err := h.repo.SetIntent(r.Context(), claims.UserID, r.PathValue("sessionID"), req.Intent)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})
}

type rescheduleRequest struct {
	StartedAt *time.Time `json:"started_at"`
}

// Reschedule is PATCH, same reasoning as Rename: the body carries the one
// field being corrected, not the whole session.
//
// N436: an athlete logging a BJJ class that evening has no way to say "that
// was actually yesterday" once it's saved, and by the time it's noticed the
// wizard's other fields (techniques, rounds, notes) are already freely
// editable — this was the one exception. No past/future check: see
// PostgresRepository.Reschedule for why the server does not police it.
func (h *Handler) Reschedule(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req rescheduleRequest
	if err := apihttp.DecodeJSON(w, r, 8<<10, &req); err != nil {
		return
	}
	if req.StartedAt == nil {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "started_at is required.")
		return
	}

	s, err := h.repo.Reschedule(r.Context(), claims.UserID, r.PathValue("sessionID"), *req.StartedAt)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"session": s, "volume": Summarise(s.Sets)})
}

func (h *Handler) Delete(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	if err := h.repo.Delete(r.Context(), claims.UserID, r.PathValue("sessionID")); err != nil {
		writeErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// splitIDs parses a comma-separated exercise_ids parameter, matching how
// Suggestions reads the same shape.
func splitIDs(raw string) []string {
	out := []string{}
	for _, id := range strings.Split(raw, ",") {
		if id = strings.TrimSpace(id); id != "" {
			out = append(out, id)
		}
	}
	return out
}

// defaultRecordExercises is how many "most trained" stand in for an unset
// shortlist — enough to look considered, few enough to scan on a phone.
const defaultRecordExercises = 5

// maxRecordExercises bounds `scope=all`. The wide screen is where you go
// through everything you've trained rather than a shortlist, and 200 distinct
// exercises is far more than anyone accumulates in practice — but it still
// wants a ceiling rather than a promise to return a career.
const maxRecordExercises = 200

// Records returns the caller's personal records.
//
// With no `exercise_ids`, it answers for their pinned shortlist, falling back
// to what they train most. That fallback is the point: a records screen that
// opens empty and asks to be configured is one nobody configures.
// LoadHistory serves one exercise's arc for the signed-in athlete.
//
// Lives under `/v1/records/*` rather than `/v1/exercises/*` on purpose. Every
// route under `/v1/records` is this athlete's own training data, scoped by the
// token; `/v1/exercises` is the shared catalog, the same for everybody. Hanging
// per-user data off a catalog path is how a caller starts believing the path
// parameter identifies the subject — which is the cross-user enumeration bug
// review has already caught twice in this codebase. The user is the claims, and
// only the claims.
func (h *Handler) LoadHistory(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	exerciseID := strings.TrimSpace(r.PathValue("exerciseID"))
	if exerciseID == "" {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"exercise id is required")
		return
	}

	q := r.URL.Query()
	// Same timezone contract as History: a caller asking about calendar days
	// gets midnight resolved in their zone, and a caller that sends none gets
	// consistent days rather than a guess.
	tz := q.Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	loc, ok := parseZone(tz)
	if !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"tz must be an IANA timezone name, e.g. Europe/Berlin")
		return
	}

	var f LoadHistoryFilter
	if raw := q.Get("from"); raw != "" {
		from, ok := parseDay(raw, loc)
		if !ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"from must be a date in YYYY-MM-DD form")
			return
		}
		f.From = &from
	}
	if raw := q.Get("to"); raw != "" {
		to, ok := parseDay(raw, loc)
		if !ok {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"to must be a date in YYYY-MM-DD form")
			return
		}
		// `to` is inclusive to the caller and exclusive in the query, so a
		// same-day from/to returns that day rather than nothing.
		end := to.AddDate(0, 0, 1)
		f.To = &end
	}
	if f.From != nil && f.To != nil && !f.To.After(*f.From) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"to must not be before from")
		return
	}

	hist, err := h.repo.LoadHistory(r.Context(), claims.UserID, exerciseID, f)
	if errors.Is(err, ErrNotFound) {
		// Mapped here rather than through `writeErr`, whose shared message says
		// "session not found" — true for every other caller and wrong for this
		// one, where the missing thing is a catalog entry.
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound,
			"exercise not found")
		return
	}
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, hist)
}

func (h *Handler) Records(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var ids []string
	if raw := strings.TrimSpace(r.URL.Query().Get("exercise_ids")); raw != "" {
		ids = splitIDs(raw)
		if len(ids) > maxSuggestionIDs {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"too many exercise_ids")
			return
		}
	} else if r.URL.Query().Get("scope") == "all" {
		// Everything the caller has actually trained, most-used first. The
		// desk view browses the whole log; the phone gets a shortlist.
		all, err := h.repo.MostTrainedExercises(r.Context(), claims.UserID, maxRecordExercises)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		ids = all
	} else {
		pinned, err := h.repo.PinnedExercises(r.Context(), claims.UserID)
		if err != nil {
			writeErr(w, r, err)
			return
		}
		ids = pinned
		if len(ids) == 0 {
			ids, err = h.repo.MostTrainedExercises(r.Context(), claims.UserID, defaultRecordExercises)
			if err != nil {
				writeErr(w, r, err)
				return
			}
		}
	}

	records, err := h.repo.Records(r.Context(), claims.UserID, ids)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"records": records})
}

func (h *Handler) PinnedExercises(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	ids, err := h.repo.PinnedExercises(r.Context(), claims.UserID)
	if err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"exercise_ids": ids})
}

func (h *Handler) SetPinnedExercises(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var body struct {
		ExerciseIDs []string `json:"exercise_ids"`
	}
	if err := apihttp.DecodeJSON(w, r, 8<<10, &body); err != nil {
		return
	}
	if len(body.ExerciseIDs) > maxPinned {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"a shortlist is at most "+strconv.Itoa(maxPinned)+" exercises")
		return
	}
	// Duplicates would violate the primary key with a 500; they're a client
	// mistake, so say so.
	seen := map[string]bool{}
	for _, id := range body.ExerciseIDs {
		if id == "" {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"exercise_ids must not contain blanks")
			return
		}
		if seen[id] {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"exercise_ids must not repeat")
			return
		}
		seen[id] = true
	}

	if err := h.repo.SetPinnedExercises(r.Context(), claims.UserID, body.ExerciseIDs); err != nil {
		writeErr(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"exercise_ids": body.ExerciseIDs})
}
