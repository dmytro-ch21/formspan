package account

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
)

type fakeRepo struct {
	due      []string
	eraseErr map[string]error
	status   Status
	err      error
	calls    []string
}

func (f *fakeRepo) Status(_ context.Context, id string) (Status, error) {
	f.calls = append(f.calls, "status "+id)
	return f.status, f.err
}
func (f *fakeRepo) Request(_ context.Context, id string, grace time.Duration) (Status, error) {
	f.calls = append(f.calls, "request "+id+" "+grace.String())
	return f.status, f.err
}
func (f *fakeRepo) Cancel(_ context.Context, id string) error {
	f.calls = append(f.calls, "cancel "+id)
	return f.err
}
func (f *fakeRepo) Due(context.Context, int) ([]string, error) { return f.due, nil }
func (f *fakeRepo) Erase(_ context.Context, id string, _ DeleteObject) error {
	f.calls = append(f.calls, "erase "+id)
	return f.eraseErr[id]
}
func (f *fakeRepo) Forget(_ context.Context, id string) error {
	f.calls = append(f.calls, "forget "+id)
	return nil
}

type fakeIdentity struct {
	fail map[string]bool
	got  []string
}

func (f *fakeIdentity) Delete(_ context.Context, id string) error {
	f.got = append(f.got, id)
	if f.fail[id] {
		return errors.New("provider down")
	}
	return nil
}

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestTheRequestIsClosedOnlyOnceTheSignInIsGone(t *testing.T) {
	repo := &fakeRepo{due: []string{"ok", "erasefails", "providerfails"},
		eraseErr: map[string]error{"erasefails": errors.New("boom")}}
	identity := &fakeIdentity{fail: map[string]bool{"providerfails": true}}
	NewWorker(repo, identity, nil, quiet).RunOnce(context.Background())
	// The sign-in is never removed while the data is still there.
	if !slices.Equal(identity.got, []string{"ok", "providerfails"}) {
		t.Errorf("sign-ins removed: %v", identity.got)
	}
	want := []string{"erase ok", "forget ok", "erase erasefails", "erase providerfails"}
	if !slices.Equal(repo.calls, want) {
		t.Errorf("calls = %v, want %v", repo.calls, want)
	}
}

func TestWithoutAProviderKeyTheDataGoesAndTheRequestStays(t *testing.T) {
	repo := &fakeRepo{due: []string{"ok"}}
	NewWorker(repo, NewClerk(""), nil, quiet).RunOnce(context.Background())
	if !slices.Equal(repo.calls, []string{"erase ok"}) {
		t.Errorf("calls = %v", repo.calls)
	}
}

func TestClerkDelete(t *testing.T) {
	status := http.StatusOK
	var got string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Method + " " + r.URL.Path + " " + r.Header.Get("Authorization")
		w.WriteHeader(status)
	}))
	defer srv.Close()
	clerk := NewClerk("sk_test_fixture").(*Clerk)
	if clerk.baseURL != "https://api.clerk.com" {
		t.Errorf("base url = %s", clerk.baseURL)
	}
	clerk.baseURL = srv.URL
	for code, ok := range map[int]bool{200: true, 404: true, 401: false, 429: false, 500: false} {
		status = code
		if err := clerk.Delete(context.Background(), "user_1"); (err == nil) != ok {
			t.Errorf("status %d: err = %v", code, err)
		}
	}
	if got != "DELETE /v1/users/user_1 Bearer sk_test_fixture" {
		t.Errorf("request = %q", got)
	}
}

func TestHandlerActsOnTheCallerOnly(t *testing.T) {
	repo := &fakeRepo{}
	h := NewHandler(repo)
	call := func(f http.HandlerFunc, signedIn bool) int {
		req := httptest.NewRequest(http.MethodPost, "/v1/account/deletion?user_id=someone_else", nil)
		if signedIn {
			req = req.WithContext(auth.ContextWithClaims(req.Context(), &auth.Claims{UserID: "me"}))
		}
		rec := httptest.NewRecorder()
		f(rec, req)
		return rec.Code
	}
	for _, f := range []http.HandlerFunc{h.Get, h.Request, h.Cancel} {
		if code := call(f, false); code != http.StatusUnauthorized {
			t.Errorf("signed out: %d", code)
		}
	}
	if len(repo.calls) != 0 {
		t.Fatalf("signed out reached the repository: %v", repo.calls)
	}
	call(h.Get, true)
	call(h.Request, true)
	call(h.Cancel, true)
	want := []string{"status me", "request me " + Grace.String(), "cancel me"}
	if !slices.Equal(repo.calls, want) {
		t.Errorf("calls = %v, want %v", repo.calls, want)
	}
	repo.err = ErrAlreadyErased
	if code := call(h.Cancel, true); code != http.StatusConflict {
		t.Errorf("cancel after erase: %d", code)
	}
	repo.err = errors.New("db")
	if code := call(h.Request, true); code != http.StatusInternalServerError {
		t.Errorf("failure: %d", code)
	}
}
