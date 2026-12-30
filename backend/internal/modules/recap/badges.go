package recap

// The badges (N596): four things that happened once and that a row proves.
// Only earned ones exist. There is no locked slot, count or hint anywhere in
// the response, and nothing is stored, so deleting the session that proves a
// badge takes the badge with it. A promotion is a card, not a badge.

import (
	"cmp"
	"slices"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
)

// The wire vocabulary. A client draws the kinds it knows and ignores the rest.
const (
	BadgeFirstLanding  = "first_landing"
	BadgeDrilledLanded = "drilled_landed"
	BadgeNewPeak       = "new_peak"
	BadgeLightWeek     = "light_week"
)

// intentDeload is the session intent the athlete gives a light week's sessions.
const intentDeload = "deload"

type Badge struct {
	Kind       string `json:"kind"`
	AchievedOn string `json:"achieved_on"`
	// Basis is measured for what was on the bar, reported for the athlete's
	// own account: a tag they logged, an intent they chose.
	Basis     session.Basis `json:"basis"`
	SessionID string        `json:"session_id"`
}

// Proof is the session a badge rests on.
type Proof struct {
	SessionID string
	StartedAt time.Time
}

// badges returns the earned ones, oldest first.
func badges(year int, loc *time.Location, sessions []Session, f Facts) []Badge {
	out := []Badge{}
	add := func(kind string, basis session.Basis, p *Proof) {
		if p == nil {
			return
		}
		day := civil(p.StartedAt, loc)
		if day.Year() != year {
			return
		}
		out = append(out, Badge{Kind: kind, AchievedOn: day.Format(dateLayout), Basis: basis, SessionID: p.SessionID})
	}
	// A coloured belt's first tag here is not their first landing.
	if !f.AboveWhite {
		add(BadgeFirstLanding, session.Reported, f.FirstLanding)
	}
	add(BadgeDrilledLanded, session.Reported, f.DrilledLanded)
	add(BadgeNewPeak, session.Measured, newPeak(f.Lifts, f.OtherLifts))
	add(BadgeLightWeek, session.Reported, lightWeek(loc, sessions))
	// Stable, so two earned on one day keep the order above.
	slices.SortStableFunc(out, func(a, b Badge) int { return cmp.Compare(a.AchievedOn, b.AchievedOn) })
	return out
}

// newPeak is the heaviest set in the year's finished sessions of an exercise,
// where it is heavier than
// anything logged before it and the exercise had been trained 28 days or more
// earlier. Of the exercises that qualify, the one trained in the most sessions.
//
// lifts are the sets that can prove it; others are the rest of the athlete's
// history (earlier years, unfinished sessions), which can only count against it
// or show how long the exercise has been trained.
func newPeak(lifts, others []LiftSet) *Proof {
	byExercise := map[string][]LiftSet{}
	for _, s := range lifts {
		byExercise[s.ExerciseID] = append(byExercise[s.ExerciseID], s)
	}
	var best *Proof
	var bestKey string
	var bestN int
	var bestRise float64
	for id, list := range byExercise {
		top := list[0]
		for _, s := range list {
			if s.Kg > top.Kg || (s.Kg == top.Kg && s.StartedAt.Before(top.StartedAt)) {
				top = s
			}
		}
		cutoff := top.StartedAt.Add(-liftBaseline)
		var base float64
		beaten := false
		consider := func(s LiftSet) {
			if !s.StartedAt.After(cutoff) {
				base = max(base, s.Kg)
			}
		}
		for _, s := range list {
			consider(s)
		}
		for _, s := range others {
			if s.ExerciseID != id {
				continue
			}
			consider(s)
			beaten = beaten || (s.StartedAt.Before(top.StartedAt) && s.Kg >= top.Kg)
		}
		// No base means nothing 28 days back to have risen above. A base as
		// heavy as top would be an earlier set that beats it.
		if beaten || base == 0 {
			continue
		}
		n, rise := len(list), (top.Kg-base)/base
		// The name settles a full tie, and the id two of one name, so two
		// loads of one recap agree.
		key := top.Exercise + "\x00" + id
		better := best == nil || n > bestN || (n == bestN && rise > bestRise) ||
			(n == bestN && rise == bestRise && key < bestKey)
		if better {
			best = &Proof{SessionID: top.SessionID, StartedAt: top.StartedAt}
			bestKey, bestN, bestRise = key, n, rise
		}
	}
	return best
}

// lightWeek is the first session of the first week in which every strength
// session was a deload. Weeks are Monday to Sunday where the athlete is, and
// sessions holds one year, so a week across the new year is cut there.
func lightWeek(loc *time.Location, sessions []Session) *Proof {
	type week struct {
		first Session
		heavy bool
	}
	weeks := map[time.Time]*week{}
	for _, s := range sessions {
		if s.Sport != "strength" {
			continue
		}
		at := monday(civil(s.StartedAt, loc))
		w := weeks[at]
		if w == nil {
			w = &week{first: s}
			weeks[at] = w
		}
		if s.StartedAt.Before(w.first.StartedAt) {
			w.first = s
		}
		w.heavy = w.heavy || s.Intent != intentDeload
	}
	var best *Proof
	for _, w := range weeks {
		if !w.heavy && (best == nil || w.first.StartedAt.Before(best.StartedAt)) {
			best = &Proof{SessionID: w.first.ID, StartedAt: w.first.StartedAt}
		}
	}
	return best
}
