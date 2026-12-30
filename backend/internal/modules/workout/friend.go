package workout

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// The reads and the copy behind "programs" on a profile page (N606).
//
// NONE OF THEM DECIDES WHO MAY ASK: athletepage.Handler has established that
// the reader is this athlete or an accepted friend and that the section is
// shown. A program here is a workout the athlete owns, and its notes never
// leave: they are prose written to themselves.

// Program is one of an athlete's own workouts, by name.
type Program struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Sport     Sport  `json:"sport"`
	Exercises int    `json:"exercises"`
}

type ProgramItem struct {
	ExerciseName   string   `json:"exercise_name"`
	TargetSets     *int     `json:"target_sets"`
	TargetReps     *int     `json:"target_reps"`
	TargetWeightKg *float64 `json:"target_weight_kg"`
	TargetSeconds  *int     `json:"target_seconds"`
	TargetDistance *int     `json:"target_distance_m"`
}

type ProgramDetail struct {
	Program
	Items []ProgramItem `json:"items"`
}

const maxProgramsShown = 30

// theirProgram is the rule for the list, the detail and the copy alike: the
// athlete's own, not one somebody sent them.
const theirProgram = `owner_user_id = $1 AND shared_by_user_id IS NULL`

func (r *PostgresRepository) ProgramsOf(ctx context.Context, ownerID string) ([]Program, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT w.id, w.name, w.sport,
		       (SELECT count(*) FROM workout_items i WHERE i.workout_id = w.id)
		FROM workouts w
		WHERE `+theirProgram+`
		ORDER BY w.updated_at DESC, w.id
		LIMIT $2`, ownerID, maxProgramsShown)
	if err != nil {
		return nil, fmt.Errorf("workout: programs of: %w", err)
	}
	defer rows.Close()
	out := []Program{}
	for rows.Next() {
		var p Program
		if err := rows.Scan(&p.ID, &p.Name, &p.Sport, &p.Exercises); err != nil {
			return nil, fmt.Errorf("workout: programs of scan: %w", err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ProgramOf is one of them. ErrNotFound for any workout the athlete does not
// own.
func (r *PostgresRepository) ProgramOf(ctx context.Context, ownerID, id string) (ProgramDetail, error) {
	d := ProgramDetail{Items: []ProgramItem{}}
	err := r.pool.QueryRow(ctx,
		`SELECT id, name, sport FROM workouts WHERE `+theirProgram+` AND id = $2`, ownerID, id).
		Scan(&d.ID, &d.Name, &d.Sport)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, ErrNotFound
	}
	if err != nil {
		return d, fmt.Errorf("workout: program of: %w", err)
	}
	rows, err := r.pool.Query(ctx, `
		SELECT e.name, i.target_sets, i.target_reps, i.target_weight_kg::float8,
		       i.target_seconds, i.target_distance_m
		FROM workout_items i JOIN exercises e ON e.id = i.exercise_id
		WHERE i.workout_id = $1 ORDER BY i.position`, id)
	if err != nil {
		return d, fmt.Errorf("workout: program items: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var it ProgramItem
		if err := rows.Scan(&it.ExerciseName, &it.TargetSets, &it.TargetReps, &it.TargetWeightKg,
			&it.TargetSeconds, &it.TargetDistance); err != nil {
			return d, fmt.Errorf("workout: program items scan: %w", err)
		}
		d.Items = append(d.Items, it)
	}
	d.Exercises = len(d.Items)
	return d, rows.Err()
}

// CopyProgram gives newOwnerID their own copy, without the notes.
func (r *PostgresRepository) CopyProgram(ctx context.Context, ownerID, id, newOwnerID string) (string, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("workout: copy program: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// CopyTo would also copy a public workout the athlete merely sees.
	var one int
	err = tx.QueryRow(ctx,
		`SELECT 1 FROM workouts WHERE `+theirProgram+` AND id = $2 FOR SHARE`, ownerID, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("workout: copy program owner: %w", err)
	}
	newID, ok, err := r.CopyTo(ctx, tx, id, ownerID, newOwnerID)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", ErrNotFound
	}
	if _, err := tx.Exec(ctx, `UPDATE workouts SET notes = '' WHERE id = $1`, newID); err != nil {
		return "", fmt.Errorf("workout: copy program notes: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE workout_items SET notes = '' WHERE workout_id = $1`, newID); err != nil {
		return "", fmt.Errorf("workout: copy program item notes: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("workout: copy program commit: %w", err)
	}
	return newID, nil
}
