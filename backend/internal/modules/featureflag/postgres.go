package featureflag

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type PostgresRepository struct {
	pool *pgxpool.Pool
}

func NewPostgresRepository(pool *pgxpool.Pool) *PostgresRepository {
	return &PostgresRepository{pool: pool}
}

// Enabled answers one flag by key. A missing row (never seeded, or a typo in
// the key a caller passed) reads as disabled rather than an error — the same
// "absent means off" reading the migration's seed data establishes for
// `new_recommendation_engine` itself.
func (r *PostgresRepository) Enabled(ctx context.Context, key string) (bool, error) {
	var enabled bool
	err := r.pool.QueryRow(ctx,
		`SELECT enabled FROM feature_flags WHERE key = $1`, key,
	).Scan(&enabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("featureflag: enabled %q: %w", key, err)
	}
	return enabled, nil
}

func (r *PostgresRepository) List(ctx context.Context) ([]Flag, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT key, enabled, description, updated_at
		FROM feature_flags ORDER BY key`)
	if err != nil {
		return nil, fmt.Errorf("featureflag: list: %w", err)
	}
	defer rows.Close()

	flags := []Flag{}
	for rows.Next() {
		var f Flag
		if err := rows.Scan(&f.Key, &f.Enabled, &f.Description, &f.UpdatedAt); err != nil {
			return nil, fmt.Errorf("featureflag: scan: %w", err)
		}
		flags = append(flags, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("featureflag: rows: %w", err)
	}
	return flags, nil
}

// Set writes several switches in one statement, so all of them change or none
// does. The keys must differ.
func (r *PostgresRepository) Set(ctx context.Context, changes ...Change) error {
	keys := make([]string, len(changes))
	enabled := make([]bool, len(changes))
	descriptions := make([]string, len(changes))
	for i, c := range changes {
		keys[i], enabled[i], descriptions[i] = c.Key, c.Enabled, c.Description
	}
	_, err := r.pool.Exec(ctx, `
		INSERT INTO feature_flags (key, enabled, description)
		SELECT * FROM unnest($1::text[], $2::boolean[], $3::text[])
		ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`,
		keys, enabled, descriptions)
	if err != nil {
		return fmt.Errorf("featureflag: set %v: %w", keys, err)
	}
	return nil
}
