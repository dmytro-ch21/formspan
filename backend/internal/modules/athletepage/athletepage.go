// Package athletepage assembles the profile page an athlete's accepted friends
// can visit (N604).
//
// Everything here is another athlete's data, so the rule is in one place
// (Handler.Get): a section is read only when the flag is on, the reader is an
// accepted friend or the owner, and the owner's switch for it is on.
package athletepage

import (
	"context"
	"errors"

	"github.com/dmytro-ch21/vola/backend/internal/modules/accomplishment"
	"github.com/dmytro-ch21/vola/backend/internal/modules/bjj"
	"github.com/dmytro-ch21/vola/backend/internal/modules/feed"
	"github.com/dmytro-ch21/vola/backend/internal/modules/nutrition"
	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
	"github.com/dmytro-ch21/vola/backend/internal/modules/workout"
)

// Flag turns the sections on for everyone.
const Flag = "profile_pages"

var ErrNotFound = errors.New("athletepage: no such athlete")

// Settings is which sections friends see.
type Settings struct {
	Belt     bool `json:"belt"`
	Badges   bool `json:"badges"`
	Records  bool `json:"records"`
	Training bool `json:"training"`
	Weight   bool `json:"weight"`
	Programs bool `json:"programs"`
	Recipes  bool `json:"recipes"`
}

// DefaultSettings is what the athlete is offered, and what their own preview
// shows. Friends see NOTHING until the athlete has saved their switches once.
var DefaultSettings = Settings{
	Belt: true, Badges: true, Records: true, Training: true, Programs: true, Recipes: true,
}

// Owner is the athlete whose page is asked for. ID never leaves the server.
type Owner struct {
	ID          string
	Username    string
	DisplayName *string
	HasAvatar   bool
}

type Weight struct {
	WeightKG   float64 `json:"weight_kg"`
	MeasuredOn string  `json:"measured_on"`
}

type Badge struct {
	Kind       accomplishment.Kind  `json:"kind"`
	Basis      accomplishment.Basis `json:"basis"`
	AchievedOn *string              `json:"achieved_on"`
}

// Record is one best, without the session it came from or how hard it felt.
type Record struct {
	Kind         session.RecordKind `json:"kind"`
	Value        float64            `json:"value"`
	Reps         *int               `json:"reps"`
	AssistedReps *int               `json:"assisted_reps"`
	WeightKg     *float64           `json:"weight_kg"`
	Seconds      *int               `json:"seconds"`
	DistanceM    *int               `json:"distance_m"`
	AchievedOn   string             `json:"achieved_on"`
}

type ExerciseRecords struct {
	ExerciseID   string   `json:"exercise_id"`
	ExerciseName string   `json:"exercise_name"`
	Records      []Record `json:"records"`
}

// Page is the answer. A hidden section is absent. A shown list with nothing in
// it is empty; belt and weight are also absent when there is none to show.
type Page struct {
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name"`
	AvatarURL   string  `json:"avatar_url,omitempty"`
	// Relation is self, friend or none.
	Relation string `json:"relation"`

	Belt     *bjj.Rank          `json:"belt,omitempty"`
	Badges   *[]Badge           `json:"badges,omitempty"`
	Records  *[]ExerciseRecords `json:"records,omitempty"`
	Training *[]feed.Recent     `json:"training,omitempty"`
	Weight   *Weight            `json:"weight,omitempty"`

	Programs *[]workout.Program        `json:"programs,omitempty"`
	Recipes  *[]nutrition.SharedRecipe `json:"recipes,omitempty"`
}

type Repository interface {
	Owner(ctx context.Context, username string) (Owner, error)
	// Settings reports the athlete's switches and whether they ever saved them.
	Settings(ctx context.Context, userID string) (Settings, bool, error)
	// Leaving reports an account waiting to be deleted.
	Leaving(ctx context.Context, userID string) (bool, error)
	SaveSettings(ctx context.Context, userID string, s Settings) error
	LatestWeight(ctx context.Context, userID string) (*Weight, error)
	ExerciseNames(ctx context.Context, ids []string) (map[string]string, error)
}

// What the page reads from other modules, each scoped to the owner it is given.
type (
	Friends interface {
		FriendID(ctx context.Context, callerID, username string) (string, bool, error)
	}
	Flags interface {
		Enabled(ctx context.Context, key string) (bool, error)
	}
	Promotions interface {
		ListPromotions(ctx context.Context, userID string) ([]bjj.Promotion, error)
	}
	Accomplishments interface {
		List(ctx context.Context, userID, tz string) ([]accomplishment.Accomplishment, error)
	}
	Training interface {
		RecentOf(ctx context.Context, ownerID string, limit int) ([]feed.Recent, error)
	}
	Lifts interface {
		PinnedExercises(ctx context.Context, userID string) ([]string, error)
		MostTrainedExercises(ctx context.Context, userID string, limit int) ([]string, error)
		FinishedRecords(ctx context.Context, userID string, ids []string) ([]session.ExerciseRecords, error)
	}
)
