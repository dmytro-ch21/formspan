package main

import "testing"

func TestTurnedNeedsEnoughOfBothHalvesAndAClearRise(t *testing.T) {
	h := func(won, all, sessions int) half {
		m := map[string]bool{}
		for i := range sessions {
			m[string(rune('a'+i))] = true
		}
		return half{won: won, all: all, sessions: m}
	}
	for _, c := range []struct {
		name          string
		before, after half
		want          bool
	}{
		{"clear turn", h(8, 33, 6), h(21, 34, 6), true},
		{"24 exchanges before", h(6, 24, 6), h(21, 34, 6), false},
		{"four sessions after", h(8, 33, 6), h(21, 34, 4), false},
		{"never below half", h(17, 33, 6), h(30, 34, 6), false},
		{"never above half", h(2, 33, 6), h(17, 34, 6), false},
		{"rise under 25 points", h(15, 33, 6), h(22, 34, 6), false},
		{"25 points but within noise", h(10, 26, 6), h(17, 26, 6), false},
		{"exactly 25 points", h(45, 100, 10), h(70, 100, 10), true},
	} {
		if got := turned(c.before, c.after); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
