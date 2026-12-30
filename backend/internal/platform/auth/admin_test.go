package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// What every /v1/admin route is wrapped in: a valid token is not enough.
func TestRequireAdminRefusesASignedInAthlete(t *testing.T) {
	v, key := verifierWithKeys(t)
	v.adminUserIDs = map[string]bool{"user_admin": true}
	for user, want := range map[string]int{
		"user_admin":   http.StatusOK,
		"user_athlete": http.StatusForbidden,
		"":             http.StatusUnauthorized, // no token at all
	} {
		reached := false
		h := v.RequireAdmin(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
		req := httptest.NewRequest(http.MethodPut, "/v1/admin/recap", nil)
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+signedFor(t, key, user))
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want || reached != (want == http.StatusOK) {
			t.Errorf("%q: got %d, handler reached %v", user, w.Code, reached)
		}
	}
}
