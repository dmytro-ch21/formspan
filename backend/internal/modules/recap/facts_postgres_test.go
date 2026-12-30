package recap

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
	"github.com/dmytro-ch21/vola/backend/internal/platform/database"
)

func TestFactsCountTheCallersRealLiftsAndAgreeWithHistory(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set, skipping Postgres integration test")
	}
	ctx := context.Background()
	pool, err := database.NewPool(ctx, url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatalf("%v\n%s", err, query)
		}
	}
	// Removes only what this test inserted.
	own := func(table, id, insert string) {
		t.Helper()
		var got string
		err := pool.QueryRow(ctx, insert+` ON CONFLICT (id) DO NOTHING RETURNING id`, id).Scan(&got)
		if errors.Is(err, pgx.ErrNoRows) {
			return
		}
		if err != nil {
			t.Fatalf("insert %s: %v", id, err)
		}
		t.Cleanup(func() {
			if _, err := pool.Exec(ctx, `DELETE FROM `+table+` WHERE id = $1`, id); err != nil {
				t.Errorf("remove %s: %v", id, err)
			}
		})
	}
	for _, id := range []string{"recap_fx_squat", "assisted-dip"} {
		own("exercises", id, `INSERT INTO exercises (id, name, sport, movement_pattern, load_type)
			VALUES ($1, $1, 'strength', 'squat', 'weight_reps')`)
	}
	own("exercises", "recap_fx_reps", `INSERT INTO exercises (id, name, sport, movement_pattern, load_type)
		VALUES ($1, $1, 'strength', 'squat', 'reps')`)
	own("exercises", "recap_fx_db", `INSERT INTO exercises (id, name, sport, movement_pattern, load_type, implements)
		VALUES ($1, $1, 'strength', 'squat', 'weight_reps', 2)`)
	for _, id := range []string{"recap_fx_armbar", "recap_fx_kimura"} {
		own("techniques", id, `INSERT INTO techniques (id, name, category, position)
			VALUES ($1, $1, 'submission', 'guard')`)
	}

	const me, other = "recap_facts_me", "recap_facts_other"
	clean := func() {
		for _, q := range []string{
			`DELETE FROM sessions WHERE user_id LIKE 'recap\_facts\_%'`,
			`DELETE FROM bjj_promotions WHERE user_id LIKE 'recap\_facts\_%'`,
		} {
			if _, err := pool.Exec(ctx, q); err != nil {
				t.Errorf("cleanup: %v", err)
			}
		}
	}
	clean()
	t.Cleanup(clean) // registered last, so it runs before the library rows go

	from := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(1, 0, 0)
	n := 0
	add := func(user, sport string, start time.Time, ended bool) string {
		t.Helper()
		n++
		id := fmt.Sprintf("recap_facts_s%02d", n)
		var end *time.Time
		if ended {
			e := start.Add(time.Hour)
			end = &e
		}
		exec(`INSERT INTO sessions (id, user_id, sport, name, started_at, ended_at)
			VALUES ($1, $2, $3, 'Recap fixture', $4, $5)`, id, user, sport, start, end)
		return id
	}
	pos := 0
	set := func(sid, user, exercise, kind string, reps, assisted int, kg float64, done bool) {
		t.Helper()
		pos++
		exec(`INSERT INTO session_sets (session_id, user_id, exercise_id, position, set_type, reps, assisted_reps, weight_kg, completed)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, sid, user, exercise, pos, kind, reps, assisted, kg, done)
	}
	tag := func(sid, user, technique, event string, count int) {
		t.Helper()
		exec(`INSERT INTO bjj_session_tags (session_id, user_id, category, event, position, technique_id, count)
			VALUES ($1, $2, 'submission', $3, 'guard', $4, $5)`, sid, user, event, technique, count)
	}

	day := time.Date(2025, 3, 3, 18, 0, 0, 0, time.UTC)
	mine := add(me, "strength", day, true)
	set(mine, me, "recap_fx_squat", "working", 5, 0, 100, true)
	set(mine, me, "recap_fx_db", "working", 10, 0, 20, true) // two dumbbells
	set(mine, me, "recap_fx_squat", "warmup", 5, 0, 140, true)
	set(mine, me, "recap_fx_squat", "working", 3, 3, 150, true)  // every rep assisted
	set(mine, me, "recap_fx_squat", "working", 3, 0, 160, false) // never done
	set(mine, me, "assisted-dip", "working", 8, 0, 40, true)     // the weight is help
	unended := add(me, "strength", day.AddDate(0, 0, 1), false)
	set(unended, me, "recap_fx_squat", "working", 5, 0, 170, true)
	early := add(me, "strength", from.Add(-time.Hour), true)
	set(early, me, "recap_fx_squat", "working", 5, 0, 180, true)
	theirs := add(other, "strength", day, true)
	set(theirs, other, "recap_fx_squat", "working", 5, 0, 190, true)

	mat := add(me, "bjj", day.AddDate(0, 0, 2), true)
	tag(mat, me, "recap_fx_armbar", "scored", 2)
	tag(mat, me, "recap_fx_kimura", "scored", 1)
	tag(mat, me, "recap_fx_kimura", "drilled", 9) // worked on, not landed
	again := add(me, "bjj", day.AddDate(0, 0, 3), true)
	tag(again, me, "recap_fx_armbar", "scored", 3)
	tag(add(other, "bjj", day, true), other, "recap_fx_kimura", "scored", 20)

	set(mine, me, "recap_fx_reps", "working", 8, 0, 25, true) // counted by reps, not a lift
	odd := add(me, "running", day.AddDate(0, 0, 4), true)
	set(odd, me, "recap_fx_squat", "working", 1, 0, 200, true) // not a strength session
	// Two either side of the year's first day.
	exec(`INSERT INTO bjj_promotions (user_id, belt, promoted_on) VALUES
		('recap_facts_before', 'blue', '2024-12-31'), ('recap_facts_first', 'blue', '2025-01-01')`)
	exec(`INSERT INTO bjj_promotions (user_id, belt, stripes, promoted_on) VALUES
		($1, 'white', 4, '2025-02-01'), ($1, 'blue', 0, '2025-12-31'),
		($1, 'purple', 0, '2026-01-01'), ($2, 'black', 0, '2025-06-01')`, me, other)

	repo := NewPostgresRepository(pool)
	got, err := repo.Facts(ctx, me, 2025, from, to)
	if err != nil {
		t.Fatal(err)
	}

	history := func(sport string) session.HistoryTotals {
		t.Helper()
		h, err := session.NewPostgresRepository(pool).History(ctx, me,
			session.HistoryFilter{Sport: sport, TZ: "UTC", From: from, To: to})
		if err != nil {
			t.Fatal(err)
		}
		return h.Totals
	}
	// History also counts the unfinished session's sets; take it out of the
	// comparison, since the recap is of finished sessions only.
	exec(`DELETE FROM sessions WHERE id = $1`, unended)
	if want := history("strength").TonnageKg; math.Abs(got.TonnageKg-want) > 0.001 || want == 0 {
		t.Errorf("tonnage = %v, History says %v", got.TonnageKg, want)
	}
	sessions, err := repo.EndedSessions(ctx, me, from, to)
	if err != nil {
		t.Fatal(err)
	}
	var onMat time.Duration
	for _, s := range sessions {
		if s.Sport == "bjj" {
			onMat += s.duration()
		}
	}
	if want := history("bjj").DurationSeconds; int(onMat.Seconds()) != want {
		t.Errorf("mat time = %v, History says %ds", onMat, want)
	}

	lifts := map[string]float64{}
	for _, l := range got.Lifts {
		lifts[l.ExerciseID] = l.Kg
		if l.SessionID != mine {
			t.Errorf("lift from %s, want only %s", l.SessionID, mine)
		}
	}
	if len(lifts) != 2 || lifts["recap_fx_squat"] != 100 || lifts["recap_fx_db"] != 20 {
		t.Errorf("lifts = %v", lifts)
	}
	if got.TopTechnique == nil || *got.TopTechnique != (Game{Technique: "recap_fx_armbar", Landed: 5, Sessions: 2}) {
		t.Errorf("technique = %+v", got.TopTechnique)
	}
	if got.Promotion == nil || *got.Promotion != (Promotion{Belt: "blue", PromotedOn: "2025-12-31"}) {
		t.Errorf("promotion = %+v", got.Promotion)
	}

	for user, want := range map[string]bool{"recap_facts_before": false, "recap_facts_first": true} {
		f, err := repo.Facts(ctx, user, 2025, from, to)
		if err != nil || (f.Promotion != nil) != want {
			t.Errorf("%s: %+v, %v", user, f.Promotion, err)
		}
	}

	none, err := repo.Facts(ctx, "recap_facts_nobody", 2025, from, to)
	if err != nil || none.TonnageKg != 0 || none.Lifts != nil && len(none.Lifts) != 0 ||
		none.TopTechnique != nil || none.Promotion != nil {
		t.Errorf("nobody: %+v, %v", none, err)
	}
}
