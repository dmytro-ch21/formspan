package nutrition

import (
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

func TestFoodCursorRoundTripsTheSortPair(t *testing.T) {
	for _, name := range []string{"Chicken thigh", `100% "whole" \ milk`, "Кефір 🥛", ""} {
		in := FoodCursor{Name: name, ID: "77777777-7777-4777-8777-777777777777"}
		out, err := ParseFoodCursor(in.Encode())
		if err != nil {
			t.Fatalf("parse %q: %v", name, err)
		}
		if *out != in {
			t.Fatalf("round trip changed %+v into %+v", in, *out)
		}
	}
}

// Every one of these would otherwise reach Postgres and come back as a 500, or
// silently restart the list from the top.
func TestFoodCursorRefusesWhatThisServerDidNotIssue(t *testing.T) {
	enc := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	for label, raw := range map[string]string{
		"not base64":    "!!!",
		"not json":      enc("chicken"),
		"no id":         enc(`{"n":"a"}`),
		"non-uuid id":   enc(`{"n":"a","i":"1; DROP TABLE"}`),
		"nul in name":   enc(`{"n":"a\u0000b","i":"77777777-7777-4777-8777-777777777777"}`),
		"over the cap":  enc(`{"n":"` + strings.Repeat("a", maxCursorLen) + `","i":"77777777-7777-4777-8777-777777777777"}`),
		"json wrong ty": enc(`{"n":1,"i":"77777777-7777-4777-8777-777777777777"}`),
	} {
		if _, err := ParseFoodCursor(raw); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("%s: err = %v, want ErrInvalidInput", label, err)
		}
	}
}
