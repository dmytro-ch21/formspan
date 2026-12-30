// Package featureflag holds server-controlled, global on/off switches —
// distinct from the per-user module toggles in profile_modules (see
// internal/platform/discipline and GET/PATCH /v1/modules), which are
// self-service. These are
// operator-controlled (canary rollouts, killswitches, hiding an
// in-development feature) and apply to every caller the same way.
//
// Global boolean flags only, no percentage rollout or per-user targeting —
// add that if a real use case shows up. There is no general write endpoint: a
// switch is changed by SQL, by a migration, or by a module's own admin route
// (the year recap's, internal/modules/recap/release.go).
package featureflag

import (
	"context"
	"time"
)

type Flag struct {
	Key         string    `json:"key"`
	Enabled     bool      `json:"enabled"`
	Description string    `json:"description"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// Change is one switch to write. Description is kept only when the switch is new.
type Change struct {
	Key         string
	Enabled     bool
	Description string
}

type Repository interface {
	List(ctx context.Context) ([]Flag, error)
	// Enabled answers one flag by key, defaulting to false for a key that
	// doesn't exist — an unseeded flag reads as off, not as an error, so a
	// caller gating a feature on it fails safe rather than fails closed with
	// a 500.
	Enabled(ctx context.Context, key string) (bool, error)
}
