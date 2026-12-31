package athletepage

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dmytro-ch21/vola/backend/internal/modules/accomplishment"
	"github.com/dmytro-ch21/vola/backend/internal/modules/bjj"
	"github.com/dmytro-ch21/vola/backend/internal/modules/featureflag"
	"github.com/dmytro-ch21/vola/backend/internal/modules/feed"
	"github.com/dmytro-ch21/vola/backend/internal/modules/friend"
	"github.com/dmytro-ch21/vola/backend/internal/modules/nutrition"
	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

const (
	owner    = "page_it_owner"
	pal      = "page_it_friend"
	stranger = "page_it_stranger"
	exercise = "page_it_press"

	recipeID   = "11111111-1111-4111-8111-111111111111"
	receivedID = "22222222-2222-4222-8222-222222222222"
)

type harness struct {
	pool    *pgxpool.Pool
	friends *friend.PostgresRepository
	mux     *http.ServeMux
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	clean := func() {
		for _, q := range []string{
			`DELETE FROM session_sets WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM sessions WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM friendships WHERE user_a LIKE 'page_it_%' OR user_b LIKE 'page_it_%'`,
			`DELETE FROM profile_page_settings WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM body_checkins WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM bjj_promotions WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM account_deletions WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM profiles WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM workouts WHERE owner_user_id LIKE 'page_it_%'`,
			`DELETE FROM nutrition_foods WHERE user_id LIKE 'page_it_%'`,
			`DELETE FROM exercises WHERE id = 'page_it_press'`,
			`UPDATE feature_flags SET enabled = FALSE WHERE key = 'profile_pages'`,
		} {
			if _, err := pool.Exec(context.Background(), q); err != nil {
				t.Fatalf("clean: %v", err)
			}
		}
	}
	clean()
	t.Cleanup(clean)

	friends := friend.NewPostgresRepository(pool)
	h := NewHandler(NewPostgresRepository(pool), Sources{
		Friends:         friends,
		Flags:           featureflag.NewPostgresRepository(pool),
		Promotions:      bjj.NewPostgresRepository(pool),
		Accomplishments: accomplishment.NewPostgresRepository(pool),
		Training:        feed.NewPostgresRepository(pool, friends),
		Lifts:           session.NewPostgresRepository(pool),
		Programs:        workout.NewPostgresRepository(pool),
		Recipes:         nutrition.NewPostgresRepository(pool),
	}, nil)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/users/{username}/page", h.Get)
	mux.HandleFunc("GET /v1/users/{username}/programs/{id}", h.Program)
	mux.HandleFunc("POST /v1/users/{username}/programs/{id}/copy", h.CopyProgram)
	mux.HandleFunc("GET /v1/users/{username}/recipes/{id}", h.Recipe)
	mux.HandleFunc("POST /v1/users/{username}/recipes/{id}/copy", h.CopyRecipe)
	mux.HandleFunc("GET /v1/profile/page-settings", h.GetSettings)
	mux.HandleFunc("PUT /v1/profile/page-settings", h.PutSettings)

	x := &harness{pool: pool, friends: friends, mux: mux}
	x.exec(t, `INSERT INTO profiles (user_id, username, display_name) VALUES
		($1, 'pageowner', 'Owner'), ($2, 'pagefriend', 'Friend'), ($3, 'pagestranger', 'Stranger')`,
		owner, pal, stranger)
	x.exec(t, `INSERT INTO exercises (id, name, sport, movement_pattern, load_type, status, load_mode, implements)
		VALUES ($1, 'Page Press', 'strength', 'push', 'weight_reps', 'published', 'total', 1)`, exercise)
	x.exec(t, `INSERT INTO sessions (id, user_id, sport, name, notes, started_at, ended_at)
		VALUES ('page_it_session', $1, 'strength', 'Push day', 'secret note',
		        now() - interval '2 hours', now() - interval '1 hour')`, owner)
	x.exec(t, `INSERT INTO session_sets (session_id, user_id, exercise_id, position, reps, weight_kg, rir, completed)
		VALUES ('page_it_session', $1, $2, 1, 5, 100, 1, true)`, owner, exercise)
	x.exec(t, `INSERT INTO body_checkins (user_id, measured_on, weight_kg) VALUES ($1, CURRENT_DATE, 82.5)`, owner)
	x.exec(t, `INSERT INTO bjj_promotions (user_id, belt, stripes, degree, promoted_on) VALUES ($1, 'blue', 2, 0, '2026-03-01')`, owner)
	// A workout still in progress, holding a heavier lift than any finished one.
	x.exec(t, `INSERT INTO sessions (id, user_id, sport, name, started_at)
		VALUES ('page_it_live', $1, 'strength', 'Still lifting', now() - interval '5 minutes')`, owner)
	x.exec(t, `INSERT INTO session_sets (session_id, user_id, exercise_id, position, reps, weight_kg, completed)
		VALUES ('page_it_live', $1, $2, 1, 1, 140, true)`, owner, exercise)
	x.exec(t, `INSERT INTO workouts (id, owner_user_id, name, sport, visibility, notes)
		VALUES ('page_it_prog', $1, 'My push plan', 'strength', 'private', 'secret plan note')`, owner)
	x.exec(t, `INSERT INTO workout_items (workout_id, exercise_id, position, target_sets, target_reps, notes)
		VALUES ('page_it_prog', $1, 0, 3, 5, 'secret item note')`, exercise)
	x.exec(t, `INSERT INTO workouts (id, owner_user_id, name, sport, visibility)
		VALUES ('page_it_other', $1, 'Not theirs', 'strength', 'public')`, stranger)
	for _, f := range []struct{ id, name, from string }{
		{recipeID, "Overnight oats", ""}, {receivedID, "Someone else's soup", "page_it_stranger"},
	} {
		x.exec(t, `INSERT INTO nutrition_foods (id, user_id, kind, name, serving_label, kcal, protein_g, carb_g, fat_g,
			yield_servings, shared_by_user_id, shared_at)
			VALUES ($1, $2, 'recipe', $3, '1 bowl', 400, 30, 40, 10, 2, NULLIF($4, ''),
				CASE WHEN $4 = '' THEN NULL ELSE now() END)`, f.id, owner, f.name, f.from)
	}
	x.exec(t, `INSERT INTO nutrition_recipe_items (food_id, position, name, quantity, serving_label, kcal, protein_g, carb_g, fat_g)
		VALUES ($1, 0, 'Oats', 1, '50 g', 190, 6, 30, 4)`, recipeID)
	x.exec(t, `INSERT INTO profile_page_settings (user_id, programs, recipes) VALUES ($1, TRUE, TRUE)`, owner)
	x.exec(t, `UPDATE feature_flags SET enabled = TRUE WHERE key = 'profile_pages'`)
	return x
}

func (x *harness) exec(t *testing.T, q string, args ...any) {
	t.Helper()
	if _, err := x.pool.Exec(context.Background(), q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func (x *harness) befriend(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	if err := x.friends.Send(ctx, pal, "pageowner"); err != nil {
		t.Fatalf("send: %v", err)
	}
	if err := x.friends.Accept(ctx, owner, "pagefriend"); err != nil {
		t.Fatalf("accept: %v", err)
	}
}

func (x *harness) call(t *testing.T, as, method, path, body string) (int, string) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(auth.ContextWithClaims(req.Context(), &auth.Claims{UserID: as}))
	rec := httptest.NewRecorder()
	x.mux.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

// page returns the keys of the response, so a section can be checked as absent.
func (x *harness) page(t *testing.T, as string) (map[string]json.RawMessage, string) {
	t.Helper()
	code, body := x.call(t, as, "GET", "/v1/users/pageowner/page", "")
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var out map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out, body
}

var sections = []string{"belt", "badges", "records", "training", "weight", "programs", "recipes"}

func onlyHeader(t *testing.T, got map[string]json.RawMessage, who string) {
	t.Helper()
	for _, s := range sections {
		if _, there := got[s]; there {
			t.Errorf("%s was shown %s", who, s)
		}
	}
}

func TestOnlyAFriendSeesSections(t *testing.T) {
	x := newHarness(t)

	got, _ := x.page(t, stranger)
	onlyHeader(t, got, "a stranger")

	if err := x.friends.Send(context.Background(), pal, "pageowner"); err != nil {
		t.Fatal(err)
	}
	got, _ = x.page(t, pal)
	onlyHeader(t, got, "a pending request")

	if err := x.friends.Accept(context.Background(), owner, "pagefriend"); err != nil {
		t.Fatal(err)
	}
	got, body := x.page(t, pal)
	for _, s := range []string{"belt", "badges", "records", "training", "programs", "recipes"} {
		if _, there := got[s]; !there {
			t.Errorf("a friend was not shown %s: %s", s, body)
		}
	}
	if _, there := got["weight"]; there {
		t.Errorf("weight is shown without being switched on: %s", body)
	}
	for _, private := range []string{owner, "page_it_session", "secret note", `"rir"`, `"rpe"`, `"session_id"`,
		"estimated_1rm", "Still lifting", "140", "achieved_at"} {
		if strings.Contains(body, private) {
			t.Errorf("response carries %q: %s", private, body)
		}
	}
	for _, wanted := range []string{`"relation":"friend"`, `"belt":"blue"`, `"exercise_name":"Page Press"`, `"name":"Push day"`} {
		if !strings.Contains(body, wanted) {
			t.Errorf("response lacks %s: %s", wanted, body)
		}
	}

	if err := x.friends.Remove(context.Background(), owner, "pagefriend"); err != nil {
		t.Fatal(err)
	}
	got, _ = x.page(t, pal)
	onlyHeader(t, got, "an unfriended athlete")
}

func TestEverySwitchRemovesItsSection(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	for _, off := range sections {
		settings := map[string]bool{"belt": true, "badges": true, "records": true, "training": true, "weight": true,
			"programs": true, "recipes": true}
		settings[off] = false
		body, _ := json.Marshal(settings)
		if code, out := x.call(t, owner, "PUT", "/v1/profile/page-settings", string(body)); code != http.StatusOK {
			t.Fatalf("save: %d %s", code, out)
		}
		got, raw := x.page(t, pal)
		for _, s := range sections {
			if _, there := got[s]; there == (s == off) {
				t.Errorf("with %s off, %s present = %v: %s", off, s, there, raw)
			}
		}
		// The owner previews what friends see.
		mine, _ := x.page(t, owner)
		if _, there := mine[off]; there {
			t.Errorf("the owner's preview still shows %s", off)
		}
	}
}

func TestSettingsNeedEverySwitch(t *testing.T) {
	x := newHarness(t)
	_, fresh := x.call(t, stranger, "GET", "/v1/profile/page-settings", "")
	if strings.TrimSpace(fresh) != `{"belt":true,"badges":true,"records":true,"training":true,"weight":false,"programs":true,"recipes":true,"confirmed":false}` {
		t.Errorf("defaults: %s", fresh)
	}
	_, body := x.call(t, owner, "GET", "/v1/profile/page-settings", "")
	if strings.TrimSpace(body) != `{"belt":true,"badges":true,"records":true,"training":true,"weight":false,"programs":true,"recipes":true,"confirmed":true}` {
		t.Errorf("saved: %s", body)
	}
	code, _ := x.call(t, owner, "PUT", "/v1/profile/page-settings", `{"belt":true,"badges":true,"records":true,"training":true}`)
	if code != http.StatusBadRequest {
		t.Errorf("a missing switch: status %d", code)
	}
}

func TestNothingIsShownWhileTheFlagIsOff(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	x.exec(t, `UPDATE feature_flags SET enabled = FALSE WHERE key = 'profile_pages'`)
	got, _ := x.page(t, pal)
	onlyHeader(t, got, "a friend with the flag off")
}

func TestFriendsSeeNothingUntilTheAthleteConfirms(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	x.exec(t, `DELETE FROM profile_page_settings WHERE user_id = $1`, owner)
	got, _ := x.page(t, pal)
	onlyHeader(t, got, "a friend before the athlete confirmed")
	mine, raw := x.page(t, owner)
	if _, there := mine["records"]; !there {
		t.Errorf("the athlete's own preview is empty: %s", raw)
	}
}

func TestAFriendWaitingToBeDeletedSeesNothing(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	x.exec(t, `INSERT INTO account_deletions (user_id, due_at) VALUES ($1, now() + interval '30 days')`, pal)
	got, _ := x.page(t, pal)
	onlyHeader(t, got, "a friend who is leaving")
}

type wrongFriend struct{}

func (wrongFriend) FriendID(context.Context, string, string) (string, bool, error) {
	return "somebody_else", true, nil
}

func TestTheFriendMustBeThePageOwner(t *testing.T) {
	x := newHarness(t)
	h := NewHandler(NewPostgresRepository(x.pool), Sources{Friends: wrongFriend{}}, nil)
	x.mux = http.NewServeMux()
	x.mux.HandleFunc("GET /v1/users/{username}/page", h.Get)
	got, _ := x.page(t, pal)
	onlyHeader(t, got, "a friend of somebody else")
}

func TestAHandleNobodyCanHaveIsNotFound(t *testing.T) {
	x := newHarness(t)
	if code, body := x.call(t, pal, "GET", "/v1/users/%00/page", ""); code != http.StatusNotFound {
		t.Errorf("status %d: %s", code, body)
	}
}

func TestAnAccountWaitingToBeDeletedHasNoPage(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	x.exec(t, `INSERT INTO account_deletions (user_id, due_at) VALUES ($1, now() + interval '30 days')`, owner)
	if code, body := x.call(t, pal, "GET", "/v1/users/pageowner/page", ""); code != http.StatusNotFound {
		t.Errorf("status %d: %s", code, body)
	}
}

var opened = []string{
	"/v1/users/pageowner/programs/page_it_prog",
	"/v1/users/pageowner/recipes/" + recipeID,
}

// Opening and copying are under the page's own rule, and every refusal is the
// same 404.
func TestOnlyAShownFriendOpensOrCopies(t *testing.T) {
	x := newHarness(t)
	refused := func(why, as string) {
		t.Helper()
		for _, path := range opened {
			if code, body := x.call(t, as, "GET", path, ""); code != http.StatusNotFound {
				t.Errorf("%s opened %s: %d %s", why, path, code, body)
			}
			if code, body := x.call(t, as, "POST", path+"/copy", ""); code != http.StatusNotFound {
				t.Errorf("%s copied %s: %d %s", why, path, code, body)
			}
		}
	}
	refused("a stranger", stranger)
	x.befriend(t)
	x.exec(t, `UPDATE profile_page_settings SET programs = FALSE, recipes = FALSE WHERE user_id = $1`, owner)
	refused("a friend with the switches off", pal)
	x.exec(t, `DELETE FROM profile_page_settings WHERE user_id = $1`, owner)
	refused("a friend before the athlete saved", pal)
	x.exec(t, `INSERT INTO profile_page_settings (user_id, programs, recipes) VALUES ($1, TRUE, TRUE)`, owner)
	x.exec(t, `UPDATE feature_flags SET enabled = FALSE WHERE key = 'profile_pages'`)
	refused("a friend with the flag off", pal)
}

func TestAFriendOpensAndSavesACopyWithoutTheNotes(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	_, page := x.page(t, pal)
	for _, wanted := range []string{"My push plan", "Overnight oats"} {
		if !strings.Contains(page, wanted) {
			t.Errorf("the page lacks %q: %s", wanted, page)
		}
	}
	for _, private := range []string{"Not theirs", "Someone else", "secret"} {
		if strings.Contains(page, private) {
			t.Errorf("the page carries %q: %s", private, page)
		}
	}
	for _, path := range opened {
		code, body := x.call(t, pal, "GET", path, "")
		if code != http.StatusOK || strings.Contains(body, "secret") {
			t.Errorf("open %s: %d %s", path, code, body)
		}
		if code, body := x.call(t, pal, "POST", path+"/copy", ""); code != http.StatusCreated {
			t.Errorf("copy %s: %d %s", path, code, body)
		}
		if code, _ := x.call(t, owner, "POST", path+"/copy", ""); code != http.StatusBadRequest {
			t.Errorf("copying your own %s: %d", path, code)
		}
	}
	var workouts, noted, foods, items int
	if err := x.pool.QueryRow(context.Background(), `SELECT
		(SELECT count(*) FROM workouts WHERE owner_user_id = $1 AND name = 'My push plan' AND visibility = 'private'),
		(SELECT count(*) FROM workouts w JOIN workout_items i ON i.workout_id = w.id
		  WHERE w.owner_user_id = $1 AND (w.notes <> '' OR i.notes <> '')),
		(SELECT count(*) FROM nutrition_foods WHERE user_id = $1 AND name = 'Overnight oats' AND shared_by_user_id = $2),
		(SELECT count(*) FROM nutrition_recipe_items i JOIN nutrition_foods f ON f.id = i.food_id WHERE f.user_id = $1)`,
		pal, owner).Scan(&workouts, &noted, &foods, &items); err != nil {
		t.Fatal(err)
	}
	if workouts != 1 || noted != 0 || foods != 1 || items != 1 {
		t.Errorf("copies: workouts %d, with notes %d, recipes %d, ingredients %d", workouts, noted, foods, items)
	}
}

// An id that is not theirs to publish opens nothing, however it was found.
func TestOnlyTheirOwnCanBeOpened(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	for _, path := range []string{
		"/v1/users/pageowner/programs/page_it_other",
		"/v1/users/pageowner/recipes/" + receivedID,
		"/v1/users/pageowner/recipes/not-a-uuid",
	} {
		for _, call := range [][2]string{{"GET", path}, {"POST", path + "/copy"}} {
			if code, body := x.call(t, pal, call[0], call[1], ""); code != http.StatusNotFound {
				t.Errorf("%s %s: %d %s", call[0], call[1], code, body)
			}
		}
	}
}

// A build from before these switches saves five; that must not turn the new
// ones on, and must not turn them off once chosen.
func TestAnOlderClientDoesNotDecideTheNewSwitches(t *testing.T) {
	x := newHarness(t)
	old := `{"belt":true,"badges":true,"records":true,"training":true,"weight":false}`
	_, body := x.call(t, stranger, "PUT", "/v1/profile/page-settings", old)
	if !strings.Contains(body, `"programs":false,"recipes":false`) {
		t.Errorf("a first save turned them on: %s", body)
	}
	_, body = x.call(t, owner, "PUT", "/v1/profile/page-settings", old)
	if !strings.Contains(body, `"programs":true,"recipes":true`) {
		t.Errorf("a later save turned them off: %s", body)
	}
}

// A workout somebody sent them, and their own duplicate of it, are not theirs
// to publish.
func TestAReceivedProgramIsNotPublished(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	repo := workout.NewPostgresRepository(x.pool)
	ctx := context.Background()
	x.exec(t, `INSERT INTO workouts (id, owner_user_id, name, sport, visibility)
		VALUES ('page_it_sent', $1, 'Somebody elses plan', 'strength', 'private')`, stranger)
	tx, err := x.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	received, ok, err := repo.CopyTo(ctx, tx, "page_it_sent", stranger, owner)
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	duplicate, err := repo.Copy(ctx, owner, received)
	if err != nil {
		t.Fatal(err)
	}
	if _, page := x.page(t, pal); strings.Contains(page, "Somebody elses plan") {
		t.Errorf("the page lists a received program: %s", page)
	}
	for _, id := range []string{received, duplicate.ID} {
		path := "/v1/users/pageowner/programs/" + id
		if code, body := x.call(t, pal, "GET", path, ""); code != http.StatusNotFound {
			t.Errorf("opened it: %d %s", code, body)
		}
		if code, body := x.call(t, pal, "POST", path+"/copy", ""); code != http.StatusNotFound {
			t.Errorf("copied it: %d %s", code, body)
		}
	}
}

// Each switch hides its own section's items and nothing else.
func TestEachItemSwitchGatesOnlyItsOwnKind(t *testing.T) {
	x := newHarness(t)
	x.befriend(t)
	for hidden, set := range map[int]string{0: "programs = FALSE, recipes = TRUE", 1: "programs = TRUE, recipes = FALSE"} {
		x.exec(t, `UPDATE profile_page_settings SET `+set+` WHERE user_id = $1`, owner)
		for i, path := range opened {
			want, copied := http.StatusOK, http.StatusCreated
			if i == hidden {
				want, copied = http.StatusNotFound, http.StatusNotFound
			}
			if code, body := x.call(t, pal, "GET", path, ""); code != want {
				t.Errorf("%s: open %s = %d, want %d %s", set, path, code, want, body)
			}
			if code, body := x.call(t, pal, "POST", path+"/copy", ""); code != copied {
				t.Errorf("%s: copy %s = %d, want %d %s", set, path, code, copied, body)
			}
		}
	}
}
