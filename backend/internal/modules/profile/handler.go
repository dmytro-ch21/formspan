package profile

import (
	"errors"
	"net/http"
	"strings"

	"github.com/dmytro-ch21/vola/backend/internal/platform/discipline"

	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
	"github.com/dmytro-ch21/vola/backend/internal/platform/objectstore"
)

type Handler struct {
	repo Repository
	// store is nil when object storage is not configured — a supported state
	// (local dev, CI), same as body.Handler. The avatar endpoints then say so
	// rather than failing in a way that looks like a bug; every other route
	// here does not touch it at all.
	store *objectstore.Store
}

func NewHandler(repo Repository, store *objectstore.Store) *Handler {
	return &Handler{repo: repo, store: store}
}

// maxProfileBody bounds every plain-JSON profile request before it is
// buffered (N164/#541). Every body in this file is a handful of short
// fields — the same 8 KiB `plan`/`session`/`theme` already use for a
// comparably-shaped body — including SetModules's map, which is bounded in
// practice by the size of the discipline registry, not by anything a caller
// controls.
const maxProfileBody = 8 << 10

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	p, err := h.repo.Get(r.Context(), claims.UserID)
	if err != nil {
		writeError(w, r, err)
		return
	}
	h.present(r, p)
	apihttp.WriteJSON(w, http.StatusOK, p)
}

type createRequest struct {
	DisplayName *string  `json:"display_name"`
	DateOfBirth *string  `json:"date_of_birth"`
	Sex         *string  `json:"sex"`
	HeightCM    *float64 `json:"height_cm"`
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req createRequest
	if err := apihttp.DecodeJSON(w, r, maxProfileBody, &req); err != nil {
		return
	}

	if !ValidHeightCM(req.HeightCM) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"height must be between 50 and 260 cm")
		return
	}
	p, err := h.repo.Create(r.Context(), claims.UserID, NewProfile{
		DisplayName: req.DisplayName,
		DateOfBirth: req.DateOfBirth,
		Sex:         req.Sex,
		HeightCM:    req.HeightCM,
	})
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusCreated, p)
}

// ExerciseUnits returns the caller's per-exercise overrides as a map.
func (h *Handler) ExerciseUnits(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	units, err := h.repo.ListExerciseUnits(r.Context(), claims.UserID)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"exercise_units": units})
}

// Modules returns the discipline registry merged with this user's choices.
//
// The registry AND the enablement in one response, on purpose: a client needs
// both to render anything (labels and capabilities from the registry, on/off
// from the user), and splitting them would mean two requests before the nav
// bar can draw — which on mobile is a visible rearrangement after first paint.
func (h *Handler) Modules(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	stored, err := h.repo.ListModules(r.Context(), claims.UserID)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"modules": ModulesFor(stored)})
}

// setModulesRequest is a sparse map: {"bjj": false} toggles one module and
// leaves the rest alone. Not a full replacement, so two clients editing
// different toggles can't clobber each other.
type setModulesRequest map[string]bool

// SetModules toggles one or more modules for the caller.
func (h *Handler) SetModules(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req setModulesRequest
	if err := apihttp.DecodeJSON(w, r, maxProfileBody, &req); err != nil {
		return
	}
	if len(req) == 0 {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"at least one module is required")
		return
	}
	// Validate against the registry, not the database. An unknown key stored
	// here would be inert rather than harmful, but accepting it silently means
	// a client typo looks like it worked and the toggle never appears.
	for key := range req {
		if !discipline.Valid(key) {
			apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
				"unknown module: "+key)
			return
		}
	}

	if err := h.repo.SetModules(r.Context(), claims.UserID, req); err != nil {
		writeError(w, r, err)
		return
	}

	// Return the full merged set, not just what changed: the client's next
	// render needs every module anyway, and a 204 would force a second GET.
	stored, err := h.repo.ListModules(r.Context(), claims.UserID)
	if err != nil {
		writeError(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, map[string]any{"modules": ModulesFor(stored)})
}

type setExerciseUnitRequest struct {
	// Null or empty clears the override, falling back to the profile default.
	UnitSystem *string `json:"unit_system"`
}

func (h *Handler) SetExerciseUnit(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	exerciseID := r.PathValue("exerciseID")
	if exerciseID == "" {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, "exercise id is required")
		return
	}

	var req setExerciseUnitRequest
	if err := apihttp.DecodeJSON(w, r, maxProfileBody, &req); err != nil {
		return
	}
	unit := ""
	if req.UnitSystem != nil {
		unit = *req.UnitSystem
	}
	if unit != "" && !ValidUnitSystem(unit) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"unit_system must be metric or imperial")
		return
	}

	if err := h.repo.SetExerciseUnit(r.Context(), claims.UserID, exerciseID, unit); err != nil {
		writeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type updateRequest struct {
	Username    *string  `json:"username"`
	DisplayName *string  `json:"display_name"`
	DateOfBirth *string  `json:"date_of_birth"`
	Sex         *string  `json:"sex"`
	HeightCM    *float64 `json:"height_cm"`
	UnitSystem  *string  `json:"unit_system"`
	// FoodUnit is "g" or "oz". Absent means unchanged, like every other field
	// here — and note that means a client cannot clear it back to null, i.e.
	// back to "derive from unit_system". Deliberate: nothing in the UI offers
	// that, and a tri-state toggle answers a question nobody asks.
	FoodUnit    *string `json:"food_unit"`
	TrackEffort *bool   `json:"track_effort"`
	// Off by default and the only switch that makes training readable by
	// another athlete. Absent means "leave it alone", like every other field
	// here — a PATCH that omits it can never silently publish anything.
	ShareTrainingWithFriends *bool `json:"share_training_with_friends"`
	// How much of a shared session travels — see the profile struct. Absent
	// means unchanged here too, so no PATCH can widen a disclosure it did not
	// name.
	ShareTrainingDetails *bool `json:"share_training_details"`
	// Daily movement outside logged training. Absent means unchanged, so a
	// client that knows nothing about this field cannot clear it — which is
	// what lets the mobile and web target screens PATCH one key each without
	// sending a profile they never read.
	ActivityLevel *string `json:"activity_level"`
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())

	var req updateRequest
	if err := apihttp.DecodeJSON(w, r, maxProfileBody, &req); err != nil {
		return
	}

	if req.Username != nil {
		// Trimmed BEFORE validation: mobile keyboards append spaces
		// routinely, and "dmytro " earning a format 400 would be the most
		// common claim failure in practice. Only whitespace is normalised
		// here — case is the client's job, because silently lowercasing
		// would store something other than what the caller sent.
		trimmed := strings.TrimSpace(*req.Username)
		req.Username = &trimmed
	}
	if req.Username != nil && !ValidUsername(*req.Username) {
		// One message for format and reserved alike, stating the rule rather
		// than which clause failed: "admin is reserved" invites walking the
		// reserved list, and the format is the useful half to teach anyway.
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"username must be 3-30 characters of a-z, 0-9 or _, start with a letter, and not be a reserved word")
		return
	}
	if req.UnitSystem != nil && !ValidUnitSystem(*req.UnitSystem) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"unit_system must be metric or imperial")
		return
	}
	if req.FoodUnit != nil && !ValidFoodUnit(*req.FoodUnit) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"food_unit must be g or oz")
		return
	}

	if req.ActivityLevel != nil && !ValidActivityLevel(*req.ActivityLevel) {
		// Refused rather than silently coerced to the default. A PATCH that
		// stored `light` for a typo'd `moderate` would hand back a 200 naming
		// a level the caller never asked for, and the client would cache it as
		// the athlete's own choice.
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"activity_level must be sedentary, light or active")
		return
	}

	if !ValidHeightCM(req.HeightCM) {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"height must be between 50 and 260 cm")
		return
	}
	p, err := h.repo.Update(r.Context(), claims.UserID, ProfileUpdate{
		Username:                 req.Username,
		DisplayName:              req.DisplayName,
		DateOfBirth:              req.DateOfBirth,
		Sex:                      req.Sex,
		HeightCM:                 req.HeightCM,
		UnitSystem:               req.UnitSystem,
		FoodUnit:                 req.FoodUnit,
		TrackEffort:              req.TrackEffort,
		ShareTrainingWithFriends: req.ShareTrainingWithFriends,
		ShareTrainingDetails:     req.ShareTrainingDetails,
		ActivityLevel:            req.ActivityLevel,
	})
	if err != nil {
		writeError(w, r, err)
		return
	}
	h.present(r, p)
	apihttp.WriteJSON(w, http.StatusOK, p)
}

// writeError maps domain errors to the shared error response shape. Anything
// unmapped is treated as internal: the real error is logged server-side but
// never sent to the client, to avoid leaking implementation details (e.g.
// raw database errors) over the wire.
func writeError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrUsernameTaken):
		// 409 with the already_exists code — the code vocabulary is part of
		// the contract and this is what it means; the message carries the
		// specific fact. Confirming a handle is taken is inherent to unique
		// handles and was accepted when usernames were chosen over invite
		// codes.
		apihttp.WriteError(w, http.StatusConflict, apihttp.CodeAlreadyExists,
			"that username is taken")
	case errors.Is(err, ErrNotFound):
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, err.Error())
	case errors.Is(err, ErrAlreadyExists):
		apihttp.WriteError(w, http.StatusConflict, apihttp.CodeAlreadyExists, err.Error())
	case errors.Is(err, ErrInvalidInput):
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput, err.Error())
	default:
		apihttp.WriteInternal(w, r, "profile", err)
	}
}

// Lookup resolves a handle to its public card — the first endpoint that shows
// one athlete to another, which is why it returns PublicProfile and could not
// return Profile even by accident.
//
// Absent, invalid-format and reserved handles all answer the SAME 404: none
// of the three can be a person, and distinguishing them teaches a prober the
// format and the reserved list one probe at a time. The caller's identity is
// not read — RequireAuth on the route is the gate, and gating lookup behind
// sign-in is what keeps handle scraping at account speed rather than
// anonymous speed.
func (h *Handler) Lookup(w http.ResponseWriter, r *http.Request) {
	// Lowercased before anything else: handles are canonical lowercase, and
	// GET /v1/users/Dmytro failing to find dmytro would read as broken to
	// every human who typed it.
	u := strings.ToLower(strings.TrimSpace(r.PathValue("username")))
	if !CouldBeSomeone(u) {
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "no such user")
		return
	}
	p, err := h.repo.GetByUsername(r.Context(), u)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "no such user")
			return
		}
		writeError(w, r, err)
		return
	}
	h.presentPublic(r, p)
	apihttp.WriteJSON(w, http.StatusOK, p)
}

// CouldBeSomeone reports whether a lowercased handle can belong to a person.
func CouldBeSomeone(u string) bool {
	return usernamePattern.MatchString(u) && !reservedUsernames[u] && !impersonates(u)
}
