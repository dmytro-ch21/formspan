package nutrition

import (
	"context"
	"os"
	"testing"
	"time"
)

// Runs the migration's own SQL, so a change to it is a change to what is
// tested. N587 (#1304).
func TestTheShareProvenanceBackfillMarksOnlyTheRecipientsAcceptedCopies(t *testing.T) {
	sql, err := os.ReadFile("../../../migrations/20261230042028_backfill_food_share_provenance.up.sql")
	if err != nil {
		t.Fatalf("read migration: %v", err)
	}
	const sender, receiver = "bf_sender", "bf_receiver"
	r := repoFor(t, sender, receiver)
	pool := r.pool
	ctx := context.Background()
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM shares WHERE from_user_id = $1`, sender)
	})

	save := func(id, userID, name string) {
		t.Helper()
		f := aFood(id, name, 100)
		f.UserID = userID
		if _, err := r.SaveFood(ctx, f); err != nil {
			t.Fatalf("save %s: %v", name, err)
		}
	}
	const (
		copied = "b5870000-0000-4000-8000-000000000001"
		own    = "b5870000-0000-4000-8000-000000000002"
		theirs = "b5870000-0000-4000-8000-000000000003"
		other  = "b5870000-0000-4000-8000-000000000004"
	)
	save(copied, receiver, "Sent before N532")
	save(own, receiver, "My own")
	save(theirs, sender, "Not the recipient's")
	save(other, receiver, "Made by a workout share")

	accepted := time.Date(2026, 9, 4, 10, 0, 0, 0, time.UTC)
	share := func(kind, copyID string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			INSERT INTO shares (resource_type, resource_id, resource_label,
				from_user_id, to_user_id, status, copied_resource_id, accepted_at)
			VALUES ($1, $2, 'x', $3, $4, 'accepted', $2, $5)`,
			kind, copyID, sender, receiver, accepted); err != nil {
			t.Fatalf("share: %v", err)
		}
	}
	share("nutrition_food", copied)
	// A share row naming a food its recipient does not own marks nothing.
	share("nutrition_day", theirs)
	share("workout", other)

	for range 2 { // and running it twice changes nothing more
		if _, err := pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("backfill: %v", err)
		}
	}

	for id, want := range map[string]bool{copied: true, own: false, theirs: false, other: false} {
		var by *string
		var at *time.Time
		if err := pool.QueryRow(ctx, `
			SELECT shared_by_user_id, shared_at FROM nutrition_foods WHERE id = $1`,
			id).Scan(&by, &at); err != nil {
			t.Fatalf("read %s: %v", id, err)
		}
		if got := at != nil; got != want {
			t.Fatalf("%s: marked = %v, want %v", id, got, want)
		}
		if want && (by == nil || *by != sender || !at.Equal(accepted)) {
			t.Fatalf("%s: provenance %v %v", id, by, at)
		}
	}
}
