package feed

import (
	"context"
	"fmt"
	"time"
)

// Recent is one finished session on an athlete's profile page (N604): what the
// feed's row says, without an id or who it belongs to.
type Recent struct {
	Sport       string    `json:"sport"`
	Name        string    `json:"name"`
	StartedAt   time.Time `json:"started_at"`
	EndedAt     time.Time `json:"ended_at"`
	WorkingSets int       `json:"working_sets"`
	TonnageKg   float64   `json:"tonnage_kg"`
}

// RecentOf is one athlete's last finished sessions.
//
// IT DOES NOT DECIDE WHO MAY ASK. The caller has already established that the
// reader is this athlete or an accepted friend, and that the athlete shows
// their training on their page (athletepage.Handler). It lives here so every
// read of somebody else's sessions is in one package.
func (r *PostgresRepository) RecentOf(ctx context.Context, ownerID string, limit int) ([]Recent, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT s.sport, s.name, s.started_at, s.ended_at,`+workingVolume+`
		FROM sessions s
		WHERE s.user_id = $1 AND s.ended_at IS NOT NULL
		ORDER BY s.ended_at DESC, s.id
		LIMIT $2`, ownerID, limit)
	if err != nil {
		return nil, fmt.Errorf("feed: recent: %w", err)
	}
	defer rows.Close()
	out := []Recent{}
	for rows.Next() {
		var x Recent
		if err := rows.Scan(&x.Sport, &x.Name, &x.StartedAt, &x.EndedAt, &x.WorkingSets, &x.TonnageKg); err != nil {
			return nil, fmt.Errorf("feed: recent scan: %w", err)
		}
		out = append(out, x)
	}
	return out, rows.Err()
}
