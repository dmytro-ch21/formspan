package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The allowlist behind every /v1/admin route: being signed in is not enough.
func TestOnlyAllowlistedUsersPassTheAdminCheck(t *testing.T) {
	v := &Verifier{adminUserIDs: map[string]bool{"user_admin": true}}
	for user, want := range map[string]int{"user_admin": http.StatusOK, "user_athlete": http.StatusForbidden, "": http.StatusForbidden} {
		reached := false
		h := v.requireAdminClaims(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
		req := httptest.NewRequest("PUT", "/v1/admin/recap", nil)
		req = req.WithContext(ContextWithClaims(req.Context(), &Claims{UserID: user}))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want || reached != (want == http.StatusOK) {
			t.Errorf("%q: got %d, handler reached %v", user, w.Code, reached)
		}
	}
}
