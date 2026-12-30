package nutrition

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

// N587 (#1304). The phone builds its whole saved-food cache, shared food
// included, by walking these pages and then deleting whatever it did not see.
// So a row dropped at a page boundary is not a cosmetic bug: it disappears from
// the athlete's phone.

// pageNames are chosen so the boundaries fall where a keyset goes wrong:
// three rows share a lower-cased name, so only the id separates them.
var pageNames = []string{"apple", "Banana", "banana", "BANANA", "cherry", "date", "egg"}

func seedPages(t *testing.T, r *PostgresRepository, userID string) map[string]bool {
	t.Helper()
	ids := map[string]bool{}
	for i, name := range pageNames {
		id := fmt.Sprintf("a5870000-0000-4000-8000-%012d", i+1)
		f := aFood(id, name, 100)
		f.UserID = userID
		if _, err := r.SaveFood(ctx(), f); err != nil {
			t.Fatalf("save %q: %v", name, err)
		}
		ids[id] = true
	}
	return ids
}

func TestFoodPagesReturnEveryRowExactlyOnce(t *testing.T) {
	r := repoFor(t, uid, other)
	want := seedPages(t, r, uid)
	theirs := aFood("a5870000-0000-4000-8000-0000000000ff", "banana", 100)
	theirs.UserID = other
	if _, err := r.SaveFood(ctx(), theirs); err != nil {
		t.Fatalf("save theirs: %v", err)
	}

	// Every page size up to past the end, so each boundary is exercised,
	// including the exact-multiple one where an off-by-one shows as an empty
	// trailing page or a missing last row.
	for size := 1; size <= len(want)+1; size++ {
		seen := map[string]bool{}
		var after *FoodCursor
		pages := 0
		for {
			got, next, err := r.ListFoods(ctx(), uid, "", after, size)
			if err != nil {
				t.Fatalf("size %d: %v", size, err)
			}
			pages++
			if len(got) > size || len(got) == 0 {
				t.Fatalf("size %d: page of %d rows", size, len(got))
			}
			for _, f := range got {
				if seen[f.ID] {
					t.Fatalf("size %d: %s returned twice", size, f.ID)
				}
				if !want[f.ID] {
					t.Fatalf("size %d: returned %s, which is not this athlete's", size, f.ID)
				}
				seen[f.ID] = true
			}
			if next == nil {
				break
			}
			// Through the wire format, as a client would send it back.
			if after, err = ParseFoodCursor(next.Encode()); err != nil {
				t.Fatalf("size %d: own cursor refused: %v", size, err)
			}
			if pages > len(want) {
				t.Fatalf("size %d: the cursor is not advancing", size)
			}
		}
		if len(seen) != len(want) {
			t.Fatalf("size %d: saw %d of %d foods", size, len(seen), len(want))
		}
		if wantPages := (len(want) + size - 1) / size; pages != wantPages {
			t.Fatalf("size %d: %d pages, want %d", size, pages, wantPages)
		}
	}
}

func TestAFoodPageOfNothingIsEmptyRatherThanAPanic(t *testing.T) {
	r := repoFor(t, uid)
	seedPages(t, r, uid)
	got, next, err := r.ListFoods(ctx(), uid, "", nil, 0)
	if err != nil || len(got) != 0 || next != nil {
		t.Fatalf("got %d rows, next=%v, err=%v", len(got), next, err)
	}
}

// The reason the cursor is a value and the query a keyset: deleting the food a
// page ended on must neither skip its neighbour nor end the list early.
func TestFoodPagesSurviveADeleteAtTheBoundary(t *testing.T) {
	r := repoFor(t, uid)
	want := seedPages(t, r, uid)

	first, next, err := r.ListFoods(ctx(), uid, "", nil, 3)
	if err != nil || next == nil {
		t.Fatalf("first page: next=%v err=%v", next, err)
	}
	if err := r.DeleteFood(ctx(), uid, first[2].ID); err != nil {
		t.Fatalf("delete: %v", err)
	}
	rest, _, err := r.ListFoods(ctx(), uid, "", next, 50)
	if err != nil {
		t.Fatalf("rest: %v", err)
	}
	if len(rest) != len(want)-3 {
		t.Fatalf("got %d rows after the boundary, want %d", len(rest), len(want)-3)
	}
}

func TestListFoodsHandlerCarriesTheCursor(t *testing.T) {
	r := repoFor(t, uid)
	want := seedPages(t, r, uid)
	h := NewHandler(r)

	get := func(query string) (int, map[string]json.RawMessage) {
		t.Helper()
		rec := httptest.NewRecorder()
		h.ListFoods(rec, withClaims(httptest.NewRequest(http.MethodGet, "/v1/nutrition/foods"+query, nil), uid))
		body := map[string]json.RawMessage{}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode %s: %v", rec.Body.String(), err)
		}
		return rec.Code, body
	}

	seen, query := 0, "?limit=3"
	for pages := 0; ; pages++ {
		code, body := get(query)
		if code != http.StatusOK {
			t.Fatalf("status %d", code)
		}
		var foods []Food
		if err := json.Unmarshal(body["foods"], &foods); err != nil {
			t.Fatalf("foods: %v", err)
		}
		seen += len(foods)
		raw, present := body["next_cursor"]
		if !present {
			t.Fatal("next_cursor must be present, null on the last page")
		}
		if string(raw) == "null" {
			break
		}
		var cursor string
		if err := json.Unmarshal(raw, &cursor); err != nil {
			t.Fatalf("cursor: %v", err)
		}
		query = "?limit=3&cursor=" + url.QueryEscape(cursor)
		if pages > len(want) {
			t.Fatal("the cursor is not advancing")
		}
	}
	if seen != len(want) {
		t.Fatalf("saw %d of %d", seen, len(want))
	}

	if code, _ := get("?cursor=nonsense"); code != http.StatusBadRequest {
		t.Fatalf("a junk cursor answered %d, want 400", code)
	}
}
