package recap

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/modules/accomplishment"
	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

// Flags is the server-side gate; featureflag.PostgresRepository satisfies it.
type Flags interface {
	Enabled(ctx context.Context, key string) (bool, error)
}

type Handler struct {
	repo  Repository
	flags Flags
	now   func() time.Time
}

func NewHandler(repo Repository, flags Flags) *Handler {
	return &Handler{repo: repo, flags: flags, now: time.Now}
}

// Get returns the caller's recap for a finished year, or for the running one
// once an admin has opened it.
//
// "There is no recap" is one answer, 404, whether the feature is off, the year
// has not finished where the athlete is, or there is too little to show. A
// client offers no entry point for any of them.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	on, err := h.flags.Enabled(r.Context(), FlagKey)
	if err != nil {
		apihttp.WriteInternal(w, r, "recap", err)
		return
	}
	if !on {
		notFound(w)
		return
	}

	tz := r.URL.Query().Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	loc, ok := accomplishment.ParseZone(tz)
	if !ok {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"tz must be an IANA timezone name, e.g. Europe/Berlin")
		return
	}
	year, err := strconv.Atoi(r.PathValue("year"))
	if err != nil || year < 2000 || year > 9999 {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "year must be a four-digit year")
		return
	}

	end := time.Date(year+1, 1, 1, 0, 0, 0, 0, loc)
	if year < FirstYear {
		notFound(w)
		return
	}
	if h.now().Before(end) {
		// An admin may open the year that is running (release.go). One that has
		// not started yet has nothing to open.
		early := false
		if year <= h.now().In(loc).Year() {
			if early, err = h.flags.Enabled(r.Context(), EarlyKey(year)); err != nil {
				apihttp.WriteInternal(w, r, "recap", err)
				return
			}
		}
		if !early {
			notFound(w)
			return
		}
	}
	start := time.Date(year, 1, 1, 0, 0, 0, 0, loc)
	sessions, err := h.repo.EndedSessions(r.Context(), claims.UserID, start, end)
	if err != nil {
		apihttp.WriteInternal(w, r, "recap", err)
		return
	}
	rec, ok := Build(year, loc, sessions)
	if !ok {
		notFound(w)
		return
	}
	facts, err := h.repo.Facts(r.Context(), claims.UserID, year, start, end)
	if err != nil {
		apihttp.WriteInternal(w, r, "recap", err)
		return
	}
	rec.AddFacts(loc, sessions, facts)
	apihttp.WriteJSON(w, http.StatusOK, rec)
}

func notFound(w http.ResponseWriter) {
	apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "no recap for that year")
}
