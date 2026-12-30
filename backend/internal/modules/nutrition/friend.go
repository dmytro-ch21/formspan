package nutrition

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// The reads and the copy behind "recipes" on a profile page (N606).
//
// NONE OF THEM DECIDES WHO MAY ASK: athletepage.Handler has established that
// the reader is this athlete or an accepted friend and that the section is
// shown. Only recipes the athlete made: one somebody else sent them is not
// theirs to publish.

const maxRecipesShown = 30

// theirRecipe is that rule, for the list, the detail and the copy alike.
const theirRecipe = `user_id = $1 AND kind = 'recipe' AND shared_by_user_id IS NULL`

type SharedRecipe struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	ServingLabel  string   `json:"serving_label"`
	Kcal          float64  `json:"kcal"`
	ProteinG      float64  `json:"protein_g"`
	CarbG         float64  `json:"carb_g"`
	FatG          float64  `json:"fat_g"`
	YieldServings *float64 `json:"yield_servings"`
}

type SharedRecipeItem struct {
	Name         string  `json:"name"`
	Quantity     float64 `json:"quantity"`
	ServingLabel string  `json:"serving_label"`
}

type SharedRecipeDetail struct {
	SharedRecipe
	Items []SharedRecipeItem `json:"items"`
}

const sharedRecipeColumns = `id, name, serving_label, kcal::float8, protein_g::float8,
	carb_g::float8, fat_g::float8, yield_servings::float8`

func scanSharedRecipe(row pgx.Row, x *SharedRecipe) error {
	return row.Scan(&x.ID, &x.Name, &x.ServingLabel, &x.Kcal, &x.ProteinG, &x.CarbG, &x.FatG, &x.YieldServings)
}

func (r *PostgresRepository) RecipesOf(ctx context.Context, ownerID string) ([]SharedRecipe, error) {
	rows, err := r.pool.Query(ctx, `
		SELECT `+sharedRecipeColumns+` FROM nutrition_foods
		WHERE `+theirRecipe+`
		ORDER BY updated_at DESC, id
		LIMIT $2`, ownerID, maxRecipesShown)
	if err != nil {
		return nil, fmt.Errorf("nutrition: recipes of: %w", err)
	}
	defer rows.Close()
	out := []SharedRecipe{}
	for rows.Next() {
		var x SharedRecipe
		if err := scanSharedRecipe(rows, &x); err != nil {
			return nil, fmt.Errorf("nutrition: recipes of scan: %w", err)
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

func (r *PostgresRepository) RecipeOf(ctx context.Context, ownerID, id string) (SharedRecipeDetail, error) {
	d := SharedRecipeDetail{Items: []SharedRecipeItem{}}
	if !isUUID(id) {
		return d, ErrNotFound
	}
	err := scanSharedRecipe(r.pool.QueryRow(ctx,
		`SELECT `+sharedRecipeColumns+` FROM nutrition_foods WHERE `+theirRecipe+` AND id = $2`,
		ownerID, id), &d.SharedRecipe)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, ErrNotFound
	}
	if err != nil {
		return d, fmt.Errorf("nutrition: recipe of: %w", err)
	}
	rows, err := r.pool.Query(ctx, `
		SELECT name, quantity::float8, serving_label FROM nutrition_recipe_items
		WHERE food_id = $1 ORDER BY position`, id)
	if err != nil {
		return d, fmt.Errorf("nutrition: recipe items: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var it SharedRecipeItem
		if err := rows.Scan(&it.Name, &it.Quantity, &it.ServingLabel); err != nil {
			return d, fmt.Errorf("nutrition: recipe items scan: %w", err)
		}
		d.Items = append(d.Items, it)
	}
	return d, rows.Err()
}

// CopyRecipe saves the recipe to newOwnerID's own foods.
func (r *PostgresRepository) CopyRecipe(ctx context.Context, ownerID, id, newOwnerID string) (string, error) {
	if !isUUID(id) {
		return "", ErrNotFound
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("nutrition: copy recipe: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var one int
	err = tx.QueryRow(ctx,
		`SELECT 1 FROM nutrition_foods WHERE `+theirRecipe+` AND id = $2 FOR SHARE`, ownerID, id).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("nutrition: copy recipe owner: %w", err)
	}
	newID, ok, err := NewFoodCopier(r.pool).CopyTo(ctx, tx, id, ownerID, newOwnerID)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", ErrNotFound
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("nutrition: copy recipe commit: %w", err)
	}
	return newID, nil
}
