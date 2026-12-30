package objectstore

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDelete(t *testing.T) {
	status, body := http.StatusNoContent, ""
	var method string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method = r.Method
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	s, err := New(Config{Endpoint: srv.URL, Bucket: "b", AccessKey: "a", SecretKey: "s"})
	if err != nil || s == nil {
		t.Fatalf("store: %v", err)
	}
	for _, c := range []struct {
		status int
		body   string
		ok     bool
	}{
		{204, "", true},
		{404, "<Code>NoSuchKey</Code>", true},
		{404, "<Code>NoSuchBucket</Code>", false},
		{403, "", false},
		{500, "", false},
	} {
		status, body = c.status, c.body
		if err := s.Delete(context.Background(), "k"); (err == nil) != c.ok {
			t.Errorf("%d %s: err = %v", c.status, c.body, err)
		}
	}
	if method != http.MethodDelete {
		t.Errorf("method = %s", method)
	}
}

func TestDeleteErrorsDoNotCarryTheSignedURL(t *testing.T) {
	s, err := New(Config{Endpoint: "http://127.0.0.1:1", Bucket: "b", AccessKey: "a", SecretKey: "s"})
	if err != nil || s == nil {
		t.Fatalf("store: %v", err)
	}
	err = s.Delete(context.Background(), "checkins/user_secretid/2026-01-01.jpg")
	if err == nil || strings.Contains(err.Error(), "secretid") || strings.Contains(err.Error(), "X-Amz") {
		t.Errorf("error = %v", err)
	}
}
