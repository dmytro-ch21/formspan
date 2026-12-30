package athletepage

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type PostgresRepository struct{ pool *pgxpool.Pool }

func NewPostgresRepository(pool *pgxpool.Pool) *PostgresRepository {
	return &PostgresRepository{pool: pool}
}

// Owner finds an athlete by handle. An account waiting to be deleted is not
// there.
func (r *PostgresRepository) Owner(ctx context.Context, username string) (Owner, error) {
	var o Owner
	err := r.pool.QueryRow(ctx, `
		SELECT user_id, username, display_name, has_avatar FROM profiles p
		WHERE lower(username) = lower($1)
		  AND NOT EXISTS (SELECT 1 FROM account_deletions d WHERE d.user_id = p.user_id)`, username).
		Scan(&o.ID, &o.Username, &o.DisplayName, &o.HasAvatar)
	if errors.Is(err, pgx.ErrNoRows) {
		return Owner{}, ErrNotFound
	}
	if err != nil {
		return Owner{}, fmt.Errorf("athletepage: owner: %w", err)
	}
	return o, nil
}

func (r *PostgresRepository) Leaving(ctx context.Context, userID string) (bool, error) {
	var leaving bool
	err := r.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = $1)`, userID).Scan(&leaving)
	if err != nil {
		return false, fmt.Errorf("athletepage: leaving: %w", err)
	}
	return leaving, nil
}

func (r *PostgresRepository) Settings(ctx context.Context, userID string) (Settings, bool, error) {
	var s Settings
	err := r.pool.QueryRow(ctx, `
		SELECT belt, badges, records, training, weight, programs, recipes
		FROM profile_page_settings WHERE user_id = $1`, userID).
		Scan(&s.Belt, &s.Badges, &s.Records, &s.Training, &s.Weight, &s.Programs, &s.Recipes)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultSettings, false, nil
	}
	if err != nil {
		return Settings{}, false, fmt.Errorf("athletepage: settings: %w", err)
	}
	return s, true, nil
}

func (r *PostgresRepository) SaveSettings(ctx context.Context, userID string, s Settings) error {
	_, err := r.pool.Exec(ctx, `
		INSERT INTO profile_page_settings (user_id, belt, badges, records, training, weight, programs, recipes)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (user_id) DO UPDATE SET belt = $2, badges = $3, records = $4,
			training = $5, weight = $6, programs = $7, recipes = $8, updated_at = now()`,
		userID, s.Belt, s.Badges, s.Records, s.Training, s.Weight, s.Programs, s.Recipes)
	if err != nil {
		return fmt.Errorf("athletepage: save settings: %w", err)
	}
	return nil
}

func (r *PostgresRepository) LatestWeight(ctx context.Context, userID string) (*Weight, error) {
	var w Weight
	err := r.pool.QueryRow(ctx, `
		SELECT weight_kg::float8, measured_on::text FROM body_checkins
		WHERE user_id = $1 AND weight_kg IS NOT NULL
		ORDER BY measured_on DESC LIMIT 1`, userID).Scan(&w.WeightKG, &w.MeasuredOn)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("athletepage: weight: %w", err)
	}
	return &w, nil
}

func (r *PostgresRepository) ExerciseNames(ctx context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	rows, err := r.pool.Query(ctx, `SELECT id, name FROM exercises WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, fmt.Errorf("athletepage: exercise names: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, fmt.Errorf("athletepage: exercise names scan: %w", err)
		}
		out[id] = name
	}
	return out, rows.Err()
}
