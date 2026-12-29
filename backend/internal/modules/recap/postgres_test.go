package recap

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/database"
)

func TestEndedSessionsReturnsOnlyTheCallersEndedSessionsInRange(t *testing.T) {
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

	const me, other = "recap_it_me", "recap_it_other"
	clean := func() {
		if _, err := pool.Exec(ctx, `DELETE FROM sessions WHERE user_id IN ($1, $2)`, me, other); err != nil {
			t.Logf("cleanup: %v", err)
		}
	}
	clean()
	t.Cleanup(clean)

	from := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(1, 0, 0)
	insert := func(id, user, sport string, start time.Time, ended bool) {
		t.Helper()
		var end *time.Time
		if ended {
			e := start.Add(time.Hour)
			end = &e
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO sessions (id, user_id, sport, name, started_at, ended_at)
			VALUES ($1, $2, $3, 'Recap fixture', $4, $5)`, id, user, sport, start, end); err != nil {
			t.Fatalf("insert %s: %v", id, err)
		}
	}
	mid := from.AddDate(0, 6, 0)
	insert("recap_it_first_instant", me, "bjj", from, true)
	insert("recap_it_mid", me, "strength", mid, true)
	insert("recap_it_unended", me, "bjj", mid, false)
	insert("recap_it_before", me, "bjj", from.Add(-time.Second), true)
	insert("recap_it_next_year", me, "bjj", to, true)
	insert("recap_it_not_mine", other, "running", mid, true)

	got, err := NewPostgresRepository(pool).EndedSessions(ctx, me, from, to)
	if err != nil {
		t.Fatal(err)
	}
	var sports []string
	for _, s := range got {
		sports = append(sports, s.Sport)
	}
	slices.Sort(sports)
	if !slices.Equal(sports, []string{"bjj", "strength"}) {
		t.Errorf("sessions = %+v", got)
	}
}
