package recap

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

// The three things an admin can choose for a year's recap (N601).
const (
	ReleaseOff       = "off"       // no recap, any year
	ReleaseScheduled = "scheduled" // a year opens when it ends
	ReleaseLive      = "live"      // the current year is open before it ends
)

// EarlyKey is the switch that opens one year before it has ended. It names the
// year, so "live" chosen in December never carries into the next one.
func EarlyKey(year int) string { return fmt.Sprintf("%s_early_%d", FlagKey, year) }

// Switches is the write side of Flags.
type Switches interface {
	Flags
	Set(ctx context.Context, key string, enabled bool, description string) error
}

// Release is what the admin console shows.
type Release struct {
	State string `json:"state"`
	// Year is the one "live" would open early.
	Year int `json:"year"`
}

type ReleaseHandler struct {
	switches Switches
	now      func() time.Time
}

func NewReleaseHandler(switches Switches) *ReleaseHandler {
	return &ReleaseHandler{switches: switches, now: time.Now}
}

// Get reports the current choice. Mounted behind RequireAdmin.
func (h *ReleaseHandler) Get(w http.ResponseWriter, r *http.Request) {
	release, err := h.read(r.Context())
	if err != nil {
		apihttp.WriteInternal(w, r, "recap", err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, release)
}

// Put changes it. Mounted behind RequireAdmin.
func (h *ReleaseHandler) Put(w http.ResponseWriter, r *http.Request) {
	var body struct {
		State string `json:"state"`
		Year  int    `json:"year"`
	}
	if err := apihttp.DecodeJSON(w, r, 1<<10, &body); err != nil {
		return
	}
	year := h.year()
	// The year the admin was looking at, so a page left open over New Year
	// cannot open the next one.
	if body.Year != year {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			fmt.Sprintf("year must be %d; reload the page", year))
		return
	}

	type change struct {
		key, description string
		on               bool
	}
	main := func(on bool) change { return change{FlagKey, "Year recap is available", on} }
	early := func(on bool) change {
		return change{EarlyKey(year), fmt.Sprintf("The %d year recap is open before the year ends", year), on}
	}
	// Ordered so that a failure between the two writes leaves less open, never more.
	var changes []change
	switch body.State {
	case ReleaseOff:
		changes = []change{main(false), early(false)}
	case ReleaseScheduled:
		changes = []change{early(false), main(true)}
	case ReleaseLive:
		changes = []change{main(true), early(true)}
	default:
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"state must be off, scheduled or live")
		return
	}
	for _, c := range changes {
		if err := h.switches.Set(r.Context(), c.key, c.on, c.description); err != nil {
			apihttp.WriteInternal(w, r, "recap", err)
			return
		}
	}
	claims, _ := auth.ClaimsFromContext(r.Context())
	log.Printf("recap: %d release set to %s by %s", year, body.State, claims.UserID)
	apihttp.WriteJSON(w, http.StatusOK, Release{State: body.State, Year: year})
}

func (h *ReleaseHandler) year() int { return h.now().UTC().Year() }

func (h *ReleaseHandler) read(ctx context.Context) (Release, error) {
	release := Release{State: ReleaseOff, Year: h.year()}
	on, err := h.switches.Enabled(ctx, FlagKey)
	if err != nil || !on {
		return release, err
	}
	early, err := h.switches.Enabled(ctx, EarlyKey(release.Year))
	if err != nil {
		return release, err
	}
	release.State = ReleaseScheduled
	if early {
		release.State = ReleaseLive
	}
	return release, nil
}
