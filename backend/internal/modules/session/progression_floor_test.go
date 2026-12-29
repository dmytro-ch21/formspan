package session

import (
	"testing"
	"time"
)

// W29 (#1313): three reps at 335 must never come back as more than "one more".
// Both engines, every goal, every branch that names a rep target.
func TestProgress_ARangeFloorNeverInventsReps(t *testing.T) {
	const heavy = 152.0 // 335 lb
	day := 24 * time.Hour
	three := func(ago time.Duration, rir *int) SessionEffort {
		s := sess(ago, testNow, set(3, heavy, rir, nil), set(3, heavy, rir, nil))
		s.Finished = true // the second engine reads finished sessions only
		return s
	}
	histories := map[string][]SessionEffort{
		"stale":    {three(90*day, ptrInt(2))},
		"unknown":  {three(2*day, nil)},
		"failure":  {three(2*day, ptrInt(0))},
		"hold":     {three(2*day, ptrInt(1))},
		"add_reps": {three(2*day, ptrInt(3))},
		"stalled":  {three(2*day, ptrInt(1)), three(9*day, ptrInt(1)), three(16*day, ptrInt(1))},
	}
	engines := map[string]func(ProgressionInput, time.Time) Plan{"v1": Progress, "v2": ProgressV2}
	for engine, progress := range engines {
		for _, goal := range []string{"", "powerlifting", "hypertrophy", "endurance"} {
			for name, recent := range histories {
				p := progress(progIn(goal, recent...), testNow)
				if p.TargetReps == nil {
					t.Errorf("%s %q %s: no rep target (%s)", engine, goal, name, p.Code)
					continue
				}
				most := 3
				switch {
				case p.Code == ProgressAddReps:
					most = 4
				// A lighter deload may rebuild to the top of the range, but only
				// once the athlete was already reaching its floor.
				case p.Code == ProgressDeload && *p.TargetWeightKg < heavy && p.RepRange.Low <= 3:
					most = p.RepRange.High
				}
				if *p.TargetReps > most {
					t.Errorf("%s %q %s: %d reps suggested from 3 performed (%s)",
						engine, goal, name, *p.TargetReps, p.Code)
				}
			}
		}
	}
}

// A stale lift is repeated at its worst set; a fully assisted one is skipped
// rather than blanking the target.
func TestProgress_AStaleRepeatIgnoresAFullyAssistedSet(t *testing.T) {
	assisted := set(5, 100, nil, nil)
	assisted.AssistedReps = ptrInt(5)
	p := Progress(progIn("", sess(90*24*time.Hour, testNow, set(5, 100, nil, nil), assisted)), testNow)
	if p.Code != SuggestRepeatStale || p.TargetReps == nil || *p.TargetReps != 5 {
		t.Errorf("got %s %v, want repeat_stale at 5", p.Code, p.TargetReps)
	}
}

func TestProgress_NoRepTargetWhenNothingWasDoneUnaided(t *testing.T) {
	assisted := set(5, 100, nil, nil)
	assisted.AssistedReps = ptrInt(5)
	assisted.RIR = ptrInt(1)
	at := func(ago time.Duration, sets ...Set) SessionEffort {
		s := sess(ago, testNow, sets...)
		s.Finished = true
		return s
	}
	day := 24 * time.Hour
	histories := map[string][]SessionEffort{
		"once":    {at(2*day, assisted)},
		"stalled": {at(2*day, assisted), at(9*day, assisted), at(16*day, assisted)},
	}
	for name, recent := range histories {
		for engine, progress := range map[string]func(ProgressionInput, time.Time) Plan{"v1": Progress, "v2": ProgressV2} {
			p := progress(progIn("", recent...), testNow)
			if p.TargetReps != nil {
				t.Errorf("%s %s: target reps = %d with none unaided (%s)", engine, name, *p.TargetReps, p.Code)
			}
		}
	}
}
