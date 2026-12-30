package recap

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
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

// inYear scopes every query below to the caller's ended sessions in the year.
const inYear = `s.user_id = $1 AND s.started_at >= $2 AND s.started_at < $3 AND s.ended_at IS NOT NULL`

// Assisted machines record the help given as the weight, so a bigger number
// there is a weaker lift.
const notAssisted = `ss.exercise_id NOT IN ('assisted-dip', 'assisted-pull-up')`

func (r *PostgresRepository) Facts(ctx context.Context, userID string, year int, from, to time.Time) (Facts, error) {
	var out Facts
	// History's own working-set and tonnage rules, so the two screens agree.
	err := r.pool.QueryRow(ctx, `
		SELECT COALESCE(SUM(`+session.SQLTonnage+`) FILTER (WHERE `+session.SQLWorkingSet+`), 0)::float8
		FROM sessions s
		JOIN session_sets ss ON ss.session_id = s.id
		LEFT JOIN exercises e ON e.id = ss.exercise_id
		WHERE `+inYear+` AND s.sport = 'strength'`, userID, from, to).Scan(&out.TonnageKg)
	if err != nil {
		return Facts{}, fmt.Errorf("recap: tonnage: %w", err)
	}

	rows, err := r.pool.Query(ctx, `
		SELECT ss.exercise_id, e.name, s.id, s.started_at, max(ss.weight_kg)::float8
		FROM sessions s
		JOIN session_sets ss ON ss.session_id = s.id
		JOIN exercises e ON e.id = ss.exercise_id
		WHERE `+inYear+` AND s.sport = 'strength' AND `+session.SQLWorkingSet+`
		  AND e.load_type = 'weight_reps' AND `+notAssisted+`
		  AND ss.weight_kg > 0 AND ss.reps > COALESCE(ss.assisted_reps, 0)
		GROUP BY ss.exercise_id, e.name, s.id, s.started_at`, userID, from, to)
	if err != nil {
		return Facts{}, fmt.Errorf("recap: lifts: %w", err)
	}
	out.Lifts, err = pgx.CollectRows(rows, pgx.RowToStructByPos[LiftSet])
	if err != nil {
		return Facts{}, fmt.Errorf("recap: lifts: %w", err)
	}

	var g Game
	err = r.pool.QueryRow(ctx, `
		SELECT t.name, sum(tg.count)::int, count(DISTINCT s.id)::int
		FROM sessions s
		JOIN bjj_session_tags tg ON tg.session_id = s.id AND tg.user_id = $1
		JOIN techniques t ON t.id = tg.technique_id
		WHERE `+inYear+` AND s.sport = 'bjj' AND tg.event = 'scored'
		GROUP BY t.id, t.name
		ORDER BY 2 DESC, 3 DESC, t.name
		LIMIT 1`, userID, from, to).Scan(&g.Technique, &g.Landed, &g.Sessions)
	switch {
	case err == nil:
		out.TopTechnique = &g
	case !errors.Is(err, pgx.ErrNoRows):
		return Facts{}, fmt.Errorf("recap: technique: %w", err)
	}

	// The latest one dated in the year. A promotion date is a day, not an
	// instant, so the athlete's zone does not come into it.
	var p Promotion
	var on time.Time
	err = r.pool.QueryRow(ctx, `
		SELECT belt, COALESCE(stripes, 0), COALESCE(degree, 0), promoted_on
		FROM bjj_promotions
		WHERE user_id = $1 AND promoted_on >= make_date($2, 1, 1) AND promoted_on < make_date($2 + 1, 1, 1)
		ORDER BY promoted_on DESC, created_at DESC, id
		LIMIT 1`, userID, year).Scan(&p.Belt, &p.Stripes, &p.Degree, &on)
	switch {
	case err == nil:
		p.PromotedOn = on.Format(dateLayout)
		out.Promotion = &p
	case !errors.Is(err, pgx.ErrNoRows):
		return Facts{}, fmt.Errorf("recap: promotion: %w", err)
	}
	return out, nil
}
