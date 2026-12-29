package recap

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type PostgresRepository struct{ pool *pgxpool.Pool }

func NewPostgresRepository(pool *pgxpool.Pool) *PostgresRepository {
	return &PostgresRepository{pool: pool}
}

func (r *PostgresRepository) EndedSessions(ctx context.Context, userID string, from, to time.Time) ([]Session, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT sport, started_at, ended_at
		FROM sessions
		WHERE user_id = $1 AND started_at >= $2 AND started_at < $3
		  AND ended_at IS NOT NULL AND sport IN ('strength', 'bjj', 'running')`,
		userID, from, to)
	if err != nil {
		return nil, fmt.Errorf("recap: sessions: %w", err)
	}
	defer rows.Close()

	var out []Session
	for rows.Next() {
		var s Session
		if err := rows.Scan(&s.Sport, &s.StartedAt, &s.EndedAt); err != nil {
			return nil, fmt.Errorf("recap: scan session: %w", err)
		}
		out = append(out, s)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("recap: sessions: %w", err)
	}
	return out, nil
}
