// Package account deletes an athlete's account: it records the request, keeps
// it cancellable for Grace, then erases everything stored under their id and
// removes their sign-in identity (N600).
package account

import (
	"context"
	"errors"
	"time"
)

// Grace is how long a requested deletion can still be cancelled.
const Grace = 30 * 24 * time.Hour

// Status is where an account's deletion stands. The zero value is an account
// nobody has asked to delete.
type Status struct {
	Pending     bool       `json:"pending"`
	RequestedAt *time.Time `json:"requested_at,omitempty"`
	DueAt       *time.Time `json:"due_at,omitempty"`
	// Erased means the data is gone and only the sign-in identity remains to
	// be removed: there is nothing left to restore.
	Erased bool `json:"erased"`
}

var (
	ErrAlreadyErased = errors.New("account: data already erased")
	// ErrNotDue is returned by Erase when there is nothing to do: cancelled,
	// not yet due, or another instance holds it.
	ErrNotDue = errors.New("account: not due")
)

// DeleteObject removes one stored file. A missing file is success.
type DeleteObject func(ctx context.Context, key string) error

type Repository interface {
	Status(ctx context.Context, userID string) (Status, error)
	// Request schedules deletion. Asking again keeps the first date.
	Request(ctx context.Context, userID string, grace time.Duration) (Status, error)
	Cancel(ctx context.Context, userID string) error
	// Due lists accounts whose grace has run out, least recently tried first.
	Due(ctx context.Context, limit int) ([]string, error)
	// Erase removes the athlete's files and rows. It is safe to repeat.
	Erase(ctx context.Context, userID string, deleteObject DeleteObject) error
	// Forget drops the request once nothing is left to remove.
	Forget(ctx context.Context, userID string) error
}
