package recap

import (
	"strings"
	"testing"
	"time"

	"github.com/dmytro-ch21/vola/backend/internal/modules/exercise"
)

func logged(sport string, n int) []Session {
	out := make([]Session, n)
	for i := range out {
		start := time.Date(2025, 3, 3+i*7, 18, 0, 0, 0, time.UTC)
		out[i] = Session{Sport: sport, StartedAt: start, EndedAt: start.Add(90 * time.Minute)}
	}
	return out
}

func full() *Recap { return &Recap{Edition: EditionFull} }

func TestTheSportCardsNeedFiveSessionsOfThatSport(t *testing.T) {
	for _, c := range []struct {
		n    int
		want bool
	}{{4, false}, {5, true}, {6, true}} {
		mat, iron := full(), full()
		mat.AddFacts(time.UTC, logged("bjj", c.n), Facts{})
		iron.AddFacts(time.UTC, logged("strength", c.n), Facts{TonnageKg: 1200})
		if (mat.Mat != nil) != c.want || (iron.Iron != nil) != c.want {
			t.Errorf("%d sessions: mat %v iron %v", c.n, mat.Mat, iron.Iron)
		}
	}
	r := full()
	r.AddFacts(time.UTC, logged("bjj", 5), Facts{})
	if *r.Mat != (Mat{Minutes: 450, Sessions: 5}) || r.Iron != nil {
		t.Errorf("mat %+v iron %+v", r.Mat, r.Iron)
	}
}

func TestNoCardSaysZero(t *testing.T) {
	mat, iron := full(), full()
	empty := logged("bjj", 5)
	for i := range empty {
		empty[i].EndedAt = empty[i].StartedAt
	}
	mat.AddFacts(time.UTC, empty, Facts{})
	iron.AddFacts(time.UTC, logged("strength", 5), Facts{})
	if mat.Mat != nil || iron.Iron != nil {
		t.Errorf("mat %+v iron %+v", mat.Mat, iron.Iron)
	}
}

func TestMatMinutesAreTheWholeMinutesDone(t *testing.T) {
	s := logged("bjj", 5)
	for i := range s {
		s[i].EndedAt = s[i].EndedAt.Add(11 * time.Second)
	}
	r := full()
	r.AddFacts(time.UTC, s, Facts{})
	// 450 minutes and 55 seconds.
	if r.Mat.Minutes != 450 {
		t.Errorf("minutes = %d", r.Mat.Minutes)
	}
}

func TestTheLiftPointsAtTheFirstTimeAtThatWeight(t *testing.T) {
	got := pickLift(sets("squat", 100, 100, 100, 100, 100, 120, 110, 120))
	if got == nil || got.SessionID != "squat-f" {
		t.Errorf("%+v", got)
	}
}

func TestMatMinutesAreCappedPerSession(t *testing.T) {
	s := logged("bjj", 5)
	s[0].EndedAt = s[0].StartedAt.Add(20 * time.Hour)
	r := full()
	r.AddFacts(time.UTC, s, Facts{})
	if r.Mat.Minutes != 6*60+4*90 {
		t.Errorf("minutes = %d", r.Mat.Minutes)
	}
}

func TestTheGameCardNeedsFiveLandingsInThreeSessions(t *testing.T) {
	for _, c := range []struct {
		landed, sessions int
		want             bool
	}{{4, 3, false}, {5, 2, false}, {5, 3, true}, {6, 4, true}} {
		r := full()
		r.AddFacts(time.UTC, nil, Facts{TopTechnique: &Game{Technique: "Armbar", Landed: c.landed, Sessions: c.sessions}})
		if (r.Game != nil) != c.want {
			t.Errorf("%d in %d: %v", c.landed, c.sessions, r.Game)
		}
	}
}

func TestATrailheadHasAPromotionAndNoSportCards(t *testing.T) {
	r := &Recap{Edition: EditionTrailhead}
	p := &Promotion{Belt: "blue", PromotedOn: "2025-05-01"}
	r.AddFacts(time.UTC, logged("bjj", 9), Facts{Promotion: p, TopTechnique: &Game{Landed: 9, Sessions: 9}})
	if r.Promotion != p || r.Mat != nil || r.Iron != nil || r.Game != nil {
		t.Errorf("%+v", r)
	}
}

// sets is one exercise, a session a week, at these weights.
func sets(id string, kg ...float64) []LiftSet {
	out := make([]LiftSet, len(kg))
	for i, w := range kg {
		out[i] = LiftSet{
			ExerciseID: id, Exercise: id, SessionID: id + "-" + string(rune('a'+i)),
			StartedAt: time.Date(2025, 1, 6+i*7, 9, 0, 0, 0, time.UTC), Kg: w,
		}
	}
	return out
}

func TestTheLiftNeedsSixSessionsAndARise(t *testing.T) {
	if got := pickLift(sets("squat", 100, 100, 100, 100, 120)); got != nil {
		t.Errorf("five sessions: %+v", got)
	}
	want := Lift{Exercise: "squat", FromKg: 105, ToKg: 120, SessionID: "squat-f"}
	if got := pickLift(sets("squat", 100, 105, 100, 100, 110, 120)); got == nil || *got != want {
		t.Errorf("six sessions: %+v", got)
	}
	// The best of the first four weeks is the starting point, so a heavy
	// session inside them is not a rise.
	if got := pickLift(sets("squat", 100, 100, 100, 130, 110, 130)); got != nil {
		t.Errorf("no rise: %+v", got)
	}
}

func TestASmallAccessoryDoesNotBeatTheSquatTrainedMore(t *testing.T) {
	list := append(sets("curl", 5, 5, 5, 5, 5, 10), sets("squat", 100, 100, 100, 100, 105, 110, 112.5)...)
	got := pickLift(list)
	if got == nil || got.Exercise != "squat" || got.FromKg != 100 || got.ToKg != 112.5 {
		t.Errorf("%+v", got)
	}
}

// The query names the assisted machines by id, so a new one in the catalog has
// to be added there or its help would read as a lift going up.
func TestEveryAssistedMachineInTheCatalogIsExcluded(t *testing.T) {
	found := 0
	catalog, err := exercise.SeedData()
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range catalog {
		if e.LoadType != "weight_reps" || !strings.Contains(strings.ToLower(e.Name), "assisted") {
			continue
		}
		found++
		if !strings.Contains(notAssisted, "'"+e.ID+"'") {
			t.Errorf("%s is not excluded", e.ID)
		}
	}
	if found < 2 {
		t.Errorf("only %d assisted machines found", found)
	}
}
