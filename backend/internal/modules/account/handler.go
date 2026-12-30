package account

import (
	"errors"
	"net/http"

	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
	"github.com/dmytro-ch21/vola/backend/internal/platform/httplog"
)

// Handler serves /v1/account/deletion. Every method acts on the caller's own
// account only: no id is read from the request.
type Handler struct {
	repo Repository
}

func NewHandler(repo Repository) *Handler { return &Handler{repo: repo} }

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	h.serve(w, r, func(userID string) (Status, error) { return h.repo.Status(r.Context(), userID) })
}

func (h *Handler) Request(w http.ResponseWriter, r *http.Request) {
	h.serve(w, r, func(userID string) (Status, error) { return h.repo.Request(r.Context(), userID, Grace) })
}

func (h *Handler) Cancel(w http.ResponseWriter, r *http.Request) {
	h.serve(w, r, func(userID string) (Status, error) { return Status{}, h.repo.Cancel(r.Context(), userID) })
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request, act func(userID string) (Status, error)) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		apihttp.WriteError(w, http.StatusUnauthorized, apihttp.CodeUnauthorized, "unauthorized")
		return
	}
	st, err := act(claims.UserID)
	switch {
	case errors.Is(err, ErrAlreadyErased):
		apihttp.WriteError(w, http.StatusConflict, apihttp.CodeAlreadyExists,
			"this account's data has already been erased")
	case err != nil:
		httplog.FromContext(r.Context()).Error("account: deletion", "err", err)
		apihttp.WriteError(w, http.StatusInternalServerError, apihttp.CodeInternal, "internal error")
	default:
		apihttp.WriteJSON(w, http.StatusOK, st)
	}
}
