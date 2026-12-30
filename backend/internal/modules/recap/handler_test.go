package recap

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

type fakeRepo struct {
	sessions  []Session
	userID    string
	from, to  time.Time
	facts     Facts
	factsFor  string
	factsYear int
	factsFrom time.Time
	factsTo   time.Time
}

func (f *fakeRepo) Facts(_ context.Context, userID string, year int, from, to time.Time) (Facts, error) {
	f.factsFor, f.factsYear, f.factsFrom, f.factsTo = userID, year, from, to
	return f.facts, nil
}

func (f *fakeRepo) EndedSessions(_ context.Context, userID string, from, to time.Time) ([]Session, error) {
	f.userID, f.from, f.to = userID, from, to
	return f.sessions, nil
}

type flag struct {
	on  bool
	err error
}

func (f flag) Enabled(_ context.Context, key string) (bool, error) {
	return f.on && key == FlagKey, f.err
}

func get(h *Handler, year, query string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("GET", "/v1/recaps/"+year+query, nil)
	req.SetPathValue("year", year)
	req = req.WithContext(auth.ContextWithClaims(req.Context(), &auth.Claims{UserID: "user_recap"}))
	w := httptest.NewRecorder()
	h.Get(w, req)
	return w
}

func handler(repo Repository, f flag, now time.Time) *Handler {
	h := NewHandler(repo, f)
	h.now = func() time.Time { return now }
	return h
}

func TestGet(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	newYear := time.Date(2027, 1, 1, 0, 30, 0, 0, berlin)
	eve := time.Date(2026, 12, 31, 23, 30, 0, 0, berlin)
	three := weekly(60, 60, 60)
	for _, c := range []struct {
		name, year, query string
		flag              flag
		now               time.Time
		sessions          []Session
		want              int
	}{
		{"ready", "2026", "?tz=Europe/Berlin", flag{on: true}, newYear, three, 200},
		{"flag off", "2026", "?tz=Europe/Berlin", flag{}, newYear, three, 404},
		{"before the first recap year", "2025", "?tz=Europe/Berlin", flag{on: true}, newYear, three, 404},
		{"year not over there", "2026", "?tz=Europe/Berlin", flag{on: true}, eve, three, 404},
		// The same instant is already the new year in Auckland.
		{"year over in Auckland", "2026", "?tz=Pacific/Auckland", flag{on: true}, eve, three, 200},
		{"too few", "2026", "?tz=Europe/Berlin", flag{on: true}, newYear, three[:2], 404},
		{"bad zone", "2026", "?tz=Mars", flag{on: true}, newYear, three, 400},
		{"bad year", "soon", "", flag{on: true}, newYear, three, 400},
		{"flag lookup fails", "2026", "", flag{err: errors.New("db")}, newYear, three, 500},
	} {
		repo := &fakeRepo{sessions: c.sessions}
		if w := get(handler(repo, c.flag, c.now), c.year, c.query); w.Code != c.want {
			t.Errorf("%s: %d %s", c.name, w.Code, w.Body)
		}
	}
}

// The repository is asked for the caller's own year, in the caller's zone.
func TestGetAsksForTheCallersLocalYear(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	repo := &fakeRepo{sessions: weekly(60, 60, 60)}
	w := get(handler(repo, flag{on: true}, time.Date(2027, 1, 2, 0, 0, 0, 0, berlin)), "2026", "?tz=Europe/Berlin")
	if repo.userID != "user_recap" ||
		!repo.from.Equal(time.Date(2026, 1, 1, 0, 0, 0, 0, berlin)) ||
		!repo.to.Equal(time.Date(2027, 1, 1, 0, 0, 0, 0, berlin)) {
		t.Errorf("asked for %s %s..%s", repo.userID, repo.from, repo.to)
	}

	// A recap carries training time and nothing about the body, place or notes.
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if got := slices.Sorted(maps.Keys(body)); !slices.Equal(got, []string{
		"badges", "edition", "from", "game", "iron", "mat", "promotion", "ridge", "to", "totals", "year",
	}) {
		t.Errorf("keys = %v", got)
	}
	// The cards are read for the same athlete, and absent ones are null.
	if repo.factsFor != "user_recap" || body["mat"] != nil || body["promotion"] != nil {
		t.Errorf("facts for %q: %v", repo.factsFor, body)
	}
}

func TestGetServesTheCardsForThatYear(t *testing.T) {
	repo := &fakeRepo{
		sessions: weekly(60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60),
		facts:    Facts{Promotion: &Promotion{Belt: "blue", PromotedOn: "2026-05-01"}},
	}
	w := get(handler(repo, flag{on: true}, time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC)), "2026", "")
	var body Recap
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	// Twelve hour-long mat sessions: the card is filled from the same sessions.
	if body.Promotion == nil || body.Promotion.Belt != "blue" || body.Mat == nil || body.Mat.Minutes != 720 {
		t.Errorf("cards: %+v", body)
	}
	if repo.factsYear != 2026 || !repo.factsFrom.Equal(repo.from) || !repo.factsTo.Equal(repo.to) {
		t.Errorf("facts for %d, %s..%s", repo.factsYear, repo.factsFrom, repo.factsTo)
	}
}

// Nothing in the response says that there are badges not earned: the list holds
// the earned ones, each with these four fields, and is empty otherwise.
func TestGetNamesOnlyEarnedBadges(t *testing.T) {
	berlin := zone(t, "Europe/Berlin")
	after := time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC)
	read := func(f Facts) []map[string]any {
		t.Helper()
		repo := &fakeRepo{sessions: weekly(60, 60, 60), facts: f}
		w := get(handler(repo, flag{on: true}, after), "2026", "?tz=Europe/Berlin")
		var body struct {
			Badges []map[string]any `json:"badges"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Badges == nil {
			t.Fatalf("badges is not a list: %s", w.Body)
		}
		return body.Badges
	}
	if got := read(Facts{}); len(got) != 0 {
		t.Errorf("nothing earned: %v", got)
	}
	// Dated where the athlete is: already 2026 in Berlin.
	got := read(Facts{FirstLanding: &Proof{SessionID: "s1", StartedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, berlin)}})
	if len(got) != 1 {
		t.Fatalf("one earned: %v", got)
	}
	if keys := slices.Sorted(maps.Keys(got[0])); !slices.Equal(keys, []string{"achieved_on", "basis", "kind", "session_id"}) {
		t.Errorf("keys = %v", keys)
	}
	if got[0]["achieved_on"] != "2026-01-01" {
		t.Errorf("day = %v", got[0]["achieved_on"])
	}
}
