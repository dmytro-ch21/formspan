package athletepage

import (
	"context"
	"errors"
	"net/http"

	"github.com/dmytro-ch21/vola/backend/internal/modules/nutrition"
	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

// Programs and Recipes are what a page lists, opens and copies (N606). Each
// is scoped to the owner it is given.
type (
	Programs interface {
		ProgramsOf(ctx context.Context, ownerID string) ([]workout.Program, error)
		ProgramOf(ctx context.Context, ownerID, id string) (workout.ProgramDetail, error)
		CopyProgram(ctx context.Context, ownerID, id, newOwnerID string) (string, error)
	}
	Recipes interface {
		RecipesOf(ctx context.Context, ownerID string) ([]nutrition.SharedRecipe, error)
		RecipeOf(ctx context.Context, ownerID, id string) (nutrition.SharedRecipeDetail, error)
		CopyRecipe(ctx context.Context, ownerID, id, newOwnerID string) (string, error)
	}
)

// opened is the gate for one program or recipe: the same rule as the page, and
// one "not found" for every way of not being allowed.
func (h *Handler) opened(w http.ResponseWriter, r *http.Request, shown func(Settings) bool) (ownerID string, relation string, ok bool) {
	owner, page, err := h.visitor(r)
	if errors.Is(err, ErrNotFound) {
		notFound(w)
		return "", "", false
	}
	if err != nil {
		fail(w, r, err)
		return "", "", false
	}
	show, allowed, err := h.sections(r.Context(), owner.ID, page.Relation)
	if err != nil {
		fail(w, r, err)
		return "", "", false
	}
	if !allowed || !shown(show) {
		notFound(w)
		return "", "", false
	}
	return owner.ID, page.Relation, true
}

func notFound(w http.ResponseWriter) {
	apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "not found")
}

func programs(s Settings) bool { return s.Programs }
func recipes(s Settings) bool  { return s.Recipes }

// Program is one of their programs.
func (h *Handler) Program(w http.ResponseWriter, r *http.Request) {
	ownerID, _, ok := h.opened(w, r, programs)
	if !ok {
		return
	}
	d, err := h.from.Programs.ProgramOf(r.Context(), ownerID, r.PathValue("id"))
	answer(w, r, d, err, workout.ErrNotFound)
}

// Recipe is one of their recipes.
func (h *Handler) Recipe(w http.ResponseWriter, r *http.Request) {
	ownerID, _, ok := h.opened(w, r, recipes)
	if !ok {
		return
	}
	d, err := h.from.Recipes.RecipeOf(r.Context(), ownerID, r.PathValue("id"))
	answer(w, r, d, err, nutrition.ErrNotFound)
}

// CopyProgram saves a friend's program to the caller's own.
func (h *Handler) CopyProgram(w http.ResponseWriter, r *http.Request) {
	h.copy(w, r, programs, h.from.Programs.CopyProgram, workout.ErrNotFound)
}

// CopyRecipe saves a friend's recipe to the caller's own.
func (h *Handler) CopyRecipe(w http.ResponseWriter, r *http.Request) {
	h.copy(w, r, recipes, h.from.Recipes.CopyRecipe, nutrition.ErrNotFound)
}

func (h *Handler) copy(
	w http.ResponseWriter, r *http.Request, shown func(Settings) bool,
	do func(ctx context.Context, ownerID, id, newOwnerID string) (string, error), missing error,
) {
	ownerID, relation, ok := h.opened(w, r, shown)
	if !ok {
		return
	}
	if relation != "friend" {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "that is already yours")
		return
	}
	claims, _ := auth.ClaimsFromContext(r.Context())
	id, err := do(r.Context(), ownerID, r.PathValue("id"), claims.UserID)
	if errors.Is(err, missing) {
		notFound(w)
		return
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func answer(w http.ResponseWriter, r *http.Request, v any, err, missing error) {
	if errors.Is(err, missing) {
		notFound(w)
		return
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, v)
}
