package account

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dmytro-ch21/vola/backend/internal/modules/bjj"
	"github.com/dmytro-ch21/vola/backend/internal/modules/body"
	"github.com/dmytro-ch21/vola/backend/internal/modules/profile"
)

// DeletedUser stands in for the id where a row is kept for somebody else.
const DeletedUser = "deleted"

type PostgresRepository struct {
	pool *pgxpool.Pool
}

func NewPostgresRepository(pool *pgxpool.Pool) *PostgresRepository {
	return &PostgresRepository{pool: pool}
}

// erasure is one statement of the erase, with the person columns it clears.
// TestEveryPersonColumnIsErased compares `covers` with the live schema, so a
// new table holding an athlete's id fails CI until it has a line here.
type erasure struct {
	covers []string
	sql    string
}

func deleteBy(table, column string) erasure {
	return erasure{[]string{table + "." + column}, "DELETE FROM " + table + " WHERE " + column + " = $1"}
}

// Order matters: children before parents, and other athletes' enrollments
// before the curricula they point at (that foreign key is RESTRICT).
var erasures = []erasure{
	// First: this waits for any accept in flight, so the food it copies is
	// there to be anonymised below.
	{[]string{"shares.from_user_id", "shares.to_user_id"},
		`DELETE FROM shares WHERE from_user_id = $1 OR to_user_id = $1`},
	{nil, `DELETE FROM curriculum_enrollments WHERE curriculum_id IN (SELECT id FROM curricula WHERE owner_user_id = $1)`},
	deleteBy("curriculum_enrollments", "user_id"),
	deleteBy("curriculum_item_reads", "user_id"),
	deleteBy("bjj_focus_sources", "user_id"),
	deleteBy("bjj_focus", "user_id"),
	// Another athlete's pin that only these curricula held would otherwise be
	// left marked as roadmap-held with nothing holding it.
	{nil, `UPDATE bjj_focus f SET origin = 'unknown'
		WHERE f.origin = 'roadmap' AND f.user_id <> $1
		  AND EXISTS (SELECT 1 FROM bjj_focus_sources s JOIN curricula c ON c.id = s.curriculum_id
		              WHERE s.user_id = f.user_id AND s.technique_id = f.technique_id AND c.owner_user_id = $1)
		  AND NOT EXISTS (SELECT 1 FROM bjj_focus_sources s JOIN curricula c ON c.id = s.curriculum_id
		              WHERE s.user_id = f.user_id AND s.technique_id = f.technique_id AND c.owner_user_id IS DISTINCT FROM $1)`},
	deleteBy("curricula", "owner_user_id"),
	deleteBy("bjj_session_tags", "user_id"),
	deleteBy("bjj_session_details", "user_id"),
	deleteBy("session_metrics", "user_id"),
	deleteBy("running_session_detail", "user_id"),
	deleteBy("session_progression_decisions", "user_id"),
	deleteBy("session_sets", "user_id"),
	deleteBy("sessions", "user_id"),
	deleteBy("plans", "user_id"),
	deleteBy("class_plans", "owner_user_id"),
	deleteBy("workouts", "owner_user_id"),
	deleteBy("contest_matches", "user_id"),
	deleteBy("contests", "user_id"),
	deleteBy("tracker_entries", "user_id"),
	deleteBy("daily_trackers", "user_id"),
	deleteBy("nutrition_entries", "user_id"),
	deleteBy("nutrition_targets", "user_id"),
	deleteBy("nutrition_estimates", "user_id"),
	deleteBy("nutrition_foods", "user_id"),
	// A friend keeps the food they were sent, without the sender.
	{[]string{"nutrition_foods.shared_by_user_id"},
		`UPDATE nutrition_foods SET shared_by_user_id = '` + DeletedUser + `' WHERE shared_by_user_id = $1`},
	{[]string{"workouts.shared_by_user_id"},
		`UPDATE workouts SET shared_by_user_id = '` + DeletedUser + `' WHERE shared_by_user_id = $1`},
	deleteBy("biometric_samples", "user_id"),
	deleteBy("body_checkins", "user_id"),
	deleteBy("body_phases", "user_id"),
	deleteBy("bjj_promotions", "user_id"),
	deleteBy("bjj_reflection_drafts", "user_id"),
	deleteBy("bjj_sequences", "owner_user_id"),
	deleteBy("training_themes", "user_id"),
	deleteBy("activities", "user_id"),
	deleteBy("day_narration_generations", "user_id"),
	deleteBy("exercise_identifications", "user_id"),
	deleteBy("exercise_unit_prefs", "user_id"),
	deleteBy("pinned_exercises", "user_id"),
	deleteBy("health_events", "user_id"),
	{[]string{"friendships.user_a", "friendships.user_b", "friendships.requested_by"},
		`DELETE FROM friendships WHERE user_a = $1 OR user_b = $1 OR requested_by = $1`},
	deleteBy("profile_modules", "user_id"),
	deleteBy("profile_page_settings", "user_id"),
	deleteBy("profiles", "user_id"),
	// The catalog's edit history stays; who made the edit does not.
	{[]string{"exercise_revisions.actor"},
		`UPDATE exercise_revisions SET actor = '` + DeletedUser + `' WHERE actor = $1`},
	{[]string{"technique_revisions.actor"},
		`UPDATE technique_revisions SET actor = '` + DeletedUser + `' WHERE actor = $1`},
}

func (r *PostgresRepository) Status(ctx context.Context, userID string) (Status, error) {
	var requested, due time.Time
	var erased *time.Time
	err := r.pool.QueryRow(ctx,
		`SELECT requested_at, due_at, data_erased_at FROM account_deletions WHERE user_id = $1`, userID).
		Scan(&requested, &due, &erased)
	if errors.Is(err, pgx.ErrNoRows) {
		return Status{}, nil
	}
	if err != nil {
		return Status{}, fmt.Errorf("account: status: %w", err)
	}
	return Status{Pending: true, RequestedAt: &requested, DueAt: &due, Erased: erased != nil}, nil
}

func (r *PostgresRepository) Request(ctx context.Context, userID string, grace time.Duration) (Status, error) {
	if _, err := r.pool.Exec(ctx, `
		INSERT INTO account_deletions (user_id, due_at)
		VALUES ($1, now() + make_interval(secs => $2))
		ON CONFLICT (user_id) DO NOTHING`, userID, grace.Seconds()); err != nil {
		return Status{}, fmt.Errorf("account: request deletion: %w", err)
	}
	return r.Status(ctx, userID)
}

func (r *PostgresRepository) Cancel(ctx context.Context, userID string) error {
	// Only before the date: after it, stored files may already be gone even if
	// the erase then failed.
	if _, err := r.pool.Exec(ctx,
		`DELETE FROM account_deletions WHERE user_id = $1 AND due_at > now() AND data_erased_at IS NULL`, userID); err != nil {
		return fmt.Errorf("account: cancel deletion: %w", err)
	}
	st, err := r.Status(ctx, userID)
	if err != nil {
		return err
	}
	if st.Pending {
		return ErrTooLate
	}
	return nil
}

func (r *PostgresRepository) Due(ctx context.Context, limit int) ([]DueAccount, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT user_id, signin_removed_at IS NOT NULL FROM account_deletions WHERE due_at <= now()
		ORDER BY last_attempt_at NULLS FIRST, due_at LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("account: due: %w", err)
	}
	due, err := pgx.CollectRows(rows, pgx.RowToStructByPos[DueAccount])
	if err != nil {
		return nil, fmt.Errorf("account: due: %w", err)
	}
	return due, nil
}

func (r *PostgresRepository) Erase(ctx context.Context, userID string, deleteObject DeleteObject) error {
	// Recorded outside the transaction so a failing account moves to the back
	// of the queue instead of blocking it.
	if _, err := r.pool.Exec(ctx,
		// SKIP LOCKED, or a second instance would wait here for the first.
		`UPDATE account_deletions SET last_attempt_at = now() WHERE user_id = (
			SELECT user_id FROM account_deletions WHERE user_id = $1 AND due_at <= now() FOR UPDATE SKIP LOCKED)`, userID); err != nil {
		return fmt.Errorf("account: erase: %w", err)
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("account: erase: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// The lock holds off a cancel, and a second instance, until we commit.
	var locked string
	err = tx.QueryRow(ctx, `
		SELECT user_id FROM account_deletions
		WHERE user_id = $1 AND due_at <= now() FOR UPDATE SKIP LOCKED`, userID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotDue
	}
	if err != nil {
		return fmt.Errorf("account: erase: lock: %w", err)
	}

	// Files first: their names come from rows that are about to go, so a
	// failure here has to leave the rows to try again from.
	keys, err := objectKeys(ctx, tx, userID)
	if err != nil {
		return err
	}
	if deleteObject == nil {
		// No storage configured. Fine if this athlete never stored a file;
		// otherwise erasing the rows would lose the only record of them.
		var stored bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM profiles WHERE user_id = $1 AND has_avatar)
			    OR EXISTS (SELECT 1 FROM body_checkins WHERE user_id = $1 AND photo_key IS NOT NULL)
			    OR EXISTS (SELECT 1 FROM bjj_promotions WHERE user_id = $1 AND photo_key IS NOT NULL)`,
			userID).Scan(&stored); err != nil {
			return fmt.Errorf("account: erase: stored files: %w", err)
		}
		if stored {
			return errors.New("account: erase: the athlete has stored files and file storage is not configured")
		}
	} else {
		for _, key := range keys {
			if err := deleteObject(ctx, key); err != nil {
				return fmt.Errorf("account: erase: stored file: %w", err)
			}
		}
	}
	for _, e := range erasures {
		if _, err := tx.Exec(ctx, e.sql, userID); err != nil {
			return fmt.Errorf("account: erase %v: %w", e.covers, err)
		}
	}
	if _, err := tx.Exec(ctx,
		`UPDATE account_deletions SET data_erased_at = COALESCE(data_erased_at, now()) WHERE user_id = $1`, userID); err != nil {
		return fmt.Errorf("account: erase: mark: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("account: erase: commit: %w", err)
	}
	return nil
}

// objectKeys names every file that may be stored for the athlete. Deleting one
// that never existed is harmless, so this does not check which were uploaded.
func objectKeys(ctx context.Context, tx pgx.Tx, userID string) ([]string, error) {
	keys := []string{profile.AvatarKey(userID)}
	collect := func(query string, key func(string) string) error {
		rows, err := tx.Query(ctx, query, userID)
		if err != nil {
			return fmt.Errorf("account: erase: list files: %w", err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return fmt.Errorf("account: erase: list files: %w", err)
		}
		for _, id := range ids {
			keys = append(keys, key(id))
		}
		return nil
	}
	if err := collect(`SELECT to_char(measured_on, 'YYYY-MM-DD') FROM body_checkins WHERE user_id = $1`,
		func(day string) string { return body.PhotoKey(userID, day) }); err != nil {
		return nil, err
	}
	if err := collect(`SELECT id::text FROM bjj_promotions WHERE user_id = $1`,
		func(id string) string { return bjj.PhotoKey(userID, id) }); err != nil {
		return nil, err
	}
	return keys, nil
}

func (r *PostgresRepository) MarkSignInRemoved(ctx context.Context, userID string) error {
	if _, err := r.pool.Exec(ctx, `
		UPDATE account_deletions SET signin_removed_at = COALESCE(signin_removed_at, now())
		WHERE user_id = $1 AND data_erased_at IS NOT NULL`, userID); err != nil {
		return fmt.Errorf("account: mark sign-in removed: %w", err)
	}
	return nil
}

func (r *PostgresRepository) Forget(ctx context.Context, userID string) (bool, error) {
	tag, err := r.pool.Exec(ctx, `
		DELETE FROM account_deletions
		WHERE user_id = $1 AND signin_removed_at <= now() - make_interval(secs => $2)`, userID, Settle.Seconds())
	if err != nil {
		return false, fmt.Errorf("account: forget: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}
