package nutrition

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
)

// maxCursorLen bounds the query parameter before it is decoded. A name is at
// most 120 characters (the column's CHECK), so a cursor this server issued is
// far shorter than this even when every rune is escaped.
const maxCursorLen = 2048

// FoodCursor is the position of the last food on a page: the pair the list is
// ordered by. N587 (#1304).
//
// The position is carried BY VALUE rather than as "after this id", and that is
// load bearing. A by-id cursor has to look the row up again, so a food deleted
// between two pages would leave nothing to compare against, the next page
// would come back empty with no next cursor, and a client that trusts that as
// "you have everything" would drop every food it had not fetched yet.
//
// It is opaque to clients and not a secret or an authorization: every query
// that reads it is still scoped by user_id, so a forged one can only move a
// caller around inside their own list.
type FoodCursor struct {
	Name string `json:"n"`
	ID   string `json:"i"`
}

func (c FoodCursor) Encode() string {
	b, err := json.Marshal(c)
	if err != nil {
		return "" // two strings cannot fail to marshal
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// ParseFoodCursor reads a cursor this server issued. Anything else is
// ErrInvalidInput: a value that reached Postgres unchecked (a non-UUID id, a
// NUL byte in the name) would surface as a 500.
func ParseFoodCursor(raw string) (*FoodCursor, error) {
	bad := fmt.Errorf("%w: cursor is not one this server issued", ErrInvalidInput)
	if len(raw) > maxCursorLen {
		return nil, bad
	}
	b, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return nil, bad
	}
	var c FoodCursor
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, bad
	}
	if !isUUID(c.ID) || strings.ContainsRune(c.Name, 0) {
		return nil, bad
	}
	return &c, nil
}
