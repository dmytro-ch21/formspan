// Package recap builds a year's recap from the athlete's own sessions: N588.
//
// Everything here is derived on read and nothing is stored, so a corrected or
// deleted session is reflected the next time the recap is loaded. The server
// decides what was achieved; a client only draws it. Plan:
// docs/design/year-recap-2026/implementation-plan.md.
package recap

import (
	"context"
	"math"
	"time"
)

const (
	// FlagKey gates the whole endpoint. A missing flag reads as off.
	FlagKey = "year_recap"

	// FirstYear is the first year there is a recap for. The phone asks for last
	// year from 1 January on and all year long, so without a floor imported or
	// backdated 2025 workouts would make a 2025 recap the moment the flag is on.
	FirstYear = 2026

	// minSessions is the fewest sessions that make a recap at all. Under it
	// there is nothing to show, and nothing says so to the athlete.
	minSessions = 3
	// A full recap needs both of these; fewer is the Trailhead edition.
	fullSessions    = 12
	fullActiveWeeks = 6
	// maxSession caps one session, so a timer left running overnight does not
	// become the year's biggest week.
	maxSession = 6 * time.Hour
)

const (
	EditionFull      = "full"
	EditionTrailhead = "trailhead"

	ShapeTrailhead   = "trailhead"
	ShapeHighPlateau = "high_plateau"
	ShapeTwinPeaks   = "twin_peaks"
	ShapeLateSummit  = "late_summit"
	ShapeStrongStart = "strong_start"
	ShapeCentrePeak  = "centre_peak"
)

// Session is one ended session, as far as a recap needs to know it.
type Session struct {
	ID        string
	Sport     string
	StartedAt time.Time
	EndedAt   time.Time
	// Intent is what the athlete meant the session to be: normal, light or
	// deload.
	Intent string
}

// duration is how long the session counts for.
func (s Session) duration() time.Duration {
	return min(max(s.EndedAt.Sub(s.StartedAt), 0), maxSession)
}

type Repository interface {
	// EndedSessions returns the user's ended strength, BJJ and running
	// sessions that started in [from, to).
	EndedSessions(ctx context.Context, userID string, from, to time.Time) ([]Session, error)
	// Facts reads what the cards and badges need: sets and tags from the user's
	// ended sessions in [from, to), a promotion dated in the calendar year, and
	// as much earlier history as it takes to call something a first or a best.
	Facts(ctx context.Context, userID string, year int, from, to time.Time) (Facts, error)
}

// Recap is the wire shape. Dates are calendar days in the athlete's zone.
type Recap struct {
	Year    int    `json:"year"`
	From    string `json:"from"`
	To      string `json:"to"`
	Edition string `json:"edition"`
	Ridge   Ridge  `json:"ridge"`
	Totals  Totals `json:"totals"`
	// A nil card is one there is not enough logged for.
	Mat       *Mat       `json:"mat"`
	Iron      *Iron      `json:"iron"`
	Game      *Game      `json:"game"`
	Promotion *Promotion `json:"promotion"`
	// Badges holds only what was earned, so it is empty rather than absent
	// when there is nothing.
	Badges []Badge `json:"badges"`
}

type Ridge struct {
	Shape string `json:"shape"`
	// Weeks runs from the first week with a session to the last, including the
	// quiet ones between, and never trails into empty weeks.
	Weeks []Week `json:"weeks"`
	Peak  Peak   `json:"peak"`
}

type Week struct {
	Start       string `json:"start"`
	BJJMin      int    `json:"bjj_min"`
	StrengthMin int    `json:"strength_min"`
	RunningMin  int    `json:"running_min"`
}

type Peak struct {
	Start   string `json:"start"`
	Minutes int    `json:"minutes"`
}

type Totals struct {
	Sessions int `json:"sessions"`
}

const dateLayout = "2006-01-02"

// civil is the calendar day an instant falls on in loc, held as a UTC midnight
// so that week arithmetic never meets a daylight-saving step.
func civil(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

func monday(day time.Time) time.Time {
	return day.AddDate(0, 0, -((int(day.Weekday()) + 6) % 7))
}

// Build turns a year's sessions into a recap. It reports false when there are
// too few to make one.
func Build(year int, loc *time.Location, sessions []Session) (*Recap, bool) {
	if len(sessions) < minSessions {
		return nil, false
	}
	type sports struct{ bjj, strength, running time.Duration }
	weeks := map[time.Time]*sports{}
	var first, last time.Time
	for _, s := range sessions {
		day := civil(s.StartedAt, loc)
		if first.IsZero() || day.Before(first) {
			first = day
		}
		if day.After(last) {
			last = day
		}
		w := weeks[monday(day)]
		if w == nil {
			w = &sports{}
			weeks[monday(day)] = w
		}
		d := s.duration()
		switch s.Sport {
		case "bjj":
			w.bjj += d
		case "strength":
			w.strength += d
		case "running":
			w.running += d
		}
	}

	// A week that began last December is shown as starting on 1 January.
	jan1 := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
	out := &Recap{
		Year:    year,
		From:    first.Format(dateLayout),
		To:      last.Format(dateLayout),
		Edition: EditionFull,
		Totals:  Totals{Sessions: len(sessions)},
	}
	var totals []int
	for at := monday(first); !at.After(monday(last)); at = at.AddDate(0, 0, 7) {
		var w sports
		if have := weeks[at]; have != nil {
			w = *have
		}
		start := at
		if start.Before(jan1) {
			start = jan1
		}
		week := Week{
			Start:       start.Format(dateLayout),
			BJJMin:      minutes(w.bjj),
			StrengthMin: minutes(w.strength),
			RunningMin:  minutes(w.running),
		}
		total := week.BJJMin + week.StrengthMin + week.RunningMin
		if total > out.Ridge.Peak.Minutes || out.Ridge.Peak.Start == "" {
			out.Ridge.Peak = Peak{Start: week.Start, Minutes: total}
		}
		out.Ridge.Weeks = append(out.Ridge.Weeks, week)
		totals = append(totals, total)
	}

	if len(sessions) < fullSessions || len(weeks) < fullActiveWeeks {
		out.Edition = EditionTrailhead
		out.Ridge.Shape = ShapeTrailhead
		return out, true
	}
	out.Ridge.Shape = shape(blend(totals))
	return out, true
}

func minutes(d time.Duration) int { return int(math.Round(d.Minutes())) }

// blend weights each week 1-2-1 with its neighbours, so one odd week does not
// decide the shape. An end week is blended with the one neighbour it has.
func blend(totals []int) []float64 {
	out := make([]float64, len(totals))
	for i, v := range totals {
		sum, weight := 2*float64(v), 2.0
		if i > 0 {
			sum, weight = sum+float64(totals[i-1]), weight+1
		}
		if i < len(totals)-1 {
			sum, weight = sum+float64(totals[i+1]), weight+1
		}
		out[i] = sum / weight
	}
	return out
}

// shape names the outline of the blended series. The first rule that fits wins.
// None of them is better than another: it is a description, not a rank.
func shape(v []float64) string {
	n := len(v)
	var sum, top float64
	topAt := 0
	for i, x := range v {
		sum += x
		if x > top {
			top, topAt = x, i
		}
	}
	mean := sum / float64(n)
	if mean == 0 {
		return ShapeTrailhead
	}
	var squares float64
	for _, x := range v {
		squares += (x - mean) * (x - mean)
	}
	if math.Sqrt(squares/float64(n))/mean <= 0.25 {
		return ShapeHighPlateau
	}
	if twinPeaks(v, top) {
		return ShapeTwinPeaks
	}
	switch {
	case 3*topAt >= 2*n:
		return ShapeLateSummit
	case 3*topAt < n:
		return ShapeStrongStart
	}
	return ShapeCentrePeak
}

// twinPeaks: two weeks at 80% or more of the highest, six or more weeks apart,
// with a dip to 60% or less between them.
func twinPeaks(v []float64, top float64) bool {
	for i := range v {
		if v[i] < 0.8*top {
			continue
		}
		low := top
		for j := i + 1; j < len(v); j++ {
			if j-i >= 6 && v[j] >= 0.8*top && low <= 0.6*top {
				return true
			}
			low = min(low, v[j])
		}
	}
	return false
}
