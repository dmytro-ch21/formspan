package recap

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
	"github.com/dmytro-ch21/vola/backend/internal/platform/database"
)

// The badges as the endpoint builds them, from rows to the response.
func TestBadgesAreEarnedFromTheCallersRowsAndLeaveWithThem(t *testing.T) {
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
	own("exercises", "recap_bg_squat", `INSERT INTO exercises (id, name, sport, movement_pattern, load_type)
		VALUES ($1, $1, 'strength', 'squat', 'weight_reps')`)
	own("exercises", "assisted-dip", `INSERT INTO exercises (id, name, sport, movement_pattern, load_type)
		VALUES ($1, $1, 'strength', 'squat', 'weight_reps')`)
	for _, id := range []string{"recap_bg_armbar", "recap_bg_kimura", "recap_bg_triangle"} {
		own("techniques", id, `INSERT INTO techniques (id, name, category, position)
			VALUES ($1, $1, 'submission', 'guard')`)
	}
	clean := func() {
		for _, q := range []string{
			`DELETE FROM sessions WHERE user_id LIKE 'recap\_bg\_%'`,
			`DELETE FROM bjj_promotions WHERE user_id LIKE 'recap\_bg\_%'`,
		} {
			if _, err := pool.Exec(ctx, q); err != nil {
				t.Errorf("cleanup: %v", err)
			}
		}
	}
	clean()
	t.Cleanup(clean) // registered last, so it runs before the library rows go

	n := 0
	add := func(user, sport, intent string, at time.Time, ended bool) string {
		t.Helper()
		n++
		id := fmt.Sprintf("recap_bg_s%03d", n)
		var end *time.Time
		if ended {
			e := at.Add(time.Hour)
			end = &e
		}
		exec(`INSERT INTO sessions (id, user_id, sport, name, started_at, ended_at, intent)
			VALUES ($1, $2, $3, 'fixture', $4, $5, $6)`, id, user, sport, at, end, intent)
		return id
	}
	mat := func(user string, at time.Time, event, technique string) string {
		t.Helper()
		id := add(user, "bjj", "normal", at, true)
		exec(`INSERT INTO bjj_session_tags (session_id, user_id, category, event, position, technique_id)
			VALUES ($1, $2, 'submission', $3, 'guard', $4)`, id, user, event, technique)
		return id
	}
	bar := func(user, exercise string, at time.Time, kg float64, ended bool) string {
		t.Helper()
		id := add(user, "strength", "normal", at, ended)
		exec(`INSERT INTO session_sets (session_id, user_id, exercise_id, position, set_type, reps, weight_kg, completed)
			VALUES ($1, $2, $3, 1, 'working', 5, $4, true)`, id, user, exercise, kg)
		return id
	}

	repo := NewPostgresRepository(pool)
	from := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(1, 0, 0)
	of := func(user string) map[string]string {
		t.Helper()
		sessions, err := repo.EndedSessions(ctx, user, from, to)
		if err != nil {
			t.Fatal(err)
		}
		facts, err := repo.Facts(ctx, user, 2025, from, to)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		for _, b := range badges(2025, time.UTC, sessions, facts) {
			out[b.Kind] = b.SessionID
		}
		return out
	}
	remove := func(user, id string) {
		t.Helper()
		if err := session.NewPostgresRepository(pool).Delete(ctx, user, id); err != nil {
			t.Fatal(err)
		}
	}
	want := func(name string, got map[string]string, kind, id string) {
		t.Helper()
		if got[kind] != id {
			t.Errorf("%s: %s from %q, want %q (%v)", name, kind, got[kind], id, got)
		}
	}
	day := func(month time.Month, d int) time.Time {
		return time.Date(2025, month, d, 18, 0, 0, 0, time.UTC)
	}

	// All four, each then deleted out from under its badge. Someone else's
	// drilling, landings, belt and heavier squat are beside it throughout.
	const me, other = "recap_bg_me", "recap_bg_other"
	mat(other, time.Date(2024, 1, 8, 18, 0, 0, 0, time.UTC), "scored", "recap_bg_armbar")
	mat(other, day(1, 1), "drilled", "recap_bg_kimura")
	mat(other, day(1, 2), "drilled", "recap_bg_armbar")
	bar(other, "recap_bg_squat", time.Date(2024, 1, 8, 18, 0, 0, 0, time.UTC), 300, true)
	exec(`INSERT INTO bjj_promotions (user_id, belt) VALUES ($1, 'black')`, other)
	exec(`INSERT INTO bjj_promotions (user_id, belt, stripes) VALUES ($1, 'white', 4)`, me)

	drill := mat(me, day(2, 3), "drilled", "recap_bg_armbar")
	landing := mat(me, day(2, 10), "scored", "recap_bg_armbar")
	bar(me, "recap_bg_squat", day(3, 3), 100, true)
	peak := bar(me, "recap_bg_squat", day(3, 31), 110, true)
	bar(me, "assisted-dip", day(3, 3), 20, true)
	bar(me, "assisted-dip", day(5, 5), 60, true) // more help, not a lift
	light := add(me, "strength", "deload", day(6, 2), true)

	got := of(me)
	want("all", got, BadgeFirstLanding, landing)
	want("all", got, BadgeDrilledLanded, landing)
	want("all", got, BadgeNewPeak, peak)
	want("all", got, BadgeLightWeek, light)

	remove(me, drill)
	want("drilling gone", of(me), BadgeDrilledLanded, "")
	want("drilling gone", of(me), BadgeFirstLanding, landing)
	remove(me, landing)
	want("landing gone", of(me), BadgeFirstLanding, "")
	remove(me, peak)
	want("peak gone", of(me), BadgeNewPeak, "")
	remove(me, light)
	if got := of(me); len(got) != 0 {
		t.Errorf("after deleting every proof: %v", got)
	}

	// Drilled then landed needs a later session: not the same one, not a
	// landing before the drilling, and not the same instant.
	const same = "recap_bg_same"
	s := mat(same, day(2, 3), "drilled", "recap_bg_armbar")
	exec(`INSERT INTO bjj_session_tags (session_id, user_id, category, event, position, technique_id)
		VALUES ($1, $2, 'submission', 'scored', 'guard', 'recap_bg_armbar')`, s, same)
	mat(same, day(2, 3), "scored", "recap_bg_armbar")
	mat(same, day(1, 6), "scored", "recap_bg_kimura")
	mat(same, day(2, 4), "drilled", "recap_bg_kimura")
	want("same session", of(same), BadgeDrilledLanded, "")

	// A landing before the athlete's own drilling (someone else's was earlier),
	// or in the drilling session itself, does not use up the later one.
	const again = "recap_bg_again"
	mat(again, day(1, 3), "scored", "recap_bg_armbar")
	both := mat(again, day(2, 3), "drilled", "recap_bg_armbar")
	exec(`INSERT INTO bjj_session_tags (session_id, user_id, category, event, position, technique_id)
		VALUES ($1, $2, 'submission', 'scored', 'guard', 'recap_bg_armbar')`, both, again)
	proof := mat(again, day(3, 3), "scored", "recap_bg_armbar")
	want("landed again", of(again), BadgeDrilledLanded, proof)

	// Work tagged in a session never finished is neither the work behind a
	// landing nor part of the count.
	const open = "recap_bg_open"
	o := mat(open, day(1, 6), "drilled", "recap_bg_armbar")
	exec(`UPDATE sessions SET ended_at = NULL WHERE id = $1`, o)
	mat(open, day(2, 3), "scored", "recap_bg_armbar")
	want("unfinished drill", of(open), BadgeDrilledLanded, "")
	mat(open, day(3, 3), "drilled", "recap_bg_kimura")
	kimura := mat(open, day(3, 10), "scored", "recap_bg_kimura")
	for d := range 3 {
		extra := mat(open, day(1, 7+d), "drilled", "recap_bg_armbar")
		exec(`UPDATE sessions SET ended_at = NULL WHERE id = $1`, extra)
	}
	exec(`UPDATE sessions SET ended_at = started_at WHERE id = $1`, o)
	armbar := of(open)[BadgeDrilledLanded]
	exec(`UPDATE sessions SET ended_at = NULL WHERE id = $1`, o)
	want("unfinished drill, another technique", of(open), BadgeDrilledLanded, kimura)
	if armbar == "" || armbar == kimura {
		t.Errorf("finished drill should count: %q", armbar)
	}

	// The technique with the most sessions of work behind its first landing,
	// not the one landed first, and counting only the work before the landing.
	const pick = "recap_bg_pick"
	mat(pick, day(1, 6), "drilled", "recap_bg_armbar")
	early := mat(pick, day(1, 13), "scored", "recap_bg_armbar")
	for d := range 3 {
		mat(pick, day(1, 14+d), "drilled", "recap_bg_armbar") // after it landed
	}
	mat(pick, day(1, 6), "drilled", "recap_bg_kimura")
	second := mat(pick, day(1, 7), "drilled", "recap_bg_kimura")
	later := mat(pick, day(4, 7), "scored", "recap_bg_kimura")
	mat(pick, day(5, 5), "scored", "recap_bg_kimura")
	want("most work", of(pick), BadgeDrilledLanded, later)
	// With only one earlier session each, the earlier landing is named.
	remove(pick, second)
	want("tie", of(pick), BadgeDrilledLanded, early)

	// Done in an earlier year, so neither landing badge is this year's.
	const veteran = "recap_bg_veteran"
	old := time.Date(2024, 3, 4, 18, 0, 0, 0, time.UTC)
	mat(veteran, old, "drilled", "recap_bg_armbar")
	mat(veteran, old.AddDate(0, 0, 7), "scored", "recap_bg_armbar")
	mat(veteran, day(2, 3), "scored", "recap_bg_armbar")
	bar(veteran, "recap_bg_squat", old, 150, false) // unfinished still counts against
	bar(veteran, "recap_bg_squat", day(2, 3), 100, true)
	bar(veteran, "recap_bg_squat", day(4, 7), 120, true)
	if got := of(veteran); len(got) != 0 {
		t.Errorf("veteran: %v", got)
	}

	// An older technique with more work behind it does not displace this
	// year's, and nor does one finished next year or never finished.
	mat(veteran, day(3, 3), "drilled", "recap_bg_kimura")
	for d := range 3 {
		mat(veteran, old.AddDate(0, 0, -1-d), "drilled", "recap_bg_armbar")
	}
	now := mat(veteran, day(3, 10), "scored", "recap_bg_kimura")
	want("veteran, new technique", of(veteran), BadgeDrilledLanded, now)
	exec(`UPDATE sessions SET ended_at = NULL WHERE id = $1`, now)
	want("unfinished completion", of(veteran), BadgeDrilledLanded, "")
	exec(`UPDATE sessions SET ended_at = started_at WHERE id = $1`, now)
	for d := range 3 {
		mat(veteran, day(4, 1+d), "drilled", "recap_bg_triangle")
	}
	mat(veteran, to, "scored", "recap_bg_triangle")
	want("next year's completion", of(veteran), BadgeDrilledLanded, now)
	bar(veteran, "recap_bg_squat", to, 180, true)

	// A first landing in a session never finished proves nothing, and a later
	// one is not the first.
	const unfinished = "recap_bg_unfinished"
	u := mat(unfinished, day(2, 3), "scored", "recap_bg_armbar")
	exec(`UPDATE sessions SET ended_at = NULL WHERE id = $1`, u)
	mat(unfinished, day(2, 10), "scored", "recap_bg_armbar")
	want("unfinished", of(unfinished), BadgeFirstLanding, "")

	// Next year's landing is not evidence for this one.
	const next = "recap_bg_next"
	mat(next, to, "scored", "recap_bg_armbar")
	want("next year", of(next), BadgeFirstLanding, "")

	// Above white belt: hidden, even with no date on the promotion.
	const blue = "recap_bg_blue"
	b := mat(blue, day(2, 3), "scored", "recap_bg_armbar")
	want("no belt recorded", of(blue), BadgeFirstLanding, b)
	exec(`INSERT INTO bjj_promotions (user_id, belt) VALUES ($1, 'blue')`, blue)
	want("blue", of(blue), BadgeFirstLanding, "")

	// Earlier sets split from the year's: these prove nothing themselves.
	facts, err := repo.Facts(ctx, veteran, 2025, from, to)
	if err != nil {
		t.Fatal(err)
	}
	var proving, rest []float64
	for _, l := range facts.Lifts {
		proving = append(proving, l.Kg)
	}
	for _, l := range facts.OtherLifts {
		rest = append(rest, l.Kg)
	}
	slices.Sort(proving)
	if !slices.Equal(proving, []float64{100, 120}) || !slices.Equal(rest, []float64{150}) {
		t.Errorf("lifts = %v, others = %v", proving, rest)
	}
}
