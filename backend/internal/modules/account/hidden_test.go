package account_test

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/dmytro-ch21/vola/backend/internal/modules/account"
	"github.com/dmytro-ch21/vola/backend/internal/modules/curriculum"
	"github.com/dmytro-ch21/vola/backend/internal/modules/friend"
	"github.com/dmytro-ch21/vola/backend/internal/modules/profile"
	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
	"github.com/dmytro-ch21/vola/backend/internal/platform/database"
)

// While an account waits to be deleted nobody else can find it or what it
// published, and cancelling brings all of it back.
func TestAPendingAccountIsHiddenFromOthers(t *testing.T) {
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
	const leaving, viewer, asker = "acct_hid_leaving", "acct_hid_viewer", "acct_hid_asker"
	clean := func() {
		for _, q := range []string{
			`DELETE FROM account_deletions WHERE user_id LIKE 'acct_hid_%'`,
			`DELETE FROM friendships WHERE user_a LIKE 'acct_hid_%' OR user_b LIKE 'acct_hid_%'`,
			`DELETE FROM workouts WHERE owner_user_id LIKE 'acct_hid_%'`,
			`DELETE FROM curricula WHERE owner_user_id LIKE 'acct_hid_%'`,
			`DELETE FROM profiles WHERE user_id LIKE 'acct_hid_%'`,
		} {
			if _, err := pool.Exec(ctx, q); err != nil {
				t.Errorf("cleanup: %v", err)
			}
		}
	}
	clean()
	t.Cleanup(clean)
	for _, q := range []string{
		`INSERT INTO profiles (user_id, username) VALUES ('` + leaving + `', 'hid_leaving'), ('` + viewer + `', 'hid_viewer'), ('` + asker + `', 'hid_asker'), ('acct_hid_stranger', 'hid_stranger')`,
		`INSERT INTO friendships (user_a, user_b, requested_by, status, accepted_at) VALUES ('` + leaving + `', '` + viewer + `', '` + viewer + `', 'accepted', now())`,
		`INSERT INTO friendships (user_a, user_b, requested_by) VALUES ('` + asker + `', '` + leaving + `', '` + leaving + `')`,
		`INSERT INTO workouts (id, owner_user_id, name, sport, visibility, source) VALUES ('acct_hid_w', '` + leaving + `', 'w', 'strength', 'public', 'user')`,
		`INSERT INTO curricula (id, owner_user_id, name, visibility, source) VALUES ('acct_hid_c', '` + leaving + `', 'c', 'public', 'user')`,
	} {
		if _, err := pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}

	friends := friend.NewPostgresRepository(pool)
	profiles := profile.NewPostgresRepository(pool)
	workouts := workout.NewPostgresRepository(pool)
	curricula := curriculum.NewPostgresRepository(pool)
	// what each surface can see of the leaving account
	seen := func() map[string]bool {
		t.Helper()
		out := map[string]bool{}
		cards, err := friends.Friends(ctx, viewer)
		if err != nil {
			t.Fatal(err)
		}
		out["friend list"] = len(cards) == 1
		_, ok, err := friends.FriendID(ctx, viewer, "hid_leaving")
		if err != nil {
			t.Fatal(err)
		}
		out["friend lookup"] = ok
		ids, err := friends.FriendIDs(ctx, viewer)
		if err != nil {
			t.Fatal(err)
		}
		out["feed"] = len(ids) == 1
		n, err := friends.PendingCount(ctx, asker)
		if err != nil {
			t.Fatal(err)
		}
		out["request badge"] = n == 1
		reqs, err := friends.Pending(ctx, asker)
		if err != nil {
			t.Fatal(err)
		}
		out["request list"] = len(reqs.Incoming) == 1
		_, err = profiles.GetByUsername(ctx, "hid_leaving")
		out["username lookup"] = err == nil
		_, err = workouts.Get(ctx, viewer, "acct_hid_w")
		out["public workout"] = err == nil
		_, err = curricula.Get(ctx, viewer, "acct_hid_c", "UTC")
		out["public curriculum"] = err == nil
		return out
	}
	expect := func(when string, want bool) {
		t.Helper()
		for surface, got := range seen() {
			if got != want {
				t.Errorf("%s, %s visible = %v, want %v", when, surface, got, want)
			}
		}
	}

	expect("before", true)
	repo := account.NewPostgresRepository(pool)
	if _, err := repo.Request(ctx, leaving, account.Grace); err != nil {
		t.Fatal(err)
	}
	expect("while pending", false)
	if err := friends.Send(ctx, "acct_hid_stranger", "hid_leaving"); !errors.Is(err, friend.ErrNotFound) {
		t.Errorf("request to a pending account = %v, want not found", err)
	}
	// Their own things are still theirs.
	if _, err := workouts.Get(ctx, leaving, "acct_hid_w"); err != nil {
		t.Errorf("own workout while pending: %v", err)
	}
	if err := repo.Cancel(ctx, leaving); err != nil {
		t.Fatal(err)
	}
	expect("after cancelling", true)
	if err := friends.Send(ctx, "acct_hid_stranger", "hid_leaving"); err != nil {
		t.Errorf("request after cancelling = %v", err)
	}
}
