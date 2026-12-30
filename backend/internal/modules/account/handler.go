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

// RefuseWhilePending guards the photo upload routes. A signed upload URL
// outlives the request that asked for it, so one handed out near the date
// could put a file in storage after the erase had looked for it.
func (h *Handler) RefuseWhilePending(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := auth.ClaimsFromContext(r.Context())
		if !ok {
			apihttp.WriteError(w, http.StatusUnauthorized, apihttp.CodeUnauthorized, "unauthorized")
			return
		}
		st, err := h.repo.Status(r.Context(), claims.UserID)
		if err != nil {
			httplog.FromContext(r.Context()).Error("account: upload check", "err", err)
			apihttp.WriteError(w, http.StatusInternalServerError, apihttp.CodeInternal, "internal error")
			return
		}
		if st.Pending {
			apihttp.WriteError(w, http.StatusForbidden, apihttp.CodeForbidden,
				"this account is scheduled for deletion")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request, act func(userID string) (Status, error)) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		apihttp.WriteError(w, http.StatusUnauthorized, apihttp.CodeUnauthorized, "unauthorized")
		return
	}
	st, err := act(claims.UserID)
	switch {
	case errors.Is(err, ErrTooLate):
		apihttp.WriteError(w, http.StatusConflict, apihttp.CodeAlreadyExists,
			"the date has passed and this account can no longer be restored")
	case err != nil:
		httplog.FromContext(r.Context()).Error("account: deletion", "err", err)
		apihttp.WriteError(w, http.StatusInternalServerError, apihttp.CodeInternal, "internal error")
	default:
		apihttp.WriteJSON(w, http.StatusOK, st)
	}
}
