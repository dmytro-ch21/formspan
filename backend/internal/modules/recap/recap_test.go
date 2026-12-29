package recap

import (
	"reflect"
	"testing"
	"time"
)

func zone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

// weekly builds one BJJ session per non-zero week, of that many minutes,
// starting Monday 5 January 2026.
func weekly(mins ...int) []Session {
	start := time.Date(2026, 1, 5, 18, 0, 0, 0, time.UTC)
	var out []Session
	for i, m := range mins {
		if m == 0 {
			continue
		}
		at := start.AddDate(0, 0, 7*i)
		out = append(out, Session{Sport: "bjj", StartedAt: at, EndedAt: at.Add(time.Duration(m) * time.Minute)})
	}
	return out
}

// padded repeats a week's session so the full edition's session count is met
// without changing how many weeks are active.
func padded(extra int, s []Session) []Session {
	for range extra {
		z := s[0]
		z.EndedAt = z.StartedAt
		s = append(s, z)
	}
	return s
}

func TestEditionGates(t *testing.T) {
	sixty := func(weeks int) []int {
		out := make([]int, weeks)
		for i := range out {
			out[i] = 60
		}
		return out
	}
	for _, c := range []struct {
		name     string
		sessions []Session
		ok       bool
		edition  string
	}{
		{"two sessions", weekly(sixty(2)...), false, ""},
		{"three sessions", weekly(sixty(3)...), true, EditionTrailhead},
		{"eleven sessions", padded(5, weekly(sixty(6)...)), true, EditionTrailhead},
		{"twelve sessions, six weeks", padded(6, weekly(sixty(6)...)), true, EditionFull},
		{"twelve sessions, five weeks", padded(7, weekly(sixty(5)...)), true, EditionTrailhead},
	} {
		got, ok := Build(2026, time.UTC, c.sessions)
		if ok != c.ok {
			t.Errorf("%s: ok = %v", c.name, ok)
			continue
		}
		if ok && got.Edition != c.edition {
			t.Errorf("%s: edition %s, want %s", c.name, got.Edition, c.edition)
		}
		if ok && c.edition == EditionTrailhead && got.Ridge.Shape != ShapeTrailhead {
			t.Errorf("%s: shape %s, want %s", c.name, got.Ridge.Shape, ShapeTrailhead)
		}
	}
}

func TestShapeNames(t *testing.T) {
	for _, c := range []struct {
		want  string
		weeks []int
	}{
		{ShapeHighPlateau, []int{100, 110, 100, 90, 100, 110, 100, 90, 100, 110, 100, 90}},
		{ShapeTwinPeaks, []int{60, 300, 320, 60, 40, 40, 40, 40, 60, 300, 320, 60}},
		{ShapeLateSummit, []int{60, 60, 60, 60, 60, 60, 60, 60, 60, 200, 400, 200}},
		{ShapeStrongStart, []int{200, 400, 200, 60, 60, 60, 60, 60, 60, 60, 60, 60}},
		{ShapeCentrePeak, []int{60, 60, 60, 60, 200, 400, 200, 60, 60, 60, 60, 60}},
		// Near misses. Two peaks under six weeks apart are not twin peaks,
		{ShapeStrongStart, []int{60, 300, 320, 60, 60, 300, 320, 60, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40}},
		// nor are two with only a shallow dip between them,
		{ShapeCentrePeak, []int{40, 40, 40, 40, 40, 40, 40, 40, 300, 300, 260, 260, 260, 260, 260, 300, 300, 40, 40, 40, 40, 40}},
		// a spread just over a quarter of the mean is not a plateau,
		{ShapeStrongStart, []int{180, 180, 180, 100, 100, 100, 100, 100, 100, 100, 100, 100}},
		// and one huge lone week loses to a longer block once blended.
		{ShapeLateSummit, []int{40, 400, 40, 40, 40, 40, 40, 40, 40, 300, 320, 300}},
	} {
		got, ok := Build(2026, time.UTC, weekly(c.weeks...))
		if !ok || got.Ridge.Shape != c.want {
			t.Errorf("want %s, got %+v", c.want, got)
		}
	}
}

func TestQuietWeeksStayAndEmptyTailDoesNot(t *testing.T) {
	got, _ := Build(2026, time.UTC, weekly(60, 0, 90, 30, 0, 0))
	want := []Week{
		{Start: "2026-01-05", BJJMin: 60},
		{Start: "2026-01-12"},
		{Start: "2026-01-19", BJJMin: 90},
		{Start: "2026-01-26", BJJMin: 30},
	}
	if !reflect.DeepEqual(got.Ridge.Weeks, want) {
		t.Errorf("weeks = %+v", got.Ridge.Weeks)
	}
	if got.From != "2026-01-05" || got.To != "2026-01-26" || got.Ridge.Peak != (Peak{"2026-01-19", 90}) {
		t.Errorf("from %s to %s peak %+v", got.From, got.To, got.Ridge.Peak)
	}
}

func TestSportsCapAndDaylightSaving(t *testing.T) {
	loc := zone(t, "Europe/Berlin")
	at := func(day, hour int, sport string, d time.Duration) Session {
		s := time.Date(2026, 3, day, hour, 0, 0, 0, loc)
		return Session{Sport: sport, StartedAt: s, EndedAt: s.Add(d)}
	}
	// Clocks go forward on Sunday 29 March: the Sunday session stays in the week
	// of the 23rd and the Monday 00:00 one starts the next.
	got, _ := Build(2026, loc, []Session{
		at(23, 0, "strength", 7*time.Hour),
		at(29, 23, "running", 30*time.Minute),
		at(30, 0, "bjj", 60*time.Minute),
	})
	want := []Week{
		{Start: "2026-03-23", StrengthMin: 360, RunningMin: 30},
		{Start: "2026-03-30", BJJMin: 60},
	}
	if !reflect.DeepEqual(got.Ridge.Weeks, want) {
		t.Errorf("weeks = %+v", got.Ridge.Weeks)
	}
}

func TestAWeekBegunLastYearStartsOnNewYearsDay(t *testing.T) {
	s := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC) // a Thursday
	one := Session{Sport: "bjj", StartedAt: s, EndedAt: s.Add(time.Hour)}
	got, _ := Build(2026, time.UTC, []Session{one, one, one})
	if got.Ridge.Weeks[0].Start != "2026-01-01" || got.Ridge.Peak.Start != "2026-01-01" {
		t.Errorf("weeks = %+v peak = %+v", got.Ridge.Weeks, got.Ridge.Peak)
	}
}
