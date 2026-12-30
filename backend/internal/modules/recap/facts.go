package recap

// The fact cards (N595). Each one is nil unless the athlete logged enough for
// it to say something, and a card that is nil is not mentioned at all.

import "time"

const (
	// Sessions of a sport before its card says anything about it.
	cardSessions = 5
	// A lift needs this many sessions of one exercise, and a rise on the best of
	// its first four weeks.
	liftSessions = 6
	liftBaseline = 28 * 24 * time.Hour
	// The game card shows the most-landed technique, if it was landed this
	// often and in this many sessions.
	gameLandings = 5
	gameSessions = 3
)

type Mat struct {
	Minutes  int `json:"minutes"`
	Sessions int `json:"sessions"`
}

type Iron struct {
	TonnageKg float64 `json:"tonnage_kg"`
	Lift      *Lift   `json:"lift"`
}

type Lift struct {
	Exercise string  `json:"exercise"`
	FromKg   float64 `json:"from_kg"`
	ToKg     float64 `json:"to_kg"`
	// SessionID is where ToKg was first lifted.
	SessionID string `json:"session_id"`
}

type Game struct {
	Technique string `json:"technique"`
	Landed    int    `json:"landed"`
	Sessions  int    `json:"sessions"`
}

type Promotion struct {
	Belt       string `json:"belt"`
	Stripes    int    `json:"stripes"`
	Degree     int    `json:"degree"`
	PromotedOn string `json:"promoted_on"`
}

// LiftSet is the heaviest set of one exercise in one session that was a real
// lift: completed, not a warm-up, with at least one rep done unassisted.
type LiftSet struct {
	ExerciseID string
	Exercise   string
	SessionID  string
	StartedAt  time.Time
	Kg         float64
}

// Facts is what the cards need beyond the sessions themselves.
type Facts struct {
	// TonnageKg is History's figure for the year's strength sessions.
	TonnageKg float64
	Lifts     []LiftSet
	// OtherLifts is the same reading of everything else logged before the year
	// ended: earlier years, and sessions never finished. No badge is dated or
	// linked to one; it shows how long an exercise has been trained, and that a
	// lift is not a new best.
	OtherLifts []LiftSet
	// FirstLanding is the first session the athlete ever logged landing
	// something in, and nil if that session was never finished.
	FirstLanding *Proof
	// AboveWhite is whether any promotion past white belt is recorded.
	AboveWhite bool
	// DrilledLanded is where, this year, a technique was first landed after
	// being worked on in earlier sessions: the one with the most of those.
	DrilledLanded *Proof
	// TopTechnique is the most-landed one, whether or not it passes the gate.
	TopTechnique *Game
	Promotion    *Promotion
}

// AddFacts fills the cards and badges in. The sport cards belong to the full
// edition only; a promotion and the badges are shown in both.
func (r *Recap) AddFacts(loc *time.Location, sessions []Session, f Facts) {
	r.Promotion = f.Promotion
	r.Badges = badges(r.Year, loc, sessions, f)
	if r.Edition != EditionFull {
		return
	}
	var mat time.Duration
	var bjj, strength int
	for _, s := range sessions {
		switch s.Sport {
		case "bjj":
			bjj++
			mat += s.duration()
		case "strength":
			strength++
		}
	}
	// No card says zero: sessions with no length or no weight are not one.
	// Minutes are whole minutes done, as History shows them.
	if bjj >= cardSessions && mat >= time.Minute {
		r.Mat = &Mat{Minutes: int(mat / time.Minute), Sessions: bjj}
	}
	if strength >= cardSessions && f.TonnageKg > 0 {
		r.Iron = &Iron{TonnageKg: f.TonnageKg, Lift: pickLift(f.Lifts)}
	}
	if g := f.TopTechnique; g != nil && g.Landed >= gameLandings && g.Sessions >= gameSessions {
		r.Game = g
	}
}

// pickLift is the rise in the exercise trained most often, so that a small
// accessory going up does not stand in for the athlete's main lift.
func pickLift(sets []LiftSet) *Lift {
	byExercise := map[string][]LiftSet{}
	for _, s := range sets {
		byExercise[s.ExerciseID] = append(byExercise[s.ExerciseID], s)
	}
	var best *Lift
	var bestN int
	var bestRise float64
	for _, list := range byExercise {
		if len(list) < liftSessions {
			continue
		}
		first := list[0].StartedAt
		for _, s := range list {
			if s.StartedAt.Before(first) {
				first = s.StartedAt
			}
		}
		var from float64
		top := list[0]
		for _, s := range list {
			if s.StartedAt.Before(first.Add(liftBaseline)) {
				from = max(from, s.Kg)
			}
			if s.Kg > top.Kg || (s.Kg == top.Kg && s.StartedAt.Before(top.StartedAt)) {
				top = s
			}
		}
		if top.Kg <= from {
			continue
		}
		n, rise := len(list), (top.Kg-from)/from
		// The name settles a full tie, so two loads of one recap agree.
		better := best == nil || n > bestN || (n == bestN && rise > bestRise) ||
			(n == bestN && rise == bestRise && top.Exercise < best.Exercise)
		if better {
			best = &Lift{Exercise: top.Exercise, FromKg: from, ToKg: top.Kg, SessionID: top.SessionID}
			bestN, bestRise = n, rise
		}
	}
	return best
}
