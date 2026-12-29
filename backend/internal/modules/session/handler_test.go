package session

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

// The wire code, asserted where it is actually produced.
//
// `invalid_grip` exists so a phone can tell "the server refused this grip" from
// every other bad input and repair itself — drop the grip, retry, keep the
// session. That makes the CODE the contract, and nothing else in this suite
// looks at it: `grip_postgres_test.go` asserts the Go sentinel, which the old
// code satisfied too, so it would stay green through a full revert of this
// behaviour. What can break it is quiet in exactly the same way — reverse the
// two cases in `writeErr` and the broader `ErrInvalidInput` swallows the
// narrower one; drop either endpoint's `errors.Is` and validation reports the
// generic code again. Either way the phone stops repairing, the session strands,
// and the whole backend suite stays green. Hence these.
//
// Both endpoints validate sets before they touch the repository, so `nil` is
// never called — the same posture as `theme/handler_test.go`. It is also a
// tripwire rather than a convenience: `ClaimsFromContext` returns a *pointer*,
// and `auth`'s context key is unexported, so a case that stopped being refused
// would reach `claims.UserID` and panic on nil rather than pass quietly.
func createResponse(t *testing.T, body string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/sessions", strings.NewReader(body))
	NewHandler(nil, nil, nil).Create(rec, req)
	return rec
}

func replaceSetsResponse(t *testing.T, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, "/v1/sessions/ses-1/sets", strings.NewReader(body))
	req.SetPathValue("sessionID", "ses-1")
	rec := httptest.NewRecorder()
	NewHandler(nil, nil, nil).ReplaceSets(rec, req)
	return rec
}

func responseErrorCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var out struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("body is not the error contract: %q", rec.Body.String())
	}
	return out.Error.Code
}

// A create body carrying one set, so the grip under test is the only variable.
func createBody(setJSON string) string {
	return `{"id":"ses-1","sport":"strength","name":"Test","sets":[` + setJSON + `]}`
}

func setsBody(setJSON string) string { return `{"sets":[` + setJSON + `]}` }

const (
	badGripSet  = `{"exercise_id":"bench-press","reps":5,"grip":"banana"}`
	badRPESet   = `{"exercise_id":"bench-press","reps":5,"rpe":11}`
	goodGripSet = `{"exercise_id":"bench-press","reps":5,"grip":"neutral"}`
)

// The create is the path that matters most, and the one that had no coverage at
// all: `remote = 0` is every session logged offline, and it validates the sets
// in its body before the repository ever sees them.
func TestCreateHandler_RefusesAnUnknownGripWithItsOwnCode(t *testing.T) {
	rec := createResponse(t, createBody(badGripSet))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if code := responseErrorCode(t, rec); code != "invalid_grip" {
		t.Errorf("want invalid_grip, got %q — the phone reads this code to decide "+
			"whether it may drop the grip and retry, so anything else strands the session",
			code)
	}
}

func TestReplaceSetsHandler_RefusesAnUnknownGripWithItsOwnCode(t *testing.T) {
	rec := replaceSetsResponse(t, setsBody(badGripSet))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if code := responseErrorCode(t, rec); code != "invalid_grip" {
		t.Errorf("want invalid_grip, got %q", code)
	}
}

// The other half, and the one that fails if somebody widens the grip case:
// every OTHER validation failure has to keep reporting `invalid_input`. A code
// that leaked onto unrelated failures would have the phone drop grips to settle
// a refusal about an RPE, and the retry would be refused identically forever.
func TestSetValidation_KeepsInvalidInputForEveryOtherRefusal(t *testing.T) {
	for _, tc := range []struct {
		name string
		rec  *httptest.ResponseRecorder
	}{
		{"create", createResponse(t, createBody(badRPESet))},
		{"replace sets", replaceSetsResponse(t, setsBody(badRPESet))},
	} {
		if tc.rec.Code != http.StatusBadRequest {
			t.Errorf("%s: want 400, got %d", tc.name, tc.rec.Code)
		}
		if code := responseErrorCode(t, tc.rec); code != "invalid_input" {
			t.Errorf("%s: want invalid_input, got %q", tc.name, code)
		}
	}
}

// The message is not contract and is not asserted as one — but it is what the
// repair screen shows a person, and "which set" is the whole reason
// `validateSets` exists rather than letting the CHECK answer.
//
// The exact sentence is pinned because the obvious implementation cannot
// produce it: `fmt.Errorf("%w …", ErrInvalidGrip, …)` gets the sentinel chain
// right and drags that sentinel's own text onto the wire with it, so an athlete
// reads "session: invalid input: unknown grip (set 2)" in a list where every
// neighbouring line reads "set 2: RPE must be between 1 and 10". Hence
// `gripError`. Asserting only that "set 2" appears somewhere passes for both.
func TestGripRefusal_NamesTheOffendingSet(t *testing.T) {
	rec := replaceSetsResponse(t, `{"sets":[`+goodGripSet+`,`+badGripSet+`]}`)
	var out struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("body is not the error contract: %q", rec.Body.String())
	}
	if out.Error.Message != "set 2: unknown grip" {
		t.Errorf("message is %q, want %q — a person reads this on the repair screen",
			out.Error.Message, "set 2: unknown grip")
	}
}

// N507/#884 — the round-trip test that would have caught the bug directly:
// `Set.DistanceM` is `*int` on the wire, so a fractional distance — exactly
// what an un-rounded GPS haversine sum or a HealthKit `HKQuantity` looks
// like — fails to DECODE, before `validateSets` ever runs. The old code
// collapsed that `json.UnmarshalTypeError` into the same generic
// "invalid JSON body" every malformed request gets, which is what made every
// "Run / Session / invalid JSON body" row on the Sync screen indistinguishable
// from a truly corrupt payload.
//
// This asserts the DECISION this ticket made instead of silently rounding
// server-side (see `distanceMDecodeMessage`'s own doc comment for why): the
// request is still refused — `distance_m` is documented as a whole number of
// metres — but with a message that names the field, so it is actionable
// rather than generic. The mobile-side fix (rounding before it ever sends
// this) is what actually unblocks the athlete; this is the backend's half of
// "not silently misbehaving" for any client that still gets it wrong.
func TestSetValidation_FractionalDistanceMIsActionableNotGeneric(t *testing.T) {
	// 2011.4523 — a genuinely fractional value, matching the ticket's own
	// example of a real HealthKit/GPS-derived distance.
	fractionalDistanceSet := `{"exercise_id":"run","distance_m":2011.4523,"completed":true}`
	for _, tc := range []struct {
		name string
		rec  *httptest.ResponseRecorder
	}{
		{"create", createResponse(t, createBody(fractionalDistanceSet))},
		{"replace sets", replaceSetsResponse(t, setsBody(fractionalDistanceSet))},
	} {
		if tc.rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: want 400, got %d: %s", tc.name, tc.rec.Code, tc.rec.Body.String())
		}
		var out struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.Unmarshal(tc.rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("%s: body is not the error contract: %q", tc.name, tc.rec.Body.String())
		}
		if out.Error.Code != "invalid_input" {
			t.Errorf("%s: code = %q, want invalid_input", tc.name, out.Error.Code)
		}
		if out.Error.Message == "invalid JSON body" {
			t.Errorf("%s: message = %q — this is the exact bug: a fractional distance_m "+
				"must not read the same as a genuinely malformed body (N507/#884)",
				tc.name, out.Error.Message)
		}
		if !strings.Contains(out.Error.Message, "distance_m") {
			t.Errorf("%s: message = %q, want it to name distance_m so the caller "+
				"knows what to fix", tc.name, out.Error.Message)
		}
	}
}

// The companion case: a WHOLE-NUMBER distance (what `JSON.stringify(2011.0)`
// actually emits — `2011`, no decimal point — which is exactly why every
// mobile test fixture happened to miss N507 in the first place) must decode
// cleanly and reach ordinary set validation, not get caught by an
// over-broad guard on the `distance_m` field. Paired with a bad grip
// elsewhere in the body so a 400 that reaches `validateSets` is
// distinguishable from one that never left the decoder.
func TestSetValidation_WholeNumberDistanceDecodesCleanly(t *testing.T) {
	set := `{"exercise_id":"bench-press","reps":5,"grip":"banana","distance_m":2011}`
	rec := createResponse(t, createBody(set))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if code := responseErrorCode(t, rec); code != "invalid_grip" {
		t.Errorf("want invalid_grip (proving the whole-number distance decoded "+
			"cleanly and the request reached validateSets), got %q", code)
	}
}

// A negative or zero distance_m decodes fine (it IS an int) and must still be
// refused by validateSets with its own per-set message — this guard is
// unrelated to N507's decode-time failure and must keep working alongside it.
func TestSetValidation_RejectsNonPositiveDistance(t *testing.T) {
	set := `{"exercise_id":"run","distance_m":0,"completed":true}`
	rec := createResponse(t, createBody(set))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d: %s", rec.Code, rec.Body.String())
	}
	if code := responseErrorCode(t, rec); code != "invalid_input" {
		t.Errorf("want invalid_input, got %q", code)
	}
}

// The sentinel chain the message change must not cost. `writeErr` routes on
// these, so a `gripError` that stopped satisfying either would keep its tidy
// sentence and silently lose the code the client acts on.
func TestGripError_StillSatisfiesBothSentinels(t *testing.T) {
	err := validateSets([]Set{{ExerciseID: "bench-press", Grip: ptrGrip("banana")}})
	if !errors.Is(err, ErrInvalidGrip) {
		t.Errorf("%v does not wrap ErrInvalidGrip, so writeErr reports invalid_input", err)
	}
	if !errors.Is(err, ErrInvalidInput) {
		t.Errorf("%v does not wrap ErrInvalidInput, so every existing caller "+
			"that classifies validation failures stops recognising it", err)
	}
}

// A grip the enum does define must not be refused. Without this, `ValidGrip`
// could be inverted — or reduced to `false` — and every test above would still
// pass while the picker's four legal values became unsendable.
//
// A valid body goes on to the repository, so this asserts what it can from
// outside: whatever happens next, it is not a 400 blaming the grip.
func TestValidateSets_AcceptsTheGripsTheEnumDefines(t *testing.T) {
	for _, g := range []Grip{GripRegular, GripNeutral, GripReverse, GripAngled, GripMixed, GripHook} {
		if err := validateSets([]Set{{ExerciseID: "bench-press", Grip: ptrGrip(g)}}); err != nil {
			t.Errorf("grip %q was refused: %v", g, err)
		}
	}
	// And an unrecorded grip stays legal — nil is "not recorded", never a
	// default, and refusing it would make every non-grip exercise unsendable.
	if err := validateSets([]Set{{ExerciseID: "bench-press"}}); err != nil {
		t.Errorf("an unrecorded grip was refused: %v", err)
	}
}

// N191 — parseInSessionWeights is the transport-layer half of the in-session
// signal (see progression.go's Progress doc for the product decision). These
// pin the wire format independently of Progress itself, since a handler test
// against a real repository would need Postgres for something that is really
// just string parsing.
func TestParseInSessionWeights_ParsesEveryEntryPerExercise(t *testing.T) {
	got, err := parseInSessionWeights("squat:102.5,bench:80,squat:105")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got["squat"]) != 2 || got["squat"][0] != 102.5 || got["squat"][1] != 105 {
		t.Errorf("squat: got %v", got["squat"])
	}
	if len(got["bench"]) != 1 || got["bench"][0] != 80 {
		t.Errorf("bench: got %v", got["bench"])
	}
}

func TestParseInSessionWeights_EmptyIsEmpty(t *testing.T) {
	got, err := parseInSessionWeights("")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 0 {
		t.Errorf("want an empty map, got %v", got)
	}
}

// A malformed entry is advisory data gone wrong, not a bad request — see the
// doc comment on parseInSessionWeights. Refusing the whole suggestion because
// one today_sets entry didn't parse would be worse than reasoning from the
// entries that did.
func TestParseInSessionWeights_DropsMalformedEntriesRatherThanFailing(t *testing.T) {
	got, err := parseInSessionWeights("squat:102.5,not-a-pair,bench:not-a-number,:80,squat:0,squat:-5,,squat:110")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got["squat"]) != 2 || got["squat"][0] != 102.5 || got["squat"][1] != 110 {
		t.Errorf("squat should keep only the two valid, positive entries: got %v", got["squat"])
	}
	if _, ok := got["bench"]; ok {
		t.Errorf("bench had no valid entry and should not appear at all, got %v", got["bench"])
	}
}

func TestParseInSessionWeights_RefusesTooManyEntries(t *testing.T) {
	items := make([]string, maxInSessionSetEntries+1)
	for i := range items {
		items[i] = "squat:100"
	}
	if _, err := parseInSessionWeights(strings.Join(items, ",")); err == nil {
		t.Error("want an error past maxInSessionSetEntries, got nil")
	}

	items = items[:maxInSessionSetEntries]
	if _, err := parseInSessionWeights(strings.Join(items, ",")); err != nil {
		t.Errorf("exactly the cap should still be accepted, got %v", err)
	}
}

// Found in backend review of N191: strconv.ParseFloat happily parses "NaN",
// "Inf" and "Infinity", and the w <= 0 filter alone lets every one of them
// through — NaN comparisons are always false (IEEE 754) and +Inf is
// positive. A NaN or Inf reaching applyInSessionSignal (progression.go)
// produces a non-finite AverageWeightKg, and encoding that fails the whole
// response AFTER apihttp.WriteJSON has already sent status 200 — corrupting
// every exercise in the request, not just the poisoned entry.
func TestParseInSessionWeights_RejectsNonFiniteAndOutOfRangeWeights(t *testing.T) {
	got, err := parseInSessionWeights("squat:NaN,squat:Inf,squat:-Inf,squat:Infinity,squat:100")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got["squat"]) != 1 || got["squat"][0] != 100 {
		t.Errorf("only the one finite, in-range entry should survive, got %v", got["squat"])
	}

	// A ceiling past any real lift, so a legitimate top-end deadlift never
	// gets caught by this — but math.MaxFloat64 does, which is the value
	// that overflows to +Inf the moment a handful of them are summed for the
	// average, even though each one parses as an ordinary finite float on
	// its own.
	got, err = parseInSessionWeights("squat:1.7976931348623157e+308,squat:200")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got["squat"]) != 1 || got["squat"][0] != 200 {
		t.Errorf("a finite value past maxInSessionWeightKg should be dropped, got %v", got["squat"])
	}
}

// suggestionsFakeRepo implements Repository with only RecentEfforts and
// BestOneRMs meaningful — everything else panics, so a test that touches an
// unexpected method fails loudly rather than silently returning a zero value.
// Only Suggestions is under test here.
type suggestionsFakeRepo struct {
	efforts map[string]ProgressionInput
	bestRMs map[string]float64
	// recordedDecisions accumulates every RecordDecisions call's records, in
	// order — see TestSuggestionsHandler_RecordsADecisionPerExercise.
	recordedDecisions []NewDecisionRecord
	// recorded is signalled once RecordDecisions has been called — N513/#901
	// made that call run on a detached goroutine (recordAfterResponse), so a
	// test asserting on recordedDecisions the instant Suggestions returns is
	// racing it. Buffered so a RecordDecisions call from a test that never
	// reads this channel doesn't block. Nil is the zero value and is never
	// sent to — only tests that care wait on it.
	recorded chan struct{}
}

func (f *suggestionsFakeRepo) RecentEfforts(_ context.Context, _ string, ids []string) (map[string]ProgressionInput, error) {
	out := map[string]ProgressionInput{}
	for _, id := range ids {
		if in, ok := f.efforts[id]; ok {
			out[id] = in
		}
	}
	return out, nil
}

// RecentEffortsV2 (N473/#812) reuses the same fixture map RecentEfforts
// does — the real PostgresRepository's version differs from RecentEfforts
// only in ranking finished-only in SQL (see its own doc comment), and every
// fixture in this file that cares about that distinction already sets
// SessionEffort.Finished explicitly rather than relying on this fake to
// simulate the SQL-level filtering.
func (f *suggestionsFakeRepo) RecentEffortsV2(ctx context.Context, userID string, ids []string) (map[string]ProgressionInput, error) {
	return f.RecentEfforts(ctx, userID, ids)
}
func (f *suggestionsFakeRepo) BestOneRMs(_ context.Context, _ string, _ []string) (map[string]float64, error) {
	return f.bestRMs, nil
}
func (f *suggestionsFakeRepo) List(context.Context, string, Filter) (*SessionPage, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) History(context.Context, string, HistoryFilter) (*History, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Records(context.Context, string, []string) ([]ExerciseRecords, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) LoadHistory(context.Context, string, string, LoadHistoryFilter) (*LoadHistory, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) PinnedExercises(context.Context, string) ([]string, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) SetPinnedExercises(context.Context, string, []string) error {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) MostTrainedExercises(context.Context, string, int) ([]string, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) GetDetail(context.Context, string, string, string) (*Session, *Bodyweight, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Get(context.Context, string, string) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Create(context.Context, NewSession) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) ReplaceSets(context.Context, string, string, []Set) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Finish(context.Context, string, string, time.Time) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Rename(context.Context, string, string, string) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) SetIntent(context.Context, string, string, SessionIntent) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Reschedule(context.Context, string, string, time.Time) (*Session, error) {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) Delete(context.Context, string, string) error {
	panic("not used by Suggestions")
}

// RecordDecisions IS exercised by Suggestions (N513/#901) — captured rather
// than panicking, so a test that cares can assert on what was written;
// TestSuggestionsHandler_RecordsADecisionPerExercise below is the one that
// does.
func (f *suggestionsFakeRepo) RecordDecisions(_ context.Context, records []NewDecisionRecord) error {
	f.recordedDecisions = append(f.recordedDecisions, records...)
	if f.recorded != nil {
		f.recorded <- struct{}{}
	}
	return nil
}
func (f *suggestionsFakeRepo) ResolveDecisionOutcomes(context.Context, string, *string, string, []Set) error {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) DismissPendingDecisions(context.Context, string, *string, string) error {
	panic("not used by Suggestions")
}
func (f *suggestionsFakeRepo) ShadowReplayCandidates(context.Context) ([]ProgressionCandidate, error) {
	panic("not used by Suggestions")
}

// The one join `parseInSessionWeights` and `Progress` are each tested in
// isolation but never together: `in.InSessionWorkingWeightsKg =
// todaySets[id]` at the call site in Suggestions. Delete that line and every
// test above still passes — parseInSessionWeights doesn't call Progress, and
// Progress's own tests build ProgressionInput by hand. This is the one test
// that would go red. Found in backend review of N191.
func TestSuggestionsHandler_TodaySetsReachesTheSignal(t *testing.T) {
	// A history-only baseline that resolves to add_reps at 80kg — same shape
	// as progression_test.go's baselineHypertrophyInput, reproduced here
	// because the wire path builds ProgressionInput from a map keyed by
	// exercise id rather than from the helper.
	reps6, kg80, rir2 := 6, 80.0, 2
	in := ProgressionInput{
		LoadType: "weight_reps", MovementPattern: "horizontal_push",
		Recent: []SessionEffort{{
			SessionID: "s1", PerformedAt: time.Now().Add(-2 * 24 * time.Hour),
			Sets: []Set{
				{ExerciseID: "bench-press", SetType: SetTypeWorking, Completed: true,
					Reps: &reps6, WeightKg: &kg80, RIR: &rir2},
				{ExerciseID: "bench-press", SetType: SetTypeWorking, Completed: true,
					Reps: &reps6, WeightKg: &kg80, RIR: &rir2},
			},
		}},
	}
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"bench-press": in},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, nil, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=bench-press&goal=hypertrophy&today_sets=bench-press:95",
		nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	if len(body.Suggestions) != 1 {
		t.Fatalf("want 1 suggestion, got %d", len(body.Suggestions))
	}
	s := body.Suggestions[0]

	// 95kg is 18.75% above the 80kg standing prescription — over the 10%
	// threshold, so the signal must have made it all the way through the
	// wire: query param -> parseInSessionWeights -> the handler's join ->
	// Progress -> JSON.
	if s.InSessionSignal == nil {
		t.Fatalf("today_sets=bench-press:95 against an 80kg prescription should reach "+
			"in_session_signal in the response body: %s", rec.Body.String())
	}
	if s.InSessionSignal.Code != InSessionAbove {
		t.Errorf("want %q, got %q", InSessionAbove, s.InSessionSignal.Code)
	}
	if s.InSessionSignal.AverageWeightKg != 95 {
		t.Errorf("average_weight_kg: want 95, got %v", s.InSessionSignal.AverageWeightKg)
	}
	// The standing prescription itself must be untouched by today_sets.
	if s.Code != ProgressAddReps || s.TargetWeightKg == nil || *s.TargetWeightKg != 80 {
		t.Errorf("the standing prescription must be unaffected by today_sets: code=%q weight=%v",
			s.Code, s.TargetWeightKg)
	}
}

func signedInSession(r *http.Request, userID string) *http.Request {
	return r.WithContext(auth.ContextWithClaims(r.Context(), &auth.Claims{UserID: userID}))
}

// fakeFlagSource is the smallest possible FlagSource: one key, one bool, no
// Postgres. errOnRead, if set, makes Enabled fail — proving the handler's
// "a flag error stays on v1" guard (newEngineEnabled) actually does that
// rather than propagating the error into a 500.
type fakeFlagSource struct {
	enabled   bool
	errOnRead error
}

func (f *fakeFlagSource) Enabled(context.Context, string) (bool, error) {
	if f.errOnRead != nil {
		return false, f.errOnRead
	}
	return f.enabled, nil
}

// goldenSquatFixture is the same reported shape used throughout
// progression_v2_test.go's golden test, reproduced here because the wire
// path builds ProgressionInput from the handler's map-keyed join rather than
// from progIn/squatIn.
func goldenSquatFixture(finished bool) ProgressionInput {
	sets := []Set{
		straightSet(12, lb228Kg, nil, nil),
		straightSet(12, lb228Kg, nil, nil),
		straightSet(12, lb228Kg, nil, nil),
		straightSet(3, lb335Kg, nil, nil),
	}
	return ProgressionInput{
		ExerciseID:      "back-squat",
		LoadType:        "weight_reps",
		MovementPattern: "squat",
		Recent: []SessionEffort{{
			SessionID:   "s1",
			PerformedAt: time.Now().Add(-24 * time.Hour),
			Sets:        sets,
			Finished:    finished,
		}},
	}
}

// TestSuggestionsHandler_FlagOffNeverInventsTheSetEither is N450's wiring
// requirement, and it replaces a test that asserted the opposite.
//
// It used to be TestSuggestionsHandler_FlagOffKeepsV1PathUnchanged, which
// required the endpoint to reproduce the reported bug byte-for-byte with the
// flag off — correct while "unaffected for anyone not on the flag" was a
// staged-rollout promise. The flag was never enabled (#940 blocks it), so
// the flag-off path IS the live product, and "unaffected" had become
// "indefinitely wrong". The wire path now has to clear the golden invariant
// on BOTH sides of the flag, which is what this and its FlagOn twin below
// together assert.
func TestSuggestionsHandler_FlagOffNeverInventsTheSetEither(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(true)},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: false}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	s := body.Suggestions[0]
	if s.TargetWeightKg == nil || s.TargetReps == nil {
		t.Fatalf("expected a prescription on the flag-off path, got weight=%v reps=%v",
			s.TargetWeightKg, s.TargetReps)
	}
	if nearlyEqual(*s.TargetWeightKg, lb335Kg) && *s.TargetReps == 8 {
		t.Fatalf("GOLDEN TEST VIOLATION on the flag-OFF path — 335 x 8 reached the " +
			"wire, recombined from 12 reps performed at 228")
	}
	if s.LastMinReps == nil || *s.LastMinReps != 3 || s.LastMaxReps == nil || *s.LastMaxReps != 3 {
		t.Errorf("evidence spread = %v..%v, want 3..3 (only the 335 set) — 228's reps "+
			"reached the wire", s.LastMinReps, s.LastMaxReps)
	}
}

// TestSuggestionsHandler_FlagOnUsesV2AndNeverInventsTheSet is the same
// fixture through the SAME endpoint with the flag on, confirming the wire
// path (query params -> ProgressionInput -> ProgressV2 -> JSON) actually
// reaches the fix rather than only the pure-function tests exercising it.
func TestSuggestionsHandler_FlagOnUsesV2AndNeverInventsTheSet(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(true)},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	s := body.Suggestions[0]
	if s.TargetWeightKg == nil || s.TargetReps == nil {
		t.Fatalf("expected a prescription with the flag on, got weight=%v reps=%v (code %s)",
			s.TargetWeightKg, s.TargetReps, s.Code)
	}
	if nearlyEqual(*s.TargetWeightKg, lb335Kg) && *s.TargetReps == 8 {
		t.Fatalf("GOLDEN TEST VIOLATION over the wire: got 335-equivalent x 8 with the "+
			"flag on. code=%s reason=%q", s.Code, s.Reason)
	}

	// And it has to be V2 that produced it. Since N450 both engines clear the
	// golden invariant on the finished fixture, so the assertions above can no
	// longer tell which one ran — ac-verifier proved that by swapping
	// ProgressV2 for Progress in the handler and watching this test pass. An
	// UNFINISHED session is the discriminator: v2 refuses it as history and
	// returns no target at all, v1 does not read Finished and prescribes from
	// it. (Same correction as TestSuggestionsHandler_FlagSourceErrorStaysOnV1,
	// arrived at from the opposite side of the flag.)
	unfinished := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(false)},
		bestRMs: map[string]float64{},
	}
	h2 := NewHandler(unfinished, &fakeFlagSource{enabled: true}, nil)
	req2 := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req2 = signedInSession(req2, "user-1")
	rec2 := httptest.NewRecorder()
	h2.Suggestions(rec2, req2)

	var body2 struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &body2); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec2.Body.String())
	}
	if got := body2.Suggestions[0]; got.TargetWeightKg != nil {
		t.Fatalf("an unfinished session must not become its own history with the flag "+
			"on, got weight=%v (code %s) — that is v1 running", got.TargetWeightKg, got.Code)
	}
}

// TestSuggestionsHandler_RecordsADecisionPerExercise (N513/#901) pins the
// wire path end to end: one decision record per requested exercise, for
// BOTH a real prescription (back-squat, v2, add_load-shaped) and an abstain
// (bench-press, no history at all) — confirming the "every call, including a
// no-op" requirement actually reaches the handler and not just
// BuildDecisionRecord's own unit tests.
func TestSuggestionsHandler_RecordsADecisionPerExercise(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{
			"back-squat":  goldenSquatFixture(true),
			"bench-press": {LoadType: "weight_reps", MovementPattern: "horizontal_push"},
		},
		bestRMs:  map[string]float64{},
		recorded: make(chan struct{}, 1),
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat,bench-press&workout_id=wk-1", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", rec.Code, rec.Body.String())
	}

	// N513/#901: RecordDecisions runs on a detached goroutine
	// (recordAfterResponse) precisely so it can never sit in the response
	// path — see that function's own doc comment for why a synchronous call
	// here would defeat the point. Waiting on the channel, not sleeping, is
	// what makes this deterministic rather than merely usually-fast-enough.
	select {
	case <-repo.recorded:
	case <-time.After(2 * time.Second):
		t.Fatal("RecordDecisions was never called within 2s of Suggestions returning")
	}

	if len(repo.recordedDecisions) != 2 {
		t.Fatalf("recorded %d decisions, want 2 (one per exercise_id)", len(repo.recordedDecisions))
	}

	byExercise := map[string]NewDecisionRecord{}
	for _, d := range repo.recordedDecisions {
		byExercise[d.ExerciseID] = d
	}
	squat, ok := byExercise["back-squat"]
	if !ok {
		t.Fatalf("no decision recorded for back-squat")
	}
	if squat.Engine != EngineProgressV2 {
		t.Errorf("back-squat Engine = %q, want %q", squat.Engine, EngineProgressV2)
	}
	if squat.WorkoutID == nil || *squat.WorkoutID != "wk-1" {
		t.Errorf("back-squat WorkoutID = %v, want \"wk-1\"", squat.WorkoutID)
	}
	if squat.OutcomeStatus != OutcomeStatusPending {
		t.Errorf("back-squat OutcomeStatus = %q, want %q (a real target was suggested)",
			squat.OutcomeStatus, OutcomeStatusPending)
	}

	bench, ok := byExercise["bench-press"]
	if !ok {
		t.Fatalf("no decision recorded for bench-press")
	}
	if bench.OutputCode != string(SuggestNoHistory) {
		t.Errorf("bench-press OutputCode = %q, want %q — never logged, so no history", bench.OutputCode, SuggestNoHistory)
	}
	if bench.OutcomeStatus != OutcomeStatusNotApplicable {
		t.Errorf("bench-press OutcomeStatus = %q, want %q", bench.OutcomeStatus, OutcomeStatusNotApplicable)
	}
}

// TestSuggestionsHandler_FlagSourceErrorStaysOnV1 is newEngineEnabled's own
// guard: a flags-table read failure must not turn into a 500, and must not
// silently switch a request onto the new engine either — it stays on the
// already-shipped v1 path, same as a nil FlagSource does.
func TestSuggestionsHandler_FlagSourceErrorStaysOnV1(t *testing.T) {
	// An UNFINISHED session, and that is the whole discriminator: v1 does not
	// read Finished at all and prescribes from it, v2 refuses it as history
	// and returns no target. With the finished fixture both engines answer
	// identically here, so the assertion below could not fail — backend
	// review proved that by making newEngineEnabled return true on a read
	// error and watching the package stay green.
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(false)},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{errOnRead: errors.New("connection reset")}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("a flag-source error must not surface as a request failure, got %d: %s",
			rec.Code, rec.Body.String())
	}
	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	s := body.Suggestions[0]
	if s.TargetWeightKg == nil || s.TargetReps == nil {
		t.Fatalf("a flag read error must fail safe onto v1, which prescribes from an "+
			"unfinished session; got weight=%v reps=%v (code %s) — that is v2",
			s.TargetWeightKg, s.TargetReps, s.Code)
	}
	if nearlyEqual(*s.TargetWeightKg, lb335Kg) && *s.TargetReps == 8 {
		t.Fatalf("GOLDEN TEST VIOLATION on the flag-error fallback path — 335 x 8")
	}
}

// fakeWorkoutProtocolSource is session.WorkoutProtocolSource's test double —
// N494/#864's own wiring, mirroring fakeFlagSource's shape.
type fakeWorkoutProtocolSource struct {
	protocols map[string]workout.ItemProtocol
	isProgram bool
	err       error
}

func (f *fakeWorkoutProtocolSource) ItemProtocols(_ context.Context, _, _ string) (map[string]workout.ItemProtocol, bool, error) {
	return f.protocols, f.isProgram, f.err
}

// TestSuggestionsHandler_WorkoutIDWiresPerItemProtocolIntoV2 is N494/#864's
// own end-to-end wiring proof: a workout_id naming an item's configured
// rep range must change the WIRE response's rep_range, not just the pure
// ResolveProtocol/ProgressV2 unit tests. Uses a "general" goal, which
// (unconfigured) is the 5-8 range — so a response outside that range can
// only have come from the per-item configuration.
func TestSuggestionsHandler_WorkoutIDWiresPerItemProtocolIntoV2(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{
			"upright-row": {
				ExerciseID: "upright-row", LoadType: "weight_reps",
				MovementPattern: "vertical_pull",
			},
		},
		bestRMs: map[string]float64{},
	}
	repMin, repMax := 10, 15
	workouts := &fakeWorkoutProtocolSource{
		protocols: map[string]workout.ItemProtocol{
			"upright-row": {RepRangeMin: &repMin, RepRangeMax: &repMax},
		},
		isProgram: false, // the caller's own workout — athlete config, priority 2
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, workouts)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=upright-row&goal=general&workout_id=wk-1", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	got := body.Suggestions[0].RepRange
	if got != (RepRange{Low: repMin, High: repMax}) {
		t.Fatalf("rep_range over the wire = %+v, want the configured 10-15 — "+
			"the general goal's 5-8 must not have been used", got)
	}
}

// Without a workout_id (or without a WorkoutProtocolSource at all), the
// per-item lookup never runs and the general goal-based range is what
// reaches the wire — the pre-existing, unconfigured behaviour.
func TestSuggestionsHandler_NoWorkoutIDKeepsGoalBasedRange(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{
			"upright-row": {
				ExerciseID: "upright-row", LoadType: "weight_reps",
				MovementPattern: "vertical_pull",
			},
		},
		bestRMs: map[string]float64{},
	}
	repMin, repMax := 10, 15
	workouts := &fakeWorkoutProtocolSource{
		protocols: map[string]workout.ItemProtocol{
			"upright-row": {RepRangeMin: &repMin, RepRangeMax: &repMax},
		},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, workouts)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=upright-row&goal=general", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	got := body.Suggestions[0].RepRange
	if got != (RepRange{Low: 5, High: 8}) {
		t.Fatalf("rep_range = %+v, want the unconfigured general range 5-8 — a "+
			"protocol must not apply without a workout_id naming it", got)
	}
}

// TestSuggestionsHandler_WarmupPresentWhenV2AndTargetKnown is N495/#865's own
// end-to-end wiring proof: once ProgressV2 has produced a real
// TargetWeightKg, the wire response carries a generated ramp — not just the
// pure GenerateWarmupRamp unit tests exercising it. Reuses the golden squat
// fixture, whose "squat" movement pattern classifies as
// workout.ProfilePrimaryCompound, so the heavy-compound-only rung must be
// present too.
func TestSuggestionsHandler_WarmupPresentWhenV2AndTargetKnown(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(true)},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	s := body.Suggestions[0]
	if s.TargetWeightKg == nil {
		t.Fatalf("fixture must produce a known target for this test to mean anything")
	}
	if len(s.Warmup) == 0 {
		t.Fatalf("a known target_weight_kg under v2 must carry a generated warm-up ramp over the wire, got none: %+v", s)
	}
	found := false
	for _, step := range s.Warmup {
		if step.Label == "heavy" {
			found = true
		}
	}
	if !found {
		t.Errorf("a squat (primary compound) ramp must include the heavy-compound-only rung, got %+v", s.Warmup)
	}
}

// TestSuggestionsHandler_WarmupAbsentUnderV1 is the flag-off mirror: v1 must
// never carry a warmup field at all, matching every other v2-only addition
// in this endpoint.
func TestSuggestionsHandler_WarmupAbsentUnderV1(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{"back-squat": goldenSquatFixture(true)},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: false}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	if len(body.Suggestions[0].Warmup) != 0 {
		t.Fatalf("v1 (flag off) must never carry a generated warm-up ramp, got %+v", body.Suggestions[0].Warmup)
	}
}

// TestSuggestionsHandler_WarmupAbsentWhenTargetUnknown is #753's own rule
// made concrete over the wire: no history at all means no TargetWeightKg
// (SuggestNoHistory), and that must mean no warm-up ramp either — never an
// empty-but-generated one.
func TestSuggestionsHandler_WarmupAbsentWhenTargetUnknown(t *testing.T) {
	repo := &suggestionsFakeRepo{
		efforts: map[string]ProgressionInput{
			"back-squat": {ExerciseID: "back-squat", LoadType: "weight_reps", MovementPattern: "squat"},
		},
		bestRMs: map[string]float64{},
	}
	h := NewHandler(repo, &fakeFlagSource{enabled: true}, nil)

	req := httptest.NewRequest(http.MethodGet,
		"/v1/sessions/suggestions?exercise_ids=back-squat", nil)
	req = signedInSession(req, "user-1")
	rec := httptest.NewRecorder()
	h.Suggestions(rec, req)

	var body struct {
		Suggestions []Suggestion `json:"suggestions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body did not decode: %v — %s", err, rec.Body.String())
	}
	s := body.Suggestions[0]
	if s.TargetWeightKg != nil {
		t.Fatalf("fixture must have no history, want a nil target — got %v", s.TargetWeightKg)
	}
	if len(s.Warmup) != 0 {
		t.Fatalf("no known working target must mean no warm-up ramp, got %+v", s.Warmup)
	}
}
