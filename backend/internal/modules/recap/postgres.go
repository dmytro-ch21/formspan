package recap

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
)

// DB is what the repository reads through: the pool in the API, and a
// read-only transaction in cmd/recapcalibrate, which counts with these same
// queries.
type DB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

type PostgresRepository struct{ db DB }

func NewPostgresRepository(db DB) *PostgresRepository {
	return &PostgresRepository{db: db}
}

func (r *PostgresRepository) EndedSessions(ctx context.Context, userID string, from, to time.Time) ([]Session, error) {
	rows, err := r.db.Query(ctx, `
		SELECT id, sport, started_at, ended_at, intent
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
		if err := rows.Scan(&s.ID, &s.Sport, &s.StartedAt, &s.EndedAt, &s.Intent); err != nil {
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
	err := r.db.QueryRow(ctx, `
		SELECT COALESCE(SUM(`+session.SQLTonnage+`) FILTER (WHERE `+session.SQLWorkingSet+`), 0)::float8
		FROM sessions s
		JOIN session_sets ss ON ss.session_id = s.id
		LEFT JOIN exercises e ON e.id = ss.exercise_id
		WHERE `+inYear+` AND s.sport = 'strength'`, userID, from, to).Scan(&out.TonnageKg)
	if err != nil {
		return Facts{}, fmt.Errorf("recap: tonnage: %w", err)
	}

	if out.Lifts, out.OtherLifts, err = r.lifts(ctx, userID, from, to); err != nil {
		return Facts{}, fmt.Errorf("recap: lifts: %w", err)
	}

	var g Game
	err = r.db.QueryRow(ctx, `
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

	if err := r.badgeFacts(ctx, userID, from, to, &out); err != nil {
		return Facts{}, err
	}

	// The latest one dated in the year. A promotion date is a day, not an
	// instant, so the athlete's zone does not come into it.
	var p Promotion
	var on time.Time
	err = r.db.QueryRow(ctx, `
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

// lifts reads the heaviest real lift of each exercise in each strength session
// before `to`, split into the year's finished sessions and everything else.
func (r *PostgresRepository) lifts(ctx context.Context, userID string, from, to time.Time) (year, others []LiftSet, err error) {
	rows, err := r.db.Query(ctx, `
		SELECT ss.exercise_id, e.name, s.id, s.started_at, max(ss.weight_kg)::float8,
		       s.started_at >= $2 AND s.ended_at IS NOT NULL
		FROM sessions s
		JOIN session_sets ss ON ss.session_id = s.id
		JOIN exercises e ON e.id = ss.exercise_id
		WHERE s.user_id = $1 AND s.started_at < $3 AND s.sport = 'strength' AND `+session.SQLWorkingSet+`
		  AND e.load_type = 'weight_reps' AND `+notAssisted+`
		  AND ss.weight_kg > 0 AND ss.reps > COALESCE(ss.assisted_reps, 0)
		GROUP BY ss.exercise_id, e.name, s.id, s.started_at, s.ended_at`, userID, from, to)
	if err != nil {
		return nil, nil, err
	}
	var l LiftSet
	var proves bool
	_, err = pgx.ForEachRow(rows, []any{&l.ExerciseID, &l.Exercise, &l.SessionID, &l.StartedAt, &l.Kg, &proves}, func() error {
		if proves {
			year = append(year, l)
		} else {
			others = append(others, l)
		}
		return nil
	})
	return year, others, err
}

// badgeFacts reads what the BJJ badges rest on.
func (r *PostgresRepository) badgeFacts(ctx context.Context, userID string, from, to time.Time, out *Facts) error {
	// Any promotion past white counts, dated or not.
	err := r.db.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM bjj_promotions WHERE user_id = $1 AND belt <> 'white')`,
		userID).Scan(&out.AboveWhite)
	if err != nil {
		return fmt.Errorf("recap: belt: %w", err)
	}

	// The first ever, across all years. The same reading as the accomplishment
	// list's first_scored, so the two agree on which session it was.
	var first Proof
	var ended bool
	err = r.db.QueryRow(ctx, `
		SELECT s.id, s.started_at, s.ended_at IS NOT NULL
		FROM sessions s
		JOIN bjj_session_tags tg ON tg.session_id = s.id AND tg.user_id = $1
		WHERE s.user_id = $1 AND s.sport = 'bjj' AND tg.event = 'scored' AND s.started_at < $2
		ORDER BY s.started_at, s.id
		LIMIT 1`, userID, to).Scan(&first.SessionID, &first.StartedAt, &ended)
	switch {
	case err == nil:
		if ended {
			out.FirstLanding = &first
		}
	case !errors.Is(err, pgx.ErrNoRows):
		return fmt.Errorf("recap: first landing: %w", err)
	}

	// For each technique, the first time it was ever landed in a later session
	// than one it was worked on in. Of those that happened this year, the one
	// with the most sessions of work behind it. Only finished sessions are work
	// behind it, as only they are sessions anywhere else in the recap.
	var done Proof
	err = r.db.QueryRow(ctx, `
		WITH worked AS (
			SELECT d.technique_id, ds.id, ds.started_at
			FROM sessions ds
			JOIN bjj_session_tags d ON d.session_id = ds.id AND d.user_id = $1 AND d.event = 'drilled'
			WHERE ds.user_id = $1 AND ds.sport = 'bjj' AND ds.ended_at IS NOT NULL
		),
		landed AS (
			SELECT DISTINCT ON (tg.technique_id) tg.technique_id, s.id, s.started_at, s.ended_at
			FROM sessions s
			JOIN bjj_session_tags tg ON tg.session_id = s.id AND tg.user_id = $1 AND tg.event = 'scored'
			JOIN (SELECT technique_id, min(started_at) AS first_at FROM worked GROUP BY technique_id) w
			  ON w.technique_id = tg.technique_id AND s.started_at > w.first_at
			WHERE s.user_id = $1 AND s.sport = 'bjj' AND s.started_at < $3
			ORDER BY tg.technique_id, s.started_at, s.id
		)
		SELECT l.id, l.started_at
		FROM landed l
		JOIN worked w ON w.technique_id = l.technique_id AND w.started_at < l.started_at
		WHERE l.started_at >= $2 AND l.ended_at IS NOT NULL
		GROUP BY l.technique_id, l.id, l.started_at
		ORDER BY count(DISTINCT w.id) DESC, l.started_at, l.technique_id
		LIMIT 1`, userID, from, to).Scan(&done.SessionID, &done.StartedAt)
	switch {
	case err == nil:
		out.DrilledLanded = &done
	case !errors.Is(err, pgx.ErrNoRows):
		return fmt.Errorf("recap: drilled then landed: %w", err)
	}
	return nil
}
