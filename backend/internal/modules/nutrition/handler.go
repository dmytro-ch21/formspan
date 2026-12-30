package nutrition

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
	"github.com/dmytro-ch21/vola/backend/internal/platform/energy"
)

// Window and page caps.
//
// Both exist because apihttp.Stack buffers every response to ETag and gzip it,
// so an unbounded range is a memory cost that scales with how long somebody has
// been training. The entries window is a month because that is the longest span
// any client screen asks for at once; the days roll-up is a year because it is
// already aggregated to one row per day.
const (
	maxEntryWindowDays = 31
	maxDayWindowDays   = 366
	maxEntries         = 2000
	defaultFoodLimit   = 50
	maxFoodLimit       = 200
)

// Request body caps (N164/#541), each bounding its body before it is
// buffered rather than after a full decode:
//
//   - maxEntryBody and maxTargetBody: a handful of short numeric fields,
//     the same 8 KiB `plan`/`session`/`theme` already use for a
//     comparably-shaped body.
//   - maxFoodBody: a food/recipe can carry an `items` array (its
//     ingredients) with no cap of its own on how many, so this gets more
//     headroom than a flat struct — generous for even a long home recipe
//     while still refusing an unbounded body.
const (
	maxEntryBody  = 8 << 10
	maxFoodBody   = 64 << 10
	maxTargetBody = 8 << 10
)

type Handler struct {
	repo Repository
}

func NewHandler(repo Repository) *Handler {
	return &Handler{repo: repo}
}

func reason(err error) string {
	const marker = "nutrition: invalid input: "
	if i := strings.LastIndex(err.Error(), marker); i >= 0 {
		return err.Error()[i+len(marker):]
	}
	return "invalid input"
}

func writeError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		// Also the answer for a UUID belonging to somebody else. A 403 there
		// would confirm the row exists to anybody enumerating ids, which is the
		// oracle this codebase's cross-user bugs kept handing out.
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "not found")
	case errors.Is(err, ErrInvalidInput):
		// Cut at the marker rather than trimming a prefix: the repository wraps
		// with its own context first, so the string does not START with the
		// sentinel and trimming would return the whole chain to the caller.
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, reason(err))
	default:
		apihttp.WriteInternal(w, r, "nutrition", err)
	}
}

func callerID(w http.ResponseWriter, r *http.Request) (string, bool) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok || claims.UserID == "" {
		apihttp.WriteError(w, http.StatusUnauthorized, apihttp.CodeUnauthorized, "unauthorized")
		return "", false
	}
	return claims.UserID, true
}

// window parses and bounds a from/to pair.
//
// Both required rather than defaulted: a client that forgets one would
// otherwise silently receive a different span than it rendered, and "all of it"
// is never what a screen wants.
func window(w http.ResponseWriter, r *http.Request, maxDays int) (string, string, bool) {
	from := r.URL.Query().Get("from")
	to := r.URL.Query().Get("to")
	if !isDate(from) || !isDate(to) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"from and to are required, as YYYY-MM-DD")
		return "", "", false
	}
	if to < from {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "to cannot be before from")
		return "", "", false
	}
	if daysBetween(from, to) >= maxDays {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"that range is longer than "+strconv.Itoa(maxDays)+" days")
		return "", "", false
	}
	return from, to, true
}

// ---------------------------------------------------------------- entries

// entryBody is the wire shape, separate from Entry BY TYPE rather than by
// remembering to overwrite fields.
//
// user_id, created_at and updated_at are unsettable because they are not here
// to be set — a client that sends them is ignored rather than trusted. body's
// handler makes the same argument: an overwrite you have to remember is one you
// eventually forget.
type entryBody struct {
	EatenOn      string   `json:"eaten_on"`
	Meal         Meal     `json:"meal"`
	Name         string   `json:"name"`
	Servings     float64  `json:"servings"`
	ServingLabel string   `json:"serving_label"`
	Kcal         float64  `json:"kcal"`
	ProteinG     float64  `json:"protein_g"`
	CarbG        float64  `json:"carb_g"`
	FatG         float64  `json:"fat_g"`
	FibreG       *float64 `json:"fibre_g"`
	// **THE FIVE LABEL MACROS, AND WHY THEY ARE apihttp.Field RATHER THAN
	// *float64 (F37).**
	//
	// Absent from the body means KEEP WHAT IS STORED; an explicit null means
	// CLEAR IT. `*float64` cannot tell those apart, and this struct having no
	// field for them at all is the bug this shape exists to close: the handler
	// built a Macros with five nils, and SaveEntry's `ON CONFLICT ... SET
	// saturated_fat_g = EXCLUDED.saturated_fat_g` wrote them over real values.
	// Renaming a scanned entry was enough to lose its whole label.
	//
	// Both states are live, in the two clients, today:
	//   - web omits all five (its `Macros` type has only the first five
	//     fields), so absent MUST mean keep, or every web correction wipes
	//     a barcode scan's label — the reported bug;
	//   - the phone sends all five on every push as `number | null`
	//     (apps/mobile/lib/foodLog.ts), so its null is a STATEMENT, not an
	//     omission, and must clear — otherwise a re-scan that corrects a
	//     figure to unknown could never take the stale number back off.
	//
	// This is the FOURTH instance of the class CLAUDE.md records under
	// `exercise.updateWithin`. See postgres.go for the SQL that acts on the
	// unset state, and `position` just below for the same argument made with
	// a pointer where only two states were needed.
	SaturatedFatG apihttp.Field[float64] `json:"saturated_fat_g"`
	SugarG        apihttp.Field[float64] `json:"sugar_g"`
	AddedSugarG   apihttp.Field[float64] `json:"added_sugar_g"`
	SodiumMG      apihttp.Field[float64] `json:"sodium_mg"`
	CholesterolMG apihttp.Field[float64] `json:"cholesterol_mg"`
	SourceFoodID  *string                `json:"source_food_id"`
	// Category rides along the same way SourceFoodID does: the client already
	// knows it (it copied it from the catalog food when it built this entry),
	// and nothing here derives it from a join. See Entry.Category's doc
	// comment.
	Category *string `json:"category"`
	Notes    string  `json:"notes"`
	// Position is OPTIONAL and a pointer for a reason that is the whole of
	// N553's data-safety story: omitting it means "do not change the order",
	// and only a stated value moves a row. Web's editor and every phone build
	// older than N553 omit it, so a non-pointer here would have them all
	// sending 0 and flattening a meal on the first edit. See SaveEntry in
	// postgres.go for the SQL that acts on nil, and for why that is the exact
	// shape of the bug exercise.updateWithin shipped three times.
	Position *int64 `json:"position"`
}

func (h *Handler) ListEntries(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	from, to, ok := window(w, r, maxEntryWindowDays)
	if !ok {
		return
	}
	entries, err := h.repo.ListEntries(r.Context(), userID, from, to, maxEntries)
	if err != nil {
		writeError(w, r, err)
		return
	}
	// `meals` rides along so a client's picker renders from the server's
	// vocabulary and display order rather than a hardcoded copy that can drift.
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"entries": entries, "meals": Meals})
}

func (h *Handler) SaveEntry(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	var in entryBody
	if err := apihttp.DecodeJSON(w, r, maxEntryBody, &in); err != nil {
		return
	}
	// Trimmed here, like Name/ServingLabel above — not left to Validate(),
	// which only checks the trimmed length and discards the result. Category
	// is a *string (nil means "not supplied"), so only a non-nil value gets
	// trimmed in place.
	category := in.Category
	if category != nil {
		trimmed := strings.TrimSpace(*category)
		category = &trimmed
	}
	e := Entry{
		ID: r.PathValue("id"), UserID: userID,
		EatenOn: in.EatenOn, Meal: in.Meal, Name: strings.TrimSpace(in.Name),
		Servings: in.Servings, ServingLabel: strings.TrimSpace(in.ServingLabel),
		Macros: Macros{
			Kcal: in.Kcal, ProteinG: in.ProteinG, CarbG: in.CarbG, FatG: in.FatG, FibreG: in.FibreG,
			// The VALUES go on Macros so Validate's bounds rails run over them
			// (a mis-keyed sodium is still a mis-keyed sodium when it arrives
			// through a three-state field), and the three STATES go on
			// LabelWanted, which is what SaveEntry acts on. An unset field
			// leaves nil here, Validate ignores nil, and the response comes
			// back from the statement's own RETURNING — so what the athlete
			// sees is the stored row, never this half-filled copy.
			SaturatedFatG: in.SaturatedFatG.Value, SugarG: in.SugarG.Value,
			AddedSugarG: in.AddedSugarG.Value, SodiumMG: in.SodiumMG.Value,
			CholesterolMG: in.CholesterolMG.Value,
		},
		LabelWanted: LabelWanted{
			SaturatedFatG: in.SaturatedFatG, SugarG: in.SugarG, AddedSugarG: in.AddedSugarG,
			SodiumMG: in.SodiumMG, CholesterolMG: in.CholesterolMG,
		},
		SourceFoodID: in.SourceFoodID, Category: category, Notes: in.Notes,
		PositionWanted: in.Position,
	}
	if err := e.Validate(); err != nil {
		writeError(w, r, err)
		return
	}
	saved, err := h.repo.SaveEntry(r.Context(), e)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, saved)
}

// DeleteEntry is 204 whether or not the row was there.
//
// An outbox retrying a delete that already landed would otherwise record a
// permanent failure for a row that is correctly gone, and it would sit on the
// athlete's sync screen forever. It is also the non-oracle answer.
func (h *Handler) DeleteEntry(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	if err := h.repo.DeleteEntry(r.Context(), userID, r.PathValue("id")); err != nil {
		writeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Days(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	from, to, ok := window(w, r, maxDayWindowDays)
	if !ok {
		return
	}
	days, err := h.repo.DayTotals(r.Context(), userID, from, to)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"days": days})
}

// ------------------------------------------------------------------ foods

// recipeItemBody's five label macros are PLAIN POINTERS, and the asymmetry
// with entryBody/foodBody above is deliberate rather than an oversight (F37).
//
// A three-state field answers "was this column named?" so a row can be left
// alone — but an item list has no row to leave alone. The server REPLACES the
// stored list wholesale (DELETE then INSERT in one transaction), so "the value
// this item had before" is not a question with an answer: item 2 of the new
// list is not a continuation of item 2 of the old one, it is a different
// ingredient that happens to sit at the same index.
//
// So for an item, absent genuinely means "nothing states this", which is what
// nil already means everywhere else in Macros. What was broken here was
// simpler and needed no restore path: the five had no field at all, so figures
// a client DID send were dropped. And the loss compounds — `Food.PerServing`
// derives a recipe's own label macros by summing its items, so five dropped
// items make a recipe that reports "not stated" for a label its ingredients
// carry.
type recipeItemBody struct {
	Name          string   `json:"name"`
	Quantity      float64  `json:"quantity"`
	ServingLabel  string   `json:"serving_label"`
	Kcal          float64  `json:"kcal"`
	ProteinG      float64  `json:"protein_g"`
	CarbG         float64  `json:"carb_g"`
	FatG          float64  `json:"fat_g"`
	FibreG        *float64 `json:"fibre_g"`
	SaturatedFatG *float64 `json:"saturated_fat_g"`
	SugarG        *float64 `json:"sugar_g"`
	AddedSugarG   *float64 `json:"added_sugar_g"`
	SodiumMG      *float64 `json:"sodium_mg"`
	CholesterolMG *float64 `json:"cholesterol_mg"`
	SourceFoodID  *string  `json:"source_food_id"`
}

type foodBody struct {
	Kind         FoodKind `json:"kind"`
	Name         string   `json:"name"`
	Brand        string   `json:"brand"`
	ServingLabel string   `json:"serving_label"`
	ServingGrams *float64 `json:"serving_grams"`
	Kcal         float64  `json:"kcal"`
	ProteinG     float64  `json:"protein_g"`
	CarbG        float64  `json:"carb_g"`
	FatG         float64  `json:"fat_g"`
	FibreG       *float64 `json:"fibre_g"`
	// The same five, the same three states, the same reason — see entryBody.
	// A saved food is the row a barcode scan actually creates, so this is the
	// path the label figures arrive on in the first place.
	SaturatedFatG apihttp.Field[float64] `json:"saturated_fat_g"`
	SugarG        apihttp.Field[float64] `json:"sugar_g"`
	AddedSugarG   apihttp.Field[float64] `json:"added_sugar_g"`
	SodiumMG      apihttp.Field[float64] `json:"sodium_mg"`
	CholesterolMG apihttp.Field[float64] `json:"cholesterol_mg"`

	YieldServings *float64         `json:"yield_servings"`
	Items         []recipeItemBody `json:"items"`
	Barcode       *string          `json:"barcode"`
	// Source is how the athlete's own row was produced, and it is the ONE
	// provenance value a client may set — see clientSources.
	Source Source `json:"source"`
}

// clientSources is the closed set a client may claim, and it is deliberately
// two values out of five.
//
// `usda`, `off` and `seed` are set by the importers that fetch them and by
// nothing else. That is not tidiness: `off` marks Open Food Facts rows, which
// are ODbL, and the share-alike obligation must never reach data we authored —
// so a client able to write `off` onto its own food, or to strip it from an
// imported one, would undo the separation the value exists for.
//
// `ai` is here because N114 needs it and because it is a claim a client is the
// only thing in a position to make. A food saved from a draft the athlete
// confirmed was never measured by anybody; `nutrition.Source`'s own comment
// argues at length that such a row must stay permanently tellable apart from a
// measured one, and the phone is where that fact is known. The risk it carries
// is the mirror of `off`'s and much smaller: an athlete can mislabel their own
// food as AI-drafted, or as hand-typed, and the only thing downstream that
// changes is how much this app trusts a number they own anyway.
//
// **An unknown value is a 400, never a coercion to `user`.** Silently
// downgrading a provenance a client asked for is how a wrong label becomes
// permanent and unnoticed — and this repo has a whole `T` section of changes
// that compiled, passed and were wrong in exactly that way.
var clientSources = []Source{SourceUser, SourceAI}

func clientSourceAllowed(s Source) bool {
	for _, v := range clientSources {
		if v == s {
			return true
		}
	}
	return false
}

func (h *Handler) ListFoods(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	q := r.URL.Query().Get("q")
	if len(q) > 100 {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "q is too long")
		return
	}
	limit := defaultFoodLimit
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > maxFoodLimit {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"limit must be between 1 and "+strconv.Itoa(maxFoodLimit))
			return
		}
		limit = n
	}
	var after *FoodCursor
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		c, err := ParseFoodCursor(raw)
		if err != nil {
			writeError(w, r, err)
			return
		}
		after = c
	}
	foods, next, err := h.repo.ListFoods(r.Context(), userID, q, after, limit)
	if err != nil {
		writeError(w, r, err)
		return
	}
	// Always present, null on the last page (N587). A client tells a server
	// that paginates apart from an older one by whether the KEY is there.
	var nextCursor *string
	if next != nil {
		enc := next.Encode()
		nextCursor = &enc
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"foods": foods, "next_cursor": nextCursor})
}

func (h *Handler) SaveFood(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	var in foodBody
	if err := apihttp.DecodeJSON(w, r, maxFoodBody, &in); err != nil {
		return
	}
	items := make([]RecipeItem, 0, len(in.Items))
	for _, it := range in.Items {
		items = append(items, RecipeItem{
			Name: strings.TrimSpace(it.Name), Quantity: it.Quantity,
			ServingLabel: strings.TrimSpace(it.ServingLabel),
			Macros: Macros{
				Kcal: it.Kcal, ProteinG: it.ProteinG, CarbG: it.CarbG, FatG: it.FatG, FibreG: it.FibreG,
				// Plain pass-through, unlike the parent below: an item list is
				// replaced wholesale, so there is no previous item to preserve
				// against. See recipeItemBody.
				SaturatedFatG: it.SaturatedFatG, SugarG: it.SugarG, AddedSugarG: it.AddedSugarG,
				SodiumMG: it.SodiumMG, CholesterolMG: it.CholesterolMG,
			},
			SourceFoodID: it.SourceFoodID,
		})
	}
	f := Food{
		ID: r.PathValue("id"), UserID: userID, Kind: in.Kind,
		Name: strings.TrimSpace(in.Name), Brand: strings.TrimSpace(in.Brand),
		ServingLabel: strings.TrimSpace(in.ServingLabel), ServingGrams: in.ServingGrams,
		Macros: Macros{
			Kcal: in.Kcal, ProteinG: in.ProteinG, CarbG: in.CarbG, FatG: in.FatG, FibreG: in.FibreG,
			// Values for Validate, states for SaveFood — see SaveEntry above.
			SaturatedFatG: in.SaturatedFatG.Value, SugarG: in.SugarG.Value,
			AddedSugarG: in.AddedSugarG.Value, SodiumMG: in.SodiumMG.Value,
			CholesterolMG: in.CholesterolMG.Value,
		},
		LabelWanted: LabelWanted{
			SaturatedFatG: in.SaturatedFatG, SugarG: in.SugarG, AddedSugarG: in.AddedSugarG,
			SodiumMG: in.SodiumMG, CholesterolMG: in.CholesterolMG,
		},
		YieldServings: in.YieldServings, Items: items,
		Source:  in.Source,
		Barcode: in.Barcode,
	}
	if f.Kind == "" {
		f.Kind = KindFood
	}
	// **Absent is left EMPTY rather than defaulted here.** It means "I am not
	// telling you", and only the repository is in a position to answer that
	// correctly: keep what is stored on an update, write `user` on an insert.
	// Defaulting in the handler would turn every source-less edit — which is
	// every edit made by a client that predates N114 — into a silent
	// relabelling of an AI-drafted food as one somebody measured.
	//
	// Checked BEFORE Validate, so the message names the actual problem.
	// `Food.Validate` would also reject `off` here — it is a valid Source, so
	// it would pass — which is precisely the gap: the domain's vocabulary is
	// wider than the wire's on purpose, and only this check knows that.
	if f.Source != "" && !clientSourceAllowed(f.Source) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"source must be user or ai")
		return
	}
	if err := f.Validate(); err != nil {
		writeError(w, r, err)
		return
	}
	saved, err := h.repo.SaveFood(r.Context(), f)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, saved)
}

func (h *Handler) DeleteFood(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	if err := h.repo.DeleteFood(r.Context(), userID, r.PathValue("id")); err != nil {
		writeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------------------------------------------------------------- targets

type targetBody struct {
	Kcal     int          `json:"kcal"`
	ProteinG int          `json:"protein_g"`
	CarbG    int          `json:"carb_g"`
	FatG     int          `json:"fat_g"`
	FibreG   *int         `json:"fibre_g"`
	Source   TargetSource `json:"source"`
	Basis    *Basis       `json:"basis"`
}

func (h *Handler) ListTargets(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	from, to, ok := window(w, r, maxDayWindowDays)
	if !ok {
		return
	}
	targets, err := h.repo.ListTargets(r.Context(), userID, from, to)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"targets": targets})
}

func (h *Handler) SaveTarget(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	var in targetBody
	if err := apihttp.DecodeJSON(w, r, maxTargetBody, &in); err != nil {
		return
	}
	t := Target{
		UserID: userID, EffectiveOn: r.PathValue("date"),
		Kcal: in.Kcal, ProteinG: in.ProteinG, CarbG: in.CarbG, FatG: in.FatG, FibreG: in.FibreG,
		Source: in.Source, Basis: in.Basis,
	}
	if t.Source == "" {
		t.Source = TargetManual
	}
	if err := t.Validate(); err != nil {
		writeError(w, r, err)
		return
	}
	saved, err := h.repo.SaveTarget(r.Context(), t)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, saved)
}

func (h *Handler) DeleteTarget(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	// Validated here rather than left to Postgres: a malformed date raises
	// 22007 (invalid_datetime_format), which `translate` does not map, so it
	// would surface as a 500 for what is plainly a bad request. The PUT path
	// gets this for free via Target.Validate; DELETE has no body to validate.
	on := r.PathValue("date")
	if !isDate(on) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"date must be a date, as YYYY-MM-DD")
		return
	}
	if err := h.repo.DeleteTarget(r.Context(), userID, on); err != nil {
		writeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Adjustment proposes a change to the live target, or says why it will not.
//
// **Never an error and never a write.** A withheld proposal is 200 with
// `adjustment: null` and `blocked_by` naming what is missing, because for most
// athletes on most days that is the correct answer rather than a failure. The
// client's job is to say what would unblock it — log more days, weigh in more
// often, wait out the fortnight — not to retry.
//
// Accepting is an ordinary `PUT /v1/nutrition/targets/{date}` with
// `source: "adjustment"`, using the date and macros in the proposal. Declining
// is sending nothing: no dismissal is stored, because it would be stale the
// moment the next check-in landed and the cooldown is already derivable from
// target history.
func (h *Handler) Adjustment(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	on := r.URL.Query().Get("on")
	if on == "" {
		on = time.Now().UTC().Format("2006-01-02")
	}
	if !isDate(on) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "on must be a date, as YYYY-MM-DD")
		return
	}

	in, err := h.repo.AdjustmentInputs(r.Context(), userID, on)
	if err != nil {
		writeError(w, r, err)
		return
	}

	adjustment, blocked := ProposeAdjustment(in)
	if blocked == nil {
		// An empty array, never null — same rule as `missing` below.
		blocked = []string{}
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{
		"adjustment": adjustment,
		"blocked_by": blocked,
	})
}

// Suggested derives a target and RETURNS IT WITHOUT STORING IT.
//
// A proposal, not a decision: the athlete accepts it with a PUT, which is what
// makes the number arguable rather than imposed. Same posture the weekly
// adjustment rule will take.
//
// An incomplete profile is a 200 with a null suggestion and the field names,
// NOT a 400. The request was fine; the profile is missing something, and the
// client's fix is a form rather than a retry — the same shape body uses for a
// check-in with no bodyweight.
func (h *Handler) Suggested(w http.ResponseWriter, r *http.Request) {
	userID, ok := callerID(w, r)
	if !ok {
		return
	}
	on := r.URL.Query().Get("on")
	if on == "" {
		// UTC, matching how every other date in this app is resolved
		// server-side. A client that cares about its own calendar day sends
		// `on` explicitly — and the mobile client always does, because its
		// local day is the one entries are filed under.
		on = time.Now().UTC().Format("2006-01-02")
	}
	if !isDate(on) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "on must be a date, as YYYY-MM-DD")
		return
	}
	// Validated BEFORE the read, so a nonsense parameter still costs one cheap
	// 400 rather than three queries. An ABSENT parameter is not an error — it
	// is the normal case now, and means "use whatever this athlete has stored".
	asked := r.URL.Query().Get("activity")
	if asked != "" && !Activity(asked).valid() {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"activity must be sedentary, light or active")
		return
	}

	in, err := h.repo.TargetInputs(r.Context(), userID, on)
	if err != nil {
		writeError(w, r, err)
		return
	}

	// The parameter wins, then the stored choice, then the default — and
	// `chosen` records which of those it was. See ResolveActivity.
	activity, chosen := ResolveActivity(asked, in.ActivityLevel)

	p := energy.Profile{
		WeightKG: in.WeightKG, HeightCM: in.HeightCM,
		DateOfBirth: in.DateOfBirth, Sex: in.Sex,
	}
	suggestion, missing := Suggest(in, activity,
		func() (float64, bool) { return energy.RestingPerDay(p) },
		string(energy.PrecisionOf(p)))

	if missing == nil {
		// An empty array, never null. Every list in this API is a list; a
		// client writing `body.missing.length` should not have to know which
		// endpoints hand back null instead.
		missing = []string{}
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{
		"suggestion": suggestion,
		"missing":    missing,
		"activities": Activities,
		// The level this derivation actually ran at, and whether the athlete
		// chose it.
		//
		// **Top level rather than inside `suggestion`, and that placement is
		// the point.** `basis.activity` already carries it, but `basis` is null
		// for an incomplete profile — and an athlete who cannot be given a
		// number yet still has an activity level to display and change. Reading
		// it off the basis would leave the pills unrenderable in exactly the
		// state where the rest of the screen is asking them to go and fix
		// something.
		//
		// It also makes the two halves inseparable: the pill and the number now
		// come out of ONE response, so they cannot disagree the way they did
		// when each client tracked the level in its own component state.
		"activity":        activity,
		"activity_chosen": chosen,
	})
}
