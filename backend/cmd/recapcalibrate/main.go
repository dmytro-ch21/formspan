// Command recapcalibrate counts, for one year, how many athletes each year-recap
// card, shape and badge rule would apply to (N590). It reads inside a read-only
// transaction and prints totals only: no names, ids or values.
//
//	DATABASE_URL=... go run ./cmd/recapcalibrate -year 2026
//
// Zones are UTC, which can move a session across a week or year edge; that does
// not matter for choosing thresholds.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"math"
	"os"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dmytro-ch21/vola/backend/internal/modules/recap"
)

func main() {
	year := flag.Int("year", 2026, "calendar year")
	flag.Parse()

	ctx := context.Background()
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal("connect failed; is DATABASE_URL set?")
	}
	defer func() { _ = conn.Close(ctx) }()
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		log.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	from := time.Date(*year, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(1, 0, 0)

	// Athletes with a recap at all, and their edition and shape, from the same
	// code the endpoint runs.
	rows, err := tx.Query(ctx, `
		SELECT user_id, sport, started_at, ended_at FROM sessions
		WHERE started_at >= $1 AND started_at < $2 AND ended_at IS NOT NULL
		  AND sport IN ('strength', 'bjj', 'running')`, from, to)
	if err != nil {
		log.Fatal(err)
	}
	sessions := map[string][]recap.Session{}
	for rows.Next() {
		var user string
		var s recap.Session
		if err := rows.Scan(&user, &s.Sport, &s.StartedAt, &s.EndedAt); err != nil {
			log.Fatal(err)
		}
		sessions[user] = append(sessions[user], s)
	}
	if err := rows.Err(); err != nil {
		log.Fatal(err)
	}
	editions, shapes := map[string]int{}, map[string]int{}
	eligible := []string{}
	for user, list := range sessions {
		rec, ok := recap.Build(*year, time.UTC, list)
		if !ok {
			continue
		}
		eligible = append(eligible, user)
		editions[rec.Edition]++
		shapes[rec.Ridge.Shape]++
	}
	fmt.Printf("athletes with any ended session: %d\nathletes with a recap: %d\n", len(sessions), len(eligible))
	printCounts("edition", editions)
	printCounts("shape", shapes)

	// Every rule below counts only athletes who have a recap.
	count := func(name, query string) {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(DISTINCT user_id) FROM (`+query+`) q WHERE user_id = ANY($1)`,
			eligible, from, to).Scan(&n); err != nil {
			log.Fatalf("%s: %v", name, err)
		}
		fmt.Printf("%-44s %d\n", name, n)
	}
	// $2 and $3 bound the year. Every query mentions both so one call shape fits.
	const inYear = `s.started_at >= $2 AND s.started_at < $3 AND s.ended_at IS NOT NULL`
	const lifts = `
		SELECT s.user_id, ss.exercise_id, s.id AS session_id, s.started_at, ss.weight_kg
		FROM session_sets ss JOIN sessions s ON s.id = ss.session_id
		WHERE ` + inYear + ` AND ss.completed AND ss.set_type <> 'warmup'
		  AND ss.weight_kg > 0 AND ss.reps > COALESCE(ss.assisted_reps, 0)`

	fmt.Println("cards")
	count("mat: 5+ BJJ sessions", `SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'bjj' GROUP BY s.user_id HAVING count(*) >= 5`)
	count("iron: 5+ strength sessions", `SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'strength' GROUP BY s.user_id HAVING count(*) >= 5`)
	count("lift: 6+ sessions of one exercise and a rise", `
		WITH l AS (`+lifts+`),
		f AS (SELECT user_id, exercise_id, min(started_at) AS first_at, count(DISTINCT session_id) AS n FROM l GROUP BY 1, 2)
		SELECT l.user_id FROM l JOIN f USING (user_id, exercise_id)
		WHERE f.n >= 6 GROUP BY l.user_id, l.exercise_id, f.first_at
		HAVING max(l.weight_kg) > max(l.weight_kg) FILTER (WHERE l.started_at < f.first_at + interval '28 days')`)
	count("game: 5+ landings of one technique, 3+ sessions", `
		SELECT t.user_id FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
		WHERE `+inYear+` AND t.event = 'scored' AND t.technique_id IS NOT NULL
		GROUP BY t.user_id, t.technique_id HAVING sum(t.count) >= 5 AND count(DISTINCT s.id) >= 3`)
	count("promotion this year", `SELECT user_id FROM bjj_promotions WHERE promoted_on >= $2 AND promoted_on < $3`)

	fmt.Println("badges")
	count("first logged landing", `
		SELECT t.user_id FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
		WHERE t.event = 'scored' GROUP BY t.user_id HAVING min(s.started_at) >= $2 AND min(s.started_at) < $3`)
	count("drilled, then landed", `
		SELECT d.user_id FROM bjj_session_tags d JOIN sessions ds ON ds.id = d.session_id
		JOIN bjj_session_tags t ON t.user_id = d.user_id AND t.technique_id = d.technique_id AND t.event = 'scored'
		JOIN sessions s ON s.id = t.session_id
		WHERE d.event = 'drilled' AND s.started_at > ds.started_at AND `+inYear)
	count("new peak (28+ days after)", `
		WITH l AS (`+lifts+`)
		SELECT a.user_id FROM l a JOIN l b ON a.user_id = b.user_id AND a.exercise_id = b.exercise_id
		WHERE b.started_at <= a.started_at - interval '28 days'
		GROUP BY a.user_id, a.exercise_id, a.session_id, a.weight_kg HAVING a.weight_kg > max(b.weight_kg)`)
	count("took the light week", `
		SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'strength'
		GROUP BY s.user_id, date_trunc('week', s.started_at) HAVING bool_and(s.intent = 'deload')`)

	turn(ctx, tx, eligible, from, to)
}

func printCounts(label string, counts map[string]int) {
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		fmt.Printf("  %s %-20s %d\n", label, k, counts[k])
	}
}

// half is one side of an athlete's year in one position.
type half struct {
	won, all int
	sessions map[string]bool
}

// turned is the gate in section 1.3 of the implementation plan.
func turned(before, after half) bool {
	if before.all < 25 || after.all < 25 || len(before.sessions) < 5 || len(after.sessions) < 5 {
		return false
	}
	p, q := float64(before.won)/float64(before.all), float64(after.won)/float64(after.all)
	pooled := float64(before.won+after.won) / float64(before.all+after.all)
	se := math.Sqrt(pooled * (1 - pooled) * (1/float64(before.all) + 1/float64(after.all)))
	return p < 0.5 && q > 0.5 && q-p >= 0.25 && q-p >= 2.4*se
}

// turn splits each athlete's tagged period at its middle date and counts who
// passes the gate, and who has enough exchanges to be judged at all.
func turn(ctx context.Context, tx pgx.Tx, eligible []string, from, to time.Time) {
	rows, err := tx.Query(ctx, `
		SELECT t.user_id, t.position, t.event, t.count, s.id, s.started_at
		FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
		WHERE t.user_id = ANY($1) AND s.started_at >= $2 AND s.started_at < $3 AND s.ended_at IS NOT NULL
		  AND t.event IN ('scored', 'attempted', 'conceded', 'defended') AND t.position <> ''`,
		eligible, from, to)
	if err != nil {
		log.Fatal(err)
	}
	type tag struct {
		position, event, session string
		count                    int
		at                       time.Time
	}
	tags := map[string][]tag{}
	for rows.Next() {
		var user string
		var t tag
		if err := rows.Scan(&user, &t.position, &t.event, &t.count, &t.session, &t.at); err != nil {
			log.Fatal(err)
		}
		tags[user] = append(tags[user], t)
	}
	if err := rows.Err(); err != nil {
		log.Fatal(err)
	}
	judged, passed := 0, 0
	for _, list := range tags {
		first, last := list[0].at, list[0].at
		for _, t := range list {
			if t.at.Before(first) {
				first = t.at
			}
			if t.at.After(last) {
				last = t.at
			}
		}
		middle := first.Add(last.Sub(first) / 2)
		positions := map[string]*[2]half{}
		for _, t := range list {
			p := positions[t.position]
			if p == nil {
				p = &[2]half{{sessions: map[string]bool{}}, {sessions: map[string]bool{}}}
				positions[t.position] = p
			}
			h := &p[0]
			if t.at.After(middle) {
				h = &p[1]
			}
			h.all += t.count
			h.sessions[t.session] = true
			if t.event == "scored" || t.event == "defended" {
				h.won += t.count
			}
		}
		enough, any := false, false
		for _, p := range positions {
			enough = enough || (p[0].all >= 25 && p[1].all >= 25)
			any = any || turned(p[0], p[1])
		}
		if enough {
			judged++
		}
		if any {
			passed++
		}
	}
	fmt.Printf("the turn: athletes with any exchange %d, with 25+ per half in a position %d, passing %d\n",
		len(tags), judged, passed)
}
