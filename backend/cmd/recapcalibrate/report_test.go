package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dmytro-ch21/vola/backend/internal/platform/testdb"
)

// One database-scoped lock per test binary: see internal/platform/testdb (#454).
func TestMain(m *testing.M) { os.Exit(testdb.Main(m)) }

func TestTheFixtureLockIsHeldForThisBinary(t *testing.T) { testdb.AssertHeld(t) }

func TestAFailureSaysWhichStepAndNothingFromTheServer(t *testing.T) {
	leaky := errors.New("read tcp 10.0.0.1:5000->10.0.0.2:6000: connection reset by peer")
	if got := failed("sessions", leaky).Error(); got != "sessions failed" {
		t.Errorf("plain error: %q", got)
	}
	pg := &pgconn.PgError{Code: "22P02", Message: `invalid input syntax: "someone@example.com"`}
	if got := failed("turn", pg).Error(); got != "turn failed (SQLSTATE 22P02)" {
		t.Errorf("server error: %q", got)
	}
}

// Every athlete here sits just inside or just outside one rule. 2011 is a year
// no other fixture uses, because the report counts the whole database.
func TestTheReportCountsOnlyWhoWouldSeeEachThing(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatalf("%v\n%s", err, query)
		}
	}
	// Removes only the rows this test inserted: on a seeded database the real
	// catalog row is left alone.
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
	for _, id := range []string{"recapcal_fx_squat", "assisted-pull-up"} {
		own("exercises", id, `INSERT INTO exercises (id, name, sport, movement_pattern, load_type)
			VALUES ($1, $1, 'strength', 'squat', 'weight_reps')`)
	}
	for _, id := range []string{"recapcal_fx_armbar", "recapcal_fx_triangle"} {
		own("techniques", id, `INSERT INTO techniques (id, name, category, position)
			VALUES ($1, $1, 'submission', 'guard')`)
	}
	clean := func() {
		for _, q := range []string{
			`DELETE FROM sessions WHERE user_id LIKE 'recapcal\_%'`,
			`DELETE FROM bjj_promotions WHERE user_id LIKE 'recapcal\_%'`,
		} {
			if _, err := pool.Exec(ctx, q); err != nil {
				t.Errorf("cleanup: %v", err)
			}
		}
	}
	clean()
	t.Cleanup(clean) // registered last, so it runs before the library rows go

	monday := time.Date(2011, 1, 3, 12, 0, 0, 0, time.UTC)
	n := 0
	add := func(user, sport, intent string, week, day int) string {
		t.Helper()
		n++
		id := fmt.Sprintf("recapcal_s%03d", n)
		start := monday.AddDate(0, 0, week*7+day)
		exec(`INSERT INTO sessions (id, user_id, sport, name, started_at, ended_at, intent)
			VALUES ($1, $2, $3, 'fixture', $4, $5, $6)`, id, user, sport, start, start.Add(time.Hour), intent)
		return id
	}
	set := func(sid, user, exercise string, kg float64) {
		t.Helper()
		exec(`INSERT INTO session_sets (session_id, user_id, exercise_id, position, set_type, reps, weight_kg, completed)
			VALUES ($1, $2, $3, 1, 'working', 5, $4, true)`, sid, user, exercise, kg)
	}
	tag := func(sid, user, event, technique string, count int) {
		t.Helper()
		exec(`INSERT INTO bjj_session_tags (session_id, user_id, category, event, position, technique_id, count)
			VALUES ($1, $2, 'submission', $3, 'guard', $4, $5)`, sid, user, event, technique, count)
	}

	// Full edition: twelve sessions over six weeks. Everything applies.
	const all = "recapcal_all"
	for week := range 6 {
		mat := add(all, "bjj", "normal", week, 0)
		event := "scored"
		if week == 0 {
			event = "drilled"
		}
		tag(mat, all, event, "recapcal_fx_armbar", 1)
		intent := "normal"
		if week == 3 {
			intent = "deload"
		}
		set(add(all, "strength", intent, week, 2), all, "recapcal_fx_squat", 100+float64(week)*5)
	}
	// Full edition, but the weight that rises is an assisted machine's help, and
	// the most-landed technique was landed in one session only.
	const not = "recapcal_not"
	for week := range 6 {
		mat := add(not, "bjj", "normal", week, 0)
		if week == 0 {
			tag(mat, not, "scored", "recapcal_fx_armbar", 10)
		}
		if week >= 1 && week <= 5 {
			tag(mat, not, "scored", "recapcal_fx_triangle", 1)
		}
		set(add(not, "strength", "normal", week, 2), not, "assisted-pull-up", 20+float64(week)*5)
	}
	// Trailhead, five sessions in one week: it qualifies for the mat and game
	// rules by number, and is never shown those cards.
	const small = "recapcal_small"
	for day := range 5 {
		tag(add(small, "bjj", "normal", 0, day), small, "scored", "recapcal_fx_armbar", 1)
	}
	// Trailhead above white belt, promoted this year: no first-landing badge.
	const belted = "recapcal_belted"
	for day := range 3 {
		tag(add(belted, "bjj", "normal", 0, day), belted, "scored", "recapcal_fx_armbar", 1)
	}
	exec(`INSERT INTO bjj_promotions (user_id, belt, promoted_on) VALUES ($1, 'blue', '2011-03-01')`, belted)

	tx, err := pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var out strings.Builder
	if err := report(ctx, tx, 2011, &out); err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for line := range strings.Lines(out.String()) {
		got[strings.Join(strings.Fields(line), " ")] = true
	}
	for _, want := range []string{
		"athletes with a recap: 4",
		"edition full 2",
		"edition trailhead 2",
		"mat: 5+ BJJ sessions 2",
		"iron: 5+ strength sessions 2",
		"lift: 6+ sessions of one exercise and a rise 1",
		"game: top technique 5+ landings in 3+ sessions 1",
		"promotion this year 1",
		"first logged landing 3",
		"drilled, then landed 1",
		"new peak (28+ days after) 1",
		"took the light week 1",
		"what you earned: 1 badge 2, 2 badges 0, 3 or more 1",
	} {
		if !got[want] {
			t.Errorf("missing %q in:\n%s", want, out.String())
		}
	}
}
