package account

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dmytro-ch21/vola/backend/internal/platform/database"
)

// a is the athlete deleting, b their friend, c somebody b also knows.
const a, b, c = "acct_it_a", "acct_it_b", "acct_it_c"

// seedOwn puts a row in every person column for athlete {u}.
var seedOwn = []string{
	`INSERT INTO profiles (user_id, username) VALUES ('{u}', '{u}')`,
	`INSERT INTO profile_modules (user_id, module_key, enabled) VALUES ('{u}', 'bjj', true)`,
	`INSERT INTO profile_page_settings (user_id) VALUES ('{u}')`,
	`INSERT INTO workouts (id, owner_user_id, name, sport, visibility, source) VALUES ('{u}_w', '{u}', 'w', 'strength', 'public', 'user')`,
	`INSERT INTO workout_items (workout_id, exercise_id, position) VALUES ('{u}_w', 'acct_fx_ex', 0)`,
	`INSERT INTO sessions (id, user_id, sport, name, started_at, workout_id) VALUES ('{u}_s', '{u}', 'strength', 's', now(), '{u}_w')`,
	`INSERT INTO session_sets (session_id, exercise_id, position, user_id, reps) VALUES ('{u}_s', 'acct_fx_ex', 0, '{u}', 5)`,
	`INSERT INTO session_metrics (session_id, user_id, hr_source, rule_version, hr_window_start, hr_window_end) VALUES ('{u}_s', '{u}', 'none', 1, now(), now())`,
	`INSERT INTO running_session_detail (session_id, user_id, source) VALUES ('{u}_s', '{u}', 'manual')`,
	`INSERT INTO session_progression_decisions (user_id, exercise_id, engine, ruleset_version, output_code, evidence_session_id, workout_id) VALUES ('{u}', 'acct_fx_ex', 'progress_v1', '1', 'x', '{u}_s', '{u}_w')`,
	`INSERT INTO bjj_session_details (session_id, user_id, kind) VALUES ('{u}_s', '{u}', 'class')`,
	`INSERT INTO bjj_session_tags (session_id, user_id, category, event, technique_id) VALUES ('{u}_s', '{u}', 'submission', 'hit', 'acct_fx_tech')`,
	`INSERT INTO class_plans (owner_user_id, name) VALUES ('{u}', 'plan')`,
	`INSERT INTO plans (id, user_id, day, sport, workout_id) VALUES ('{u}_p', '{u}', current_date, 'strength', '{u}_w')`,
	`INSERT INTO curricula (id, owner_user_id, name, visibility, source) VALUES ('{u}_cur', '{u}', 'c', 'public', 'user')`,
	`INSERT INTO curriculum_items (curriculum_id, sort_order, technique_id) VALUES ('{u}_cur', 0, 'acct_fx_tech')`,
	`INSERT INTO curriculum_enrollments (user_id, curriculum_id) VALUES ('{u}', '{u}_cur')`,
	`INSERT INTO curriculum_items (curriculum_id, sort_order, kind, title) VALUES ('{u}_cur', 1, 'concept', 'frames')`,
	`INSERT INTO curriculum_item_reads (user_id, curriculum_item_id) SELECT '{u}', id FROM curriculum_items WHERE curriculum_id = '{u}_cur' AND kind = 'concept'`,
	`INSERT INTO bjj_focus (user_id, technique_id, position) VALUES ('{u}', 'acct_fx_tech', 0)`,
	`INSERT INTO bjj_focus_sources (user_id, technique_id, curriculum_id) VALUES ('{u}', 'acct_fx_tech', '{u}_cur')`,
	`INSERT INTO bjj_promotions (user_id, belt) VALUES ('{u}', 'white')`,
	`INSERT INTO bjj_reflection_drafts (user_id, succeeded) VALUES ('{u}', true)`,
	`INSERT INTO bjj_sequences (name, owner_user_id, source) VALUES ('seq', '{u}', 'user')`,
	`INSERT INTO body_checkins (user_id, measured_on, weight_kg) VALUES ('{u}', '2026-03-04', 80)`,
	`INSERT INTO body_phases (id, user_id, kind, started_on) VALUES (gen_random_uuid(), '{u}', 'cut', current_date)`,
	`INSERT INTO biometric_samples (id, user_id, metric_type, source, source_platform, value, unit, measured_at) VALUES ('{u}_bio', '{u}', 'heart_rate', 'apple_health', 'ios', 60, 'bpm', now())`,
	`INSERT INTO contests (user_id, sport, name) VALUES ('{u}', 'bjj', 'open')`,
	`INSERT INTO contest_matches (contest_id, user_id, position, result) SELECT id, '{u}', 1, 'win' FROM contests WHERE user_id = '{u}'`,
	`INSERT INTO daily_trackers (id, user_id, name, color_key, increment) VALUES ('{u}_t', '{u}', 'water', 'blue', 1)`,
	`INSERT INTO tracker_entries (id, tracker_id, user_id, logged_on, logged_at, amount) VALUES ('{u}_te', '{u}_t', '{u}', current_date, now(), 1)`,
	`INSERT INTO nutrition_foods (id, user_id, kind, name, serving_label, kcal, protein_g, carb_g, fat_g) VALUES (gen_random_uuid(), '{u}', 'food', 'rice', '1', 1, 1, 1, 1)`,
	`INSERT INTO nutrition_entries (id, user_id, eaten_on, meal, name, servings, serving_label, kcal, protein_g, carb_g, fat_g) VALUES (gen_random_uuid(), '{u}', current_date, 'lunch', 'rice', 1, '1', 1, 1, 1, 1)`,
	`INSERT INTO nutrition_targets (user_id, effective_on, kcal, protein_g, carb_g, fat_g, source) VALUES ('{u}', current_date, 2000, 100, 100, 50, 'manual')`,
	`INSERT INTO nutrition_estimates (user_id, source, succeeded) VALUES ('{u}', 'text', true)`,
	`INSERT INTO training_themes (user_id, week_start, title) VALUES ('{u}', '2026-03-02', 't')`,
	`INSERT INTO activities (id, user_id, kind, occurred_at, request_id, trace_id) VALUES ('{u}_act', '{u}', 'x', now(), 'r', 't')`,
	`INSERT INTO day_narration_generations (user_id, succeeded) VALUES ('{u}', true)`,
	`INSERT INTO exercise_identifications (user_id, succeeded) VALUES ('{u}', true)`,
	`INSERT INTO exercise_unit_prefs (user_id, exercise_id, unit_system) VALUES ('{u}', 'acct_fx_ex', 'metric')`,
	`INSERT INTO pinned_exercises (user_id, exercise_id, position) VALUES ('{u}', 'acct_fx_ex', 0)`,
	`INSERT INTO health_events (source, kind, user_id) VALUES ('client', 'client_error', '{u}')`,
	`INSERT INTO exercise_revisions (exercise_id, revision, actor, action, payload) SELECT 'acct_fx_ex', coalesce(max(revision), 0) + 1, '{u}', 'update', '{}' FROM exercise_revisions WHERE exercise_id = 'acct_fx_ex'`,
	`INSERT INTO technique_revisions (technique_id, revision, actor, action, payload) SELECT 'acct_fx_tech', coalesce(max(revision), 0) + 1, '{u}', 'update', '{}' FROM technique_revisions WHERE technique_id = 'acct_fx_tech'`,
}

// seedBetween ties two athletes together: {u} requested the friendship, sent a
// share, and {o} holds a food {u} sent.
var seedBetween = []string{
	`INSERT INTO friendships (user_a, user_b, requested_by, status, accepted_at) VALUES ('{u}', '{o}', '{u}', 'accepted', now())`,
	`INSERT INTO shares (resource_type, resource_id, resource_label, from_user_id, to_user_id) VALUES ('workout', '{u}_w', 'w', '{u}', '{o}')`,
	`INSERT INTO shares (resource_type, resource_id, resource_label, from_user_id, to_user_id) VALUES ('workout', '{o}_w_{u}', 'w', '{o}', '{u}')`,
	`INSERT INTO nutrition_foods (id, user_id, kind, name, serving_label, kcal, protein_g, carb_g, fat_g, shared_by_user_id, shared_at) VALUES (gen_random_uuid(), '{o}', 'food', 'from {u}', '1', 1, 1, 1, 1, '{u}', now())`,
	`INSERT INTO workouts (id, owner_user_id, name, sport, visibility, shared_by_user_id, shared_at) VALUES ('{o}_got_{u}', '{o}', 'from {u}', 'strength', 'private', '{u}', now())`,
}

func openDB(t *testing.T) (*PostgresRepository, *pgxpool.Pool) {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set, skipping Postgres integration test")
	}
	pool, err := database.NewPool(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	repo := NewPostgresRepository(pool)
	clean := func() {
		for _, u := range []string{a, b, c} {
			for _, e := range erasures {
				if _, err := pool.Exec(context.Background(), e.sql, u); err != nil {
					t.Errorf("cleanup %v: %v", e.covers, err)
				}
			}
		}
		exec(t, pool, `DELETE FROM account_deletions WHERE user_id LIKE 'acct_it_%'`)
		exec(t, pool, `DELETE FROM nutrition_foods WHERE shared_by_user_id = 'deleted' AND user_id LIKE 'acct_it_%'`)
		exec(t, pool, `DELETE FROM exercise_revisions WHERE exercise_id = 'acct_fx_ex'`)
		exec(t, pool, `DELETE FROM technique_revisions WHERE technique_id = 'acct_fx_tech'`)
		exec(t, pool, `DELETE FROM exercises WHERE id = 'acct_fx_ex'`)
		exec(t, pool, `DELETE FROM techniques WHERE id IN ('acct_fx_tech', 'acct_fx_tech2')`)
	}
	clean()
	t.Cleanup(clean)
	exec(t, pool, `INSERT INTO exercises (id, name, sport, movement_pattern, load_type) VALUES ('acct_fx_ex', 'acct fx', 'strength', 'squat', 'weight_reps')`)
	exec(t, pool, `INSERT INTO techniques (id, name, category, position) VALUES ('acct_fx_tech', 'acct fx', 'submission', 'mount'), ('acct_fx_tech2', 'acct fx 2', 'submission', 'mount')`)
	return repo, pool
}

func exec(t *testing.T, pool *pgxpool.Pool, sql string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func seed(t *testing.T, pool *pgxpool.Pool, statements []string, u, o string) {
	t.Helper()
	r := strings.NewReplacer("{u}", u, "{o}", o)
	for _, s := range statements {
		exec(t, pool, r.Replace(s))
	}
}

// counts maps each person column to the number of rows naming u.
func counts(t *testing.T, pool *pgxpool.Pool, u string) map[string]int {
	t.Helper()
	out := map[string]int{}
	for _, e := range erasures {
		for _, col := range e.covers {
			table, column, _ := strings.Cut(col, ".")
			var n int
			if err := pool.QueryRow(context.Background(),
				`SELECT count(*) FROM `+table+` WHERE `+column+` = $1`, u).Scan(&n); err != nil {
				t.Fatalf("count %s: %v", col, err)
			}
			out[col] = n
		}
	}
	return out
}

// makeDue asks for deletion with no grace left.
func makeDue(t *testing.T, repo *PostgresRepository, u string) {
	t.Helper()
	if _, err := repo.Request(context.Background(), u, -time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestEveryPersonColumnIsErased(t *testing.T) {
	_, pool := openDB(t)
	rows, err := pool.Query(context.Background(), `
		SELECT table_name || '.' || column_name FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name <> 'account_deletions'
		  AND (column_name ~ '(user_id|_by)$' OR column_name IN ('user_a', 'user_b', 'actor'))`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var schema []string
	for rows.Next() {
		var col string
		if err := rows.Scan(&col); err != nil {
			t.Fatal(err)
		}
		schema = append(schema, col)
	}
	var covered []string
	for _, e := range erasures {
		covered = append(covered, e.covers...)
	}
	for _, col := range schema {
		if !slices.Contains(covered, col) {
			t.Errorf("%s holds an athlete's id and account deletion does not clear it", col)
		}
	}
	for _, col := range covered {
		if !slices.Contains(schema, col) {
			t.Errorf("%s is erased but is not in the schema", col)
		}
	}
}

func TestEraseRemovesEverythingOfTheirsAndNothingElse(t *testing.T) {
	repo, pool := openDB(t)
	ctx := context.Background()
	for _, u := range []string{a, b} {
		seed(t, pool, seedOwn, u, "")
	}
	seed(t, pool, seedBetween, a, b)
	seed(t, pool, seedBetween, b, c)
	// b follows a's public curriculum and plans a's public workout.
	exec(t, pool, `INSERT INTO curriculum_enrollments (user_id, curriculum_id) VALUES ('acct_it_b', 'acct_it_a_cur')`)
	exec(t, pool, `INSERT INTO plans (id, user_id, day, sport, workout_id) VALUES ('acct_it_b_p2', 'acct_it_b', current_date, 'strength', 'acct_it_a_w')`)

	// A friendship is stored with the lower id first, so a needs one from each side.
	exec(t, pool, `INSERT INTO friendships (user_a, user_b, requested_by) VALUES ('acct_it_0', 'acct_it_a', 'acct_it_0')`)

	// b has a pin that only a's curriculum holds.
	exec(t, pool, `INSERT INTO bjj_focus (user_id, technique_id, position, origin) VALUES ('acct_it_b', 'acct_fx_tech2', 1, 'roadmap')`)
	exec(t, pool, `INSERT INTO bjj_focus_sources (user_id, technique_id, curriculum_id) VALUES ('acct_it_b', 'acct_fx_tech2', 'acct_it_a_cur')`)

	before := counts(t, pool, a)
	for col, n := range before {
		if n == 0 {
			t.Fatalf("no fixture row for %s, so erasing it proves nothing", col)
		}
	}
	friendBefore := counts(t, pool, b)

	// Asked and thought better of: nothing moves.
	if _, err := repo.Request(ctx, a, Grace); err != nil {
		t.Fatal(err)
	}
	if err := repo.Erase(ctx, a, nil); !errors.Is(err, ErrNotDue) {
		t.Fatalf("erase inside the grace period = %v", err)
	}
	if err := repo.Cancel(ctx, a); err != nil {
		t.Fatal(err)
	}
	if err := repo.Erase(ctx, a, nil); !errors.Is(err, ErrNotDue) {
		t.Fatalf("erase after cancelling = %v", err)
	}
	for col, n := range counts(t, pool, a) {
		if n != before[col] {
			t.Fatalf("%s changed without a due request: %d -> %d", col, before[col], n)
		}
	}

	makeDue(t, repo, a)
	// Past the date there is no going back, even before the erase has run.
	if err := repo.Cancel(ctx, a); !errors.Is(err, ErrTooLate) {
		t.Fatalf("cancel after the date = %v", err)
	}
	var deleted []string
	if err := repo.Erase(ctx, a, func(_ context.Context, key string) error {
		deleted = append(deleted, key)
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	for col, n := range counts(t, pool, a) {
		if n != 0 {
			t.Errorf("%s: %d rows still name the deleted athlete", col, n)
		}
	}
	// What b loses is only what joined them to a.
	lost := map[string]int{
		"curriculum_enrollments.user_id": 1,
		"friendships.user_b":             1,
		"shares.from_user_id":            1,
		"shares.to_user_id":              1,
		"bjj_focus_sources.user_id":      1,
	}
	for col, n := range counts(t, pool, b) {
		if want := friendBefore[col] - lost[col]; n != want {
			t.Errorf("friend's %s = %d, want %d", col, n, want)
		}
	}
	var sender string
	if err := pool.QueryRow(ctx, `SELECT shared_by_user_id FROM nutrition_foods WHERE user_id = $1 AND name = $2`,
		b, "from "+a).Scan(&sender); err != nil || sender != DeletedUser {
		t.Errorf("friend's copy: sender %q, err %v; want it kept and anonymous", sender, err)
	}
	if err := pool.QueryRow(ctx, `SELECT shared_by_user_id FROM workouts WHERE id = $1`, b+"_got_"+a).
		Scan(&sender); err != nil || sender != DeletedUser {
		t.Errorf("friend's workout: sender %q, err %v; want it kept and anonymous", sender, err)
	}
	var workout *string
	if err := pool.QueryRow(ctx, `SELECT workout_id FROM plans WHERE id = 'acct_it_b_p2'`).Scan(&workout); err != nil || workout != nil {
		t.Errorf("friend's plan: workout %v, err %v; want the plan kept without it", workout, err)
	}

	var origin string
	if err := pool.QueryRow(ctx, `SELECT origin FROM bjj_focus WHERE user_id = $1 AND technique_id = 'acct_fx_tech2'`, b).
		Scan(&origin); err != nil || origin != "unknown" {
		t.Errorf("friend's pin: origin %q, err %v; want it kept and no longer roadmap-held", origin, err)
	}

	var promotion string
	for _, k := range deleted {
		if strings.HasPrefix(k, "promotions/"+a+"/") {
			promotion = k
		}
	}
	for _, want := range []string{"checkins/" + a + "/2026-03-04.jpg", promotion} {
		if want == "" || !slices.Contains(deleted, want) {
			t.Errorf("stored files deleted: %v, missing %q", deleted, want)
		}
	}
	if len(deleted) != 3 || !strings.HasPrefix(deleted[0], "avatars/") {
		t.Errorf("stored files deleted: %v, want the avatar and one of each photo", deleted)
	}

	st, err := repo.Status(ctx, a)
	if err != nil || !st.Erased {
		t.Fatalf("status = %+v, %v; want erased", st, err)
	}
	if err := repo.Cancel(ctx, a); !errors.Is(err, ErrTooLate) {
		t.Fatalf("cancel after erase = %v", err)
	}
	// Repeating it is harmless: the worker does so until the sign-in is gone.
	if err := repo.Erase(ctx, a, nil); err != nil {
		t.Fatalf("second erase: %v", err)
	}
	forget := func(want bool, when string) {
		t.Helper()
		closed, err := repo.Forget(ctx, a)
		if err != nil || closed != want {
			t.Fatalf("forget %s = %v, %v; want %v", when, closed, err, want)
		}
	}
	forget(false, "while the sign-in exists")
	if err := repo.MarkSignInRemoved(ctx, a); err != nil {
		t.Fatal(err)
	}
	forget(false, "while a token could still be valid")
	due, err := repo.Due(ctx, 100)
	if err != nil || !slices.Contains(due, DueAccount{a, true}) {
		t.Fatalf("due = %v, %v; want the sign-in recorded as removed", due, err)
	}
	exec(t, pool, `UPDATE account_deletions SET signin_removed_at = now() - interval '23 hours' WHERE user_id = 'acct_it_a'`)
	forget(false, "inside a day")
	exec(t, pool, `UPDATE account_deletions SET signin_removed_at = now() - interval '25 hours' WHERE user_id = 'acct_it_a'`)
	forget(true, "afterwards")
	if st, _ = repo.Status(ctx, a); st.Pending {
		t.Fatalf("status after forget = %+v", st)
	}
}

func TestNothingIsErasedBeforeItIsDueOrAfterCancelling(t *testing.T) {
	repo, pool := openDB(t)
	ctx := context.Background()
	seed(t, pool, seedOwn, a, "")
	before := counts(t, pool, a)["sessions.user_id"]

	first, err := repo.Request(ctx, a, Grace)
	if err != nil || !first.Pending || first.Erased {
		t.Fatalf("request = %+v, %v", first, err)
	}
	if d := time.Until(*first.DueAt); d < Grace-time.Minute || d > Grace+time.Minute {
		t.Fatalf("due in %v, want %v", d, Grace)
	}
	again, err := repo.Request(ctx, a, time.Hour)
	if err != nil || !again.DueAt.Equal(*first.DueAt) {
		t.Fatalf("asking again moved the date: %v -> %v, %v", first.DueAt, again.DueAt, err)
	}
	if ids := dueIDs(t, repo); slices.Contains(ids, a) {
		t.Fatalf("due = %v", ids)
	}
	if err := repo.Erase(ctx, a, nil); !errors.Is(err, ErrNotDue) {
		t.Fatalf("erase inside the grace period = %v", err)
	}
	if closed, err := repo.Forget(ctx, a); err != nil || closed {
		t.Fatalf("forget = %v, %v", closed, err)
	}
	if st, _ := repo.Status(ctx, a); !st.Pending {
		t.Fatal("forget dropped a request whose data is still there")
	}
	if err := repo.Cancel(ctx, a); err != nil {
		t.Fatal(err)
	}
	if st, _ := repo.Status(ctx, a); st.Pending {
		t.Fatalf("status after cancel = %+v", st)
	}
	if err := repo.Erase(ctx, a, nil); !errors.Is(err, ErrNotDue) {
		t.Fatalf("erase after cancel = %v", err)
	}
	if got := counts(t, pool, a)["sessions.user_id"]; got != before || got == 0 {
		t.Fatalf("sessions = %d, want %d", got, before)
	}
}

func TestAFileThatCannotBeDeletedKeepsTheData(t *testing.T) {
	repo, pool := openDB(t)
	ctx := context.Background()
	seed(t, pool, seedOwn, a, "")
	makeDue(t, repo, a)
	boom := errors.New("storage down")
	if err := repo.Erase(ctx, a, func(context.Context, string) error { return boom }); !errors.Is(err, boom) {
		t.Fatalf("erase = %v", err)
	}
	if counts(t, pool, a)["body_checkins.user_id"] == 0 {
		t.Fatal("the rows naming the files were lost with the files still stored")
	}
	if st, _ := repo.Status(ctx, a); st.Erased {
		t.Fatal("marked erased")
	}
}

func TestDueTriesTheLeastRecentlyTriedFirst(t *testing.T) {
	repo, _ := openDB(t)
	ctx := context.Background()
	makeDue(t, repo, a)
	makeDue(t, repo, b)
	if err := repo.Erase(ctx, a, nil); err != nil {
		t.Fatal(err)
	}
	ids := dueIDs(t, repo)
	if slices.Index(ids, b) > slices.Index(ids, a) || !slices.Contains(ids, b) {
		t.Fatalf("due = %v; want %s before %s", ids, b, a)
	}
}

func dueIDs(t *testing.T, repo *PostgresRepository) []string {
	t.Helper()
	due, err := repo.Due(context.Background(), 100)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, d := range due {
		ids = append(ids, d.UserID)
	}
	return ids
}

func TestAnotherInstanceMidEraseIsSkippedNotWaitedFor(t *testing.T) {
	repo, pool := openDB(t)
	makeDue(t, repo, a)
	tx, err := pool.Begin(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if _, err := tx.Exec(context.Background(), `SELECT 1 FROM account_deletions WHERE user_id = $1 FOR UPDATE`, a); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := repo.Erase(ctx, a, nil); !errors.Is(err, ErrNotDue) {
		t.Fatalf("erase while another holds it = %v, want it skipped", err)
	}
}

func TestStoredFilesWithNoStorageConfiguredKeepTheData(t *testing.T) {
	repo, pool := openDB(t)
	ctx := context.Background()
	for _, statement := range []string{
		`UPDATE profiles SET has_avatar = true WHERE user_id = 'acct_it_a'`,
		`UPDATE body_checkins SET photo_key = 'k' WHERE user_id = 'acct_it_a'`,
		`UPDATE bjj_promotions SET photo_key = 'k' WHERE user_id = 'acct_it_a'`,
	} {
		seed(t, pool, seedOwn, a, "")
		exec(t, pool, statement)
		makeDue(t, repo, a)
		if err := repo.Erase(ctx, a, nil); err == nil {
			t.Errorf("%s: erased with a stored file and nowhere to delete it from", statement)
		}
		if counts(t, pool, a)["body_checkins.user_id"] == 0 {
			t.Errorf("%s: rows lost", statement)
		}
		if err := repo.Erase(ctx, a, func(context.Context, string) error { return nil }); err != nil {
			t.Fatal(err)
		}
		exec(t, pool, `DELETE FROM account_deletions WHERE user_id = 'acct_it_a'`)
		exec(t, pool, `DELETE FROM nutrition_foods WHERE shared_by_user_id = 'deleted'`)
		exec(t, pool, `DELETE FROM exercise_revisions WHERE exercise_id = 'acct_fx_ex'`)
		exec(t, pool, `DELETE FROM technique_revisions WHERE technique_id = 'acct_fx_tech'`)
	}
}
