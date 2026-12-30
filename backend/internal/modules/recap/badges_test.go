package recap

import (
	"slices"
	"testing"
	"time"
)

func on(month time.Month, day int) time.Time {
	return time.Date(2025, month, day, 18, 0, 0, 0, time.UTC)
}

func lift(id, session string, at time.Time, kg float64) LiftSet {
	return LiftSet{ExerciseID: id, Exercise: id, SessionID: session, StartedAt: at, Kg: kg}
}

func earned(sessions []Session, f Facts) []Badge {
	return badges(2025, time.UTC, sessions, f)
}

func kinds(list []Badge) []string {
	out := []string{}
	for _, b := range list {
		out = append(out, b.Kind)
	}
	return out
}

func TestNothingLoggedEarnsAnEmptyListNotAMissingOne(t *testing.T) {
	got := earned(nil, Facts{})
	if got == nil || len(got) != 0 {
		t.Errorf("%#v", got)
	}
}

func TestAFirstLandingIsForThisYearAndForWhiteBeltsOnly(t *testing.T) {
	proof := &Proof{SessionID: "s1", StartedAt: on(3, 4)}
	got := earned(nil, Facts{FirstLanding: proof})
	want := []Badge{{Kind: BadgeFirstLanding, AchievedOn: "2025-03-04", Basis: "reported", SessionID: "s1"}}
	if !slices.Equal(got, want) {
		t.Errorf("white belt: %+v", got)
	}
	if got := earned(nil, Facts{FirstLanding: proof, AboveWhite: true}); len(got) != 0 {
		t.Errorf("above white: %+v", got)
	}
	// The day is the athlete's: 23:30 UTC on New Year's Eve is already 2025 in
	// Berlin, and still 2024 in UTC.
	eve := &Proof{SessionID: "s0", StartedAt: time.Date(2024, 12, 31, 23, 30, 0, 0, time.UTC)}
	if got := earned(nil, Facts{FirstLanding: eve}); len(got) != 0 {
		t.Errorf("last year: %+v", got)
	}
	in := badges(2025, zone(t, "Europe/Berlin"), nil, Facts{FirstLanding: eve})
	if len(in) != 1 || in[0].AchievedOn != "2025-01-01" {
		t.Errorf("Berlin: %+v", in)
	}
}

func TestANewPeakNeedsSomethingTwentyEightDaysEarlierToRiseAbove(t *testing.T) {
	day := func(n int) time.Time { return on(3, 1).AddDate(0, 0, n) }
	for _, c := range []struct {
		name  string
		lifts []LiftSet
		want  string
	}{
		{"27 days", []LiftSet{lift("sq", "a", day(0), 100), lift("sq", "b", day(27), 105)}, ""},
		{"28 days", []LiftSet{lift("sq", "a", day(0), 100), lift("sq", "b", day(28), 105)}, "b"},
		{"35 days", []LiftSet{lift("sq", "a", day(0), 100), lift("sq", "b", day(35), 105)}, "b"},
		{"equal", []LiftSet{lift("sq", "a", day(0), 100), lift("sq", "b", day(28), 100)}, ""},
		{"lighter", []LiftSet{lift("sq", "a", day(0), 100), lift("sq", "b", day(28), 95)}, ""},
		{"one session", []LiftSet{lift("sq", "a", day(0), 100)}, ""},
		// Dated the first time at that weight, whatever order the rows came in.
		{"repeated", []LiftSet{lift("sq", "c", day(60), 110), lift("sq", "b", day(40), 110), lift("sq", "a", day(0), 100)}, "b"},
		// The year's heaviest was inside the first 28 days, so nothing later
		// is a peak, however far it climbed back.
		{"early best", []LiftSet{lift("sq", "a", day(0), 60), lift("sq", "b", day(10), 100), lift("sq", "c", day(90), 80)}, ""},
	} {
		got := newPeak(c.lifts, nil)
		if (got == nil) != (c.want == "") || (got != nil && got.SessionID != c.want) {
			t.Errorf("%s: %+v, want %q", c.name, got, c.want)
		}
	}
}

func TestEarlierHistoryCanBeatAPeakOrCarryIt(t *testing.T) {
	year := []LiftSet{lift("sq", "a", on(1, 6), 100), lift("sq", "b", on(1, 13), 105)}
	old := time.Date(2024, 6, 3, 18, 0, 0, 0, time.UTC)
	// A week apart this year, but trained since June.
	if got := newPeak(year, []LiftSet{lift("sq", "z", old, 90)}); got == nil || got.SessionID != "b" {
		t.Errorf("older history: %+v", got)
	}
	for _, kg := range []float64{105, 120} {
		if got := newPeak(year, []LiftSet{lift("sq", "z", old, kg)}); got != nil {
			t.Errorf("%v before: %+v", kg, got)
		}
	}
	// Something heavier logged afterwards does not undo it, and another
	// exercise's history is not this one's.
	for _, s := range []LiftSet{lift("sq", "z", on(6, 2), 200), lift("bench", "y", old, 200)} {
		if got := newPeak(year, []LiftSet{lift("sq", "w", old, 90), s}); got == nil {
			t.Errorf("%+v undid it", s)
		}
	}
}

func TestTheNewPeakIsTheExerciseTrainedInTheMostSessions(t *testing.T) {
	// The curl doubles; the squat rises less and is trained more.
	list := []LiftSet{lift("curl", "c1", on(1, 6), 5), lift("curl", "c2", on(3, 3), 10)}
	list = append(list, lift("squat", "s1", on(1, 6), 100), lift("squat", "s2", on(2, 3), 100),
		lift("squat", "s3", on(3, 3), 110))
	if got := newPeak(list, nil); got == nil || got.SessionID != "s3" {
		t.Errorf("%+v", got)
	}
	// Level on sessions, the bigger percentage rise; level on that, the name.
	tied := []LiftSet{
		lift("b", "b1", on(1, 6), 100), lift("b", "b2", on(3, 3), 110),
		lift("c", "c1", on(1, 6), 100), lift("c", "c2", on(3, 3), 120),
		lift("a", "a1", on(1, 6), 100), lift("a", "a2", on(3, 3), 120),
	}
	for range 20 {
		if got := newPeak(tied, nil); got == nil || got.SessionID != "a2" {
			t.Fatalf("%+v", got)
		}
	}
}

func strength(id, intent string, at time.Time) Session {
	return Session{ID: id, Sport: "strength", Intent: intent, StartedAt: at, EndedAt: at.Add(time.Hour)}
}

func TestALightWeekIsOneWhereEveryStrengthSessionWasADeload(t *testing.T) {
	// 3 March 2025 is a Monday.
	mat := Session{ID: "m", Sport: "bjj", Intent: "normal", StartedAt: on(3, 3), EndedAt: on(3, 3).Add(time.Hour)}
	for _, c := range []struct {
		name string
		list []Session
		want string
	}{
		{"no strength", []Session{mat}, ""},
		{"normal", []Session{strength("a", "normal", on(3, 4))}, ""},
		// "light" is a session the athlete eased, not a planned light week.
		{"light", []Session{strength("a", "light", on(3, 4))}, ""},
		{"one of two", []Session{strength("a", "deload", on(3, 4)), strength("b", "normal", on(3, 9))}, ""},
		{"one deload", []Session{strength("a", "deload", on(3, 4)), mat}, "a"},
		{"two, earliest named", []Session{strength("b", "deload", on(3, 9)), strength("a", "deload", on(3, 4))}, "a"},
		{"first such week", []Session{
			strength("x", "normal", on(3, 4)), strength("c", "deload", on(3, 24)),
			strength("b", "deload", on(3, 10)),
		}, "b"},
		// Sunday and the Monday after are two weeks.
		{"week edge", []Session{strength("a", "deload", on(3, 9)), strength("b", "normal", on(3, 10))}, "a"},
	} {
		got := lightWeek(time.UTC, c.list)
		if (got == nil) != (c.want == "") || (got != nil && got.SessionID != c.want) {
			t.Errorf("%s: %+v, want %q", c.name, got, c.want)
		}
	}
	// 23:30 UTC on Sunday the 9th is Monday in Berlin, so the normal session
	// shares the week of the 10th there.
	list := []Session{
		strength("n", "normal", time.Date(2025, 3, 9, 23, 30, 0, 0, time.UTC)),
		strength("d", "deload", on(3, 12)),
	}
	if got := lightWeek(time.UTC, list); got == nil {
		t.Error("UTC: want a light week")
	}
	if got := lightWeek(zone(t, "Europe/Berlin"), list); got != nil {
		t.Errorf("Berlin: %+v", got)
	}
}

func TestBadgesComeOldestFirstAndInBothEditions(t *testing.T) {
	f := Facts{
		FirstLanding:  &Proof{SessionID: "first", StartedAt: on(5, 1)},
		DrilledLanded: &Proof{SessionID: "drilled", StartedAt: on(5, 1)},
		Lifts:         []LiftSet{lift("sq", "a", on(1, 6), 100), lift("sq", "b", on(3, 3), 105)},
	}
	sessions := []Session{strength("deload", "deload", on(8, 4))}
	got := earned(sessions, f)
	want := []string{BadgeNewPeak, BadgeFirstLanding, BadgeDrilledLanded, BadgeLightWeek}
	if !slices.Equal(kinds(got), want) {
		t.Errorf("order = %v", kinds(got))
	}
	if got[0].Basis != "measured" || got[1].Basis != "reported" || got[2].Basis != "reported" || got[3].Basis != "reported" {
		t.Errorf("basis: %+v", got)
	}
	// Each is dated and linked by its own proof.
	var proofs []string
	for _, b := range got {
		proofs = append(proofs, b.AchievedOn+" "+b.SessionID)
	}
	if want := []string{"2025-03-03 b", "2025-05-01 first", "2025-05-01 drilled", "2025-08-04 deload"}; !slices.Equal(proofs, want) {
		t.Errorf("proofs = %v", proofs)
	}
	trail := &Recap{Year: 2025, Edition: EditionTrailhead}
	trail.AddFacts(time.UTC, sessions, f)
	if len(trail.Badges) != 4 {
		t.Errorf("trailhead: %+v", trail.Badges)
	}
}
