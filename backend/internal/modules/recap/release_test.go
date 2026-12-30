package recap

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

// switches is an in-memory flag table that can be told to fail on one key.
type switches struct {
	on     map[string]bool
	failOn string
}

func (s *switches) Enabled(_ context.Context, key string) (bool, error) { return s.on[key], nil }

func (s *switches) Set(_ context.Context, key string, on bool, _ string) error {
	if key == s.failOn {
		return errors.New("boom")
	}
	s.on[key] = on
	return nil
}

var december = time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)

func release(s *switches) *ReleaseHandler {
	h := NewReleaseHandler(s)
	h.now = func() time.Time { return december }
	return h
}

func put(h *ReleaseHandler, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("PUT", "/v1/admin/recap", strings.NewReader(body))
	req = req.WithContext(auth.ContextWithClaims(req.Context(), &auth.Claims{UserID: "user_admin"}))
	w := httptest.NewRecorder()
	h.Put(w, req)
	return w
}

func state(t *testing.T, h *ReleaseHandler) Release {
	t.Helper()
	w := httptest.NewRecorder()
	h.Get(w, httptest.NewRequest("GET", "/v1/admin/recap", nil))
	var got Release
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatalf("get: %d %s", w.Code, w.Body)
	}
	return got
}

// What the admin chooses is what the athlete's request gets, for the running
// year and for a finished one.
func TestReleaseChoiceReachesTheAthlete(t *testing.T) {
	s := &switches{on: map[string]bool{}}
	admin := release(s)
	athlete := NewHandler(&fakeRepo{sessions: weekly(60, 60, 60)}, s)
	code := func(now time.Time, year string) int {
		athlete.now = func() time.Time { return now }
		return get(athlete, year, "?tz=UTC").Code
	}
	nextMarch := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)

	for _, c := range []struct {
		state                    string
		inDecember, afterNewYear int
	}{
		{ReleaseScheduled, 404, 200},
		{ReleaseLive, 200, 200},
		{ReleaseOff, 404, 404},
		{ReleaseScheduled, 404, 200}, // back from off, and "live" is forgotten
	} {
		if w := put(admin, `{"state":"`+c.state+`","year":2026}`); w.Code != 200 {
			t.Fatalf("%s: %d %s", c.state, w.Code, w.Body)
		}
		if got := state(t, admin); got.State != c.state || got.Year != 2026 {
			t.Errorf("after %s, read back %+v", c.state, got)
		}
		if got := code(december, "2026"); got != c.inDecember {
			t.Errorf("%s: December request got %d, want %d", c.state, got, c.inDecember)
		}
		if got := code(nextMarch, "2026"); got != c.afterNewYear {
			t.Errorf("%s: after New Year got %d, want %d", c.state, got, c.afterNewYear)
		}
	}

	// "Live" names its year: 2026 open early must not open 2027 in March.
	put(admin, `{"state":"live","year":2026}`)
	if got := code(nextMarch, "2027"); got != 404 {
		t.Errorf("2027 opened by the 2026 choice: %d", got)
	}
}

func TestReleaseRefuses(t *testing.T) {
	for name, body := range map[string]string{
		"unknown state": `{"state":"on","year":2026}`,
		"another year":  `{"state":"live","year":2027}`,
		"not JSON":      `live`,
	} {
		s := &switches{on: map[string]bool{}}
		if w := put(release(s), body); w.Code != 400 || len(s.on) != 0 {
			t.Errorf("%s: %d, changed %v", name, w.Code, s.on)
		}
	}
}

// A failure between the two writes must not leave more open than before.
func TestReleasePartialWriteStaysClosed(t *testing.T) {
	s := &switches{on: map[string]bool{}, failOn: EarlyKey(2026)}
	if w := put(release(s), `{"state":"live","year":2026}`); w.Code != 500 {
		t.Fatalf("live: %d", w.Code)
	}
	if s.on[EarlyKey(2026)] {
		t.Error("opened early despite the failure")
	}
	s = &switches{on: map[string]bool{}, failOn: FlagKey}
	if w := put(release(s), `{"state":"live","year":2026}`); w.Code != 500 || s.on[EarlyKey(2026)] {
		t.Errorf("live with the main switch failing: %d %v", w.Code, s.on)
	}
}
