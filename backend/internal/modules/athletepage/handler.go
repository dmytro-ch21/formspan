package athletepage

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/modules/bjj"
	"github.com/dmytro-ch21/vola/backend/internal/modules/profile"
	"github.com/dmytro-ch21/vola/backend/internal/platform/apihttp"
	"github.com/dmytro-ch21/vola/backend/internal/platform/auth"
	"github.com/dmytro-ch21/vola/backend/internal/platform/httplog"
	"github.com/dmytro-ch21/vola/backend/internal/platform/objectstore"
)

const (
	avatarReadTTL  = 15 * time.Minute
	recentSessions = 10
	recordedLifts  = 6
)

// Sources are the other modules the page reads from.
type Sources struct {
	Friends         Friends
	Flags           Flags
	Promotions      Promotions
	Accomplishments Accomplishments
	Training        Training
	Lifts           Lifts
	Programs        Programs
	Recipes         Recipes
}

type Handler struct {
	repo  Repository
	from  Sources
	store *objectstore.Store
}

func NewHandler(repo Repository, from Sources, store *objectstore.Store) *Handler {
	return &Handler{repo: repo, from: from, store: store}
}

// Get is one athlete's page as the caller may see it. Somebody who is not an
// accepted friend gets the name and photo only, which the username lookup
// already gives them.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	owner, page, err := h.visitor(r)
	if errors.Is(err, ErrNotFound) {
		apihttp.WriteError(w, http.StatusNotFound, apihttp.CodeNotFound, "no such user")
		return
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	show, allowed, err := h.sections(ctx, owner.ID, page.Relation)
	if err != nil {
		fail(w, r, err)
		return
	}
	if allowed {
		if err := h.fill(ctx, owner.ID, show, &page); err != nil {
			fail(w, r, err)
			return
		}
	}
	apihttp.WriteJSON(w, http.StatusOK, page)
}

// visitor is the athlete asked for and what the caller is to them.
func (h *Handler) visitor(r *http.Request) (Owner, Page, error) {
	ctx := r.Context()
	claims, _ := auth.ClaimsFromContext(ctx)
	username := strings.ToLower(strings.TrimSpace(r.PathValue("username")))

	if !profile.CouldBeSomeone(username) {
		return Owner{}, Page{}, ErrNotFound
	}
	owner, err := h.repo.Owner(ctx, username)
	if err != nil {
		return Owner{}, Page{}, err
	}
	page := Page{Username: owner.Username, DisplayName: owner.DisplayName, Relation: "none"}
	if owner.HasAvatar && h.store != nil {
		url, err := h.store.PresignGet(profile.AvatarKey(owner.ID), avatarReadTTL, time.Now())
		if err != nil {
			httplog.FromContext(ctx).Warn("athletepage: could not presign avatar", "err", err)
		} else {
			page.AvatarURL = url
		}
	}

	if owner.ID == claims.UserID {
		page.Relation = "self"
		return owner, page, nil
	}
	id, friends, err := h.from.Friends.FriendID(ctx, claims.UserID, username)
	if err != nil {
		return Owner{}, Page{}, err
	}
	leaving, err := h.repo.Leaving(ctx, claims.UserID)
	if err != nil {
		return Owner{}, Page{}, err
	}
	if friends && id == owner.ID && !leaving {
		page.Relation = "friend"
	}
	return owner, page, nil
}

// sections is THE access rule past the name and photo: the owner or an
// accepted friend, the flag on, and for a friend switches the owner has saved.
func (h *Handler) sections(ctx context.Context, ownerID, relation string) (Settings, bool, error) {
	if relation == "none" {
		return Settings{}, false, nil
	}
	on, err := h.from.Flags.Enabled(ctx, Flag)
	if err != nil || !on {
		return Settings{}, false, err
	}
	show, confirmed, err := h.repo.Settings(ctx, ownerID)
	if err != nil {
		return Settings{}, false, err
	}
	// Nothing reaches a friend before the athlete has confirmed their switches.
	if !confirmed && relation != "self" {
		return Settings{}, false, nil
	}
	return show, true, nil
}

// fill reads each section the owner shows. A section switched off is not read
// at all.
func (h *Handler) fill(ctx context.Context, ownerID string, show Settings, page *Page) error {
	if show.Belt {
		promotions, err := h.from.Promotions.ListPromotions(ctx, ownerID)
		if err != nil {
			return err
		}
		page.Belt = bjj.StandingFrom(promotions, time.Now()).Current
	}
	if show.Badges {
		earned, err := h.from.Accomplishments.List(ctx, ownerID, "UTC")
		if err != nil {
			return err
		}
		badges := []Badge{}
		for _, a := range earned {
			badges = append(badges, Badge{Kind: a.Kind, Basis: a.Basis, AchievedOn: a.AchievedOn})
		}
		page.Badges = &badges
	}
	if show.Records {
		records, err := h.records(ctx, ownerID)
		if err != nil {
			return err
		}
		page.Records = &records
	}
	if show.Training {
		recent, err := h.from.Training.RecentOf(ctx, ownerID, recentSessions)
		if err != nil {
			return err
		}
		page.Training = &recent
	}
	if show.Weight {
		weight, err := h.repo.LatestWeight(ctx, ownerID)
		if err != nil {
			return err
		}
		page.Weight = weight
	}
	if show.Programs {
		list, err := h.from.Programs.ProgramsOf(ctx, ownerID)
		if err != nil {
			return err
		}
		page.Programs = &list
	}
	if show.Recipes {
		list, err := h.from.Recipes.RecipesOf(ctx, ownerID)
		if err != nil {
			return err
		}
		page.Recipes = &list
	}
	return nil
}

// records are the lifts the athlete pinned, or the ones they train most.
func (h *Handler) records(ctx context.Context, ownerID string) ([]ExerciseRecords, error) {
	ids, err := h.from.Lifts.PinnedExercises(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		if ids, err = h.from.Lifts.MostTrainedExercises(ctx, ownerID, recordedLifts); err != nil {
			return nil, err
		}
	}
	if len(ids) > recordedLifts {
		ids = ids[:recordedLifts]
	}
	out := []ExerciseRecords{}
	if len(ids) == 0 {
		return out, nil
	}
	found, err := h.from.Lifts.FinishedRecords(ctx, ownerID, ids)
	if err != nil {
		return nil, err
	}
	names, err := h.repo.ExerciseNames(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, e := range found {
		if len(e.Records) == 0 {
			continue
		}
		row := ExerciseRecords{ExerciseID: e.ExerciseID, ExerciseName: names[e.ExerciseID]}
		for _, rec := range e.Records {
			row.Records = append(row.Records, Record{
				Kind: rec.Kind, Value: rec.Value, Reps: rec.Reps, AssistedReps: rec.AssistedReps,
				WeightKg: rec.WeightKg, Seconds: rec.Seconds, DistanceM: rec.DistanceM,
				AchievedOn: rec.AchievedAt.UTC().Format(time.DateOnly),
			})
		}
		out = append(out, row)
	}
	return out, nil
}

type settingsReply struct {
	Settings
	// Confirmed is false until the athlete has saved them; friends see nothing
	// until then.
	Confirmed bool `json:"confirmed"`
}

// GetSettings is the caller's own switches.
func (h *Handler) GetSettings(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	s, confirmed, err := h.repo.Settings(r.Context(), claims.UserID)
	if err != nil {
		fail(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, settingsReply{s, confirmed})
}

// PutSettings replaces them. Every switch must be named, so a client that does
// not know one cannot turn it on or off by leaving it out.
func (h *Handler) PutSettings(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var req struct {
		Belt     *bool `json:"belt"`
		Badges   *bool `json:"badges"`
		Records  *bool `json:"records"`
		Training *bool `json:"training"`
		Weight   *bool `json:"weight"`
		// Optional, so a build from before them can still save. It never saw
		// them, so it does not turn them on.
		Programs *bool `json:"programs"`
		Recipes  *bool `json:"recipes"`
	}
	if err := apihttp.DecodeJSON(w, r, 1<<10, &req); err != nil {
		return
	}
	if req.Belt == nil || req.Badges == nil || req.Records == nil || req.Training == nil || req.Weight == nil {
		apihttp.WriteError(w, http.StatusBadRequest, apihttp.CodeInvalidInput,
			"belt, badges, records, training and weight are all required")
		return
	}
	stored, confirmed, err := h.repo.Settings(r.Context(), claims.UserID)
	if err != nil {
		fail(w, r, err)
		return
	}
	s := Settings{Belt: *req.Belt, Badges: *req.Badges, Records: *req.Records, Training: *req.Training, Weight: *req.Weight}
	s.Programs, s.Recipes = confirmed && stored.Programs, confirmed && stored.Recipes
	if req.Programs != nil {
		s.Programs = *req.Programs
	}
	if req.Recipes != nil {
		s.Recipes = *req.Recipes
	}
	if err := h.repo.SaveSettings(r.Context(), claims.UserID, s); err != nil {
		fail(w, r, err)
		return
	}
	apihttp.WriteJSON(w, http.StatusOK, settingsReply{s, true})
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	httplog.FromContext(r.Context()).Error("athletepage: request failed", "err", err)
	apihttp.WriteError(w, http.StatusInternalServerError, apihttp.CodeInternal, "internal error")
}
