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
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"maps"
	"math"
	"os"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/dmytro-ch21/vola/backend/internal/modules/recap"
	"github.com/dmytro-ch21/vola/backend/internal/modules/session"
)

func main() {
	year := flag.Int("year", 2026, "calendar year")
	flag.Parse()
	// pgx would fall back to PG* variables or a local server, and its counts
	// would read like the ones that were asked for.
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		log.Fatal("DATABASE_URL is not set")
	}

	ctx := context.Background()
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		log.Fatal(failed("connect", err))
	}
	defer func() { _ = conn.Close(ctx) }()
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		log.Fatal(failed("begin", err))
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if err := report(ctx, tx, *year, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

// failed keeps a database error's own text out of the output: it can hold the
// server's address or a value from a row.
func failed(step string, err error) error {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return fmt.Errorf("%s failed (SQLSTATE %s)", step, pg.Code)
	}
	return fmt.Errorf("%s failed", step)
}

// Assisted machines record the help given as the weight, so a rising number
// there means getting weaker.
const lifted = session.SQLWorkingSet + `
	AND ss.weight_kg > 0 AND ss.reps > COALESCE(ss.assisted_reps, 0)
	AND ss.exercise_id NOT IN ('assisted-dip', 'assisted-pull-up')`

// report writes the counts. The test runs it against a real database.
func report(ctx context.Context, tx pgx.Tx, year int, w io.Writer) error {
	from := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.AddDate(1, 0, 0)

	// Athletes with a recap at all, and their edition and shape, from the same
	// code the endpoint runs.
	rows, err := tx.Query(ctx, `
		SELECT user_id, sport, started_at, ended_at FROM sessions
		WHERE started_at >= $1 AND started_at < $2 AND ended_at IS NOT NULL
		  AND sport IN ('strength', 'bjj', 'running')`, from, to)
	if err != nil {
		return failed("sessions", err)
	}
	sessions := map[string][]recap.Session{}
	for rows.Next() {
		var user string
		var s recap.Session
		if err := rows.Scan(&user, &s.Sport, &s.StartedAt, &s.EndedAt); err != nil {
			return failed("sessions", err)
		}
		sessions[user] = append(sessions[user], s)
	}
	if err := rows.Err(); err != nil {
		return failed("sessions", err)
	}
	editions := map[string]int{"full": 0, "trailhead": 0}
	shapes := map[string]int{
		"trailhead": 0, "high_plateau": 0, "twin_peaks": 0,
		"late_summit": 0, "strong_start": 0, "centre_peak": 0,
	}
	// The fact cards are only in the full story; badges and the promotion are
	// in both.
	eligible, full := []string{}, []string{}
	periods := map[string]period{}
	for user, list := range sessions {
		rec, ok := recap.Build(year, time.UTC, list)
		if !ok {
			continue
		}
		eligible = append(eligible, user)
		editions[rec.Edition]++
		shapes[rec.Ridge.Shape]++
		if rec.Edition != "full" {
			continue
		}
		full = append(full, user)
		first, err1 := time.Parse(time.DateOnly, rec.From)
		last, err2 := time.Parse(time.DateOnly, rec.To)
		if err1 != nil || err2 != nil {
			return errors.New("recap dates did not parse")
		}
		periods[user] = period{from: first, to: last.AddDate(0, 0, 1)}
	}
	fmt.Fprintf(w, "athletes with any ended session: %d\nathletes with a recap: %d\n", len(sessions), len(eligible))
	printCounts(w, "edition", editions)
	printCounts(w, "shape", shapes)

	var firstErr error
	// count prints how many of `among` the query returns, and returns them.
	count := func(name string, among []string, query string) []string {
		if firstErr != nil {
			return nil
		}
		rows, err := tx.Query(ctx, `SELECT DISTINCT user_id FROM (`+query+`) q WHERE user_id = ANY($1)`,
			among, from, to)
		if err != nil {
			firstErr = failed(name, err)
			return nil
		}
		users, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			firstErr = failed(name, err)
			return nil
		}
		fmt.Fprintf(w, "%-48s %d\n", name, len(users))
		return users
	}
	// $2 and $3 bound the year. Every query mentions both so one call shape fits.
	const inYear = `s.started_at >= $2 AND s.started_at < $3 AND s.ended_at IS NOT NULL`
	const lifts = `
		SELECT s.user_id, ss.exercise_id, s.id AS session_id, s.started_at, ss.weight_kg
		FROM session_sets ss JOIN sessions s ON s.id = ss.session_id
		WHERE ` + inYear + ` AND ` + lifted

	fmt.Fprintln(w, "cards (full edition only)")
	count("mat: 5+ BJJ sessions", full, `SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'bjj' GROUP BY s.user_id HAVING count(*) >= 5`)
	count("iron: 5+ strength sessions", full, `SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'strength' GROUP BY s.user_id HAVING count(*) >= 5`)
	count("lift: 6+ sessions of one exercise and a rise", full, `
		WITH l AS (`+lifts+`),
		f AS (SELECT user_id, exercise_id, min(started_at) AS first_at, count(DISTINCT session_id) AS n FROM l GROUP BY 1, 2)
		SELECT l.user_id FROM l JOIN f USING (user_id, exercise_id)
		WHERE f.n >= 6 GROUP BY l.user_id, l.exercise_id, f.first_at
		HAVING max(l.weight_kg) > max(l.weight_kg) FILTER (WHERE l.started_at < f.first_at + interval '28 days')`)
	// The card shows the most-landed technique, so the gate is on that one.
	count("game: top technique 5+ landings in 3+ sessions", full, `
		SELECT user_id FROM (
			SELECT DISTINCT ON (t.user_id) t.user_id, sum(t.count) AS landed, count(DISTINCT s.id) AS n
			FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
			WHERE `+inYear+` AND t.event = 'scored' AND t.technique_id IS NOT NULL
			GROUP BY t.user_id, t.technique_id
			ORDER BY t.user_id, sum(t.count) DESC, count(DISTINCT s.id) DESC
		) top WHERE landed >= 5 AND n >= 3`)
	count("promotion this year", eligible, `SELECT user_id FROM bjj_promotions WHERE promoted_on >= $2 AND promoted_on < $3`)

	fmt.Fprintln(w, "badges")
	earned := map[string]int{}
	badge := func(name, query string) {
		for _, user := range count(name, eligible, query) {
			earned[user]++
		}
	}
	// Hidden above white belt. No promotion row counts as white.
	badge("first logged landing", `
		SELECT t.user_id FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
		WHERE t.event = 'scored' AND s.ended_at IS NOT NULL
		  AND NOT EXISTS (SELECT 1 FROM bjj_promotions p WHERE p.user_id = t.user_id AND p.belt <> 'white')
		GROUP BY t.user_id HAVING min(s.started_at) >= $2 AND min(s.started_at) < $3`)
	badge("drilled, then landed", `
		SELECT d.user_id FROM bjj_session_tags d JOIN sessions ds ON ds.id = d.session_id
		JOIN bjj_session_tags t ON t.user_id = d.user_id AND t.technique_id = d.technique_id AND t.event = 'scored'
		JOIN sessions s ON s.id = t.session_id
		WHERE d.event = 'drilled' AND ds.ended_at IS NOT NULL AND s.started_at > ds.started_at AND `+inYear)
	badge("new peak (28+ days after)", `
		WITH l AS (`+lifts+`)
		SELECT a.user_id FROM l a JOIN l b ON a.user_id = b.user_id AND a.exercise_id = b.exercise_id
		WHERE b.started_at <= a.started_at - interval '28 days'
		GROUP BY a.user_id, a.exercise_id, a.session_id, a.weight_kg HAVING a.weight_kg > max(b.weight_kg)`)
	badge("took the light week", `
		SELECT s.user_id FROM sessions s WHERE `+inYear+` AND s.sport = 'strength'
		GROUP BY s.user_id, date_trunc('week', s.started_at AT TIME ZONE 'UTC') HAVING bool_and(s.intent = 'deload')`)
	if firstErr != nil {
		return firstErr
	}

	// The "What you earned" card: the badges above overlap, so their totals do
	// not say how many athletes it has or how full it is.
	held := [3]int{}
	for _, n := range earned {
		held[min(n, 3)-1]++
	}
	fmt.Fprintf(w, "what you earned: 1 badge %d, 2 badges %d, 3 or more %d\n", held[0], held[1], held[2])

	return turn(ctx, tx, periods, from, to, w)
}

// period is the athlete's own stretch of the year: the recap's first day to the
// end of its last.
type period struct{ from, to time.Time }

func printCounts(w io.Writer, label string, counts map[string]int) {
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		fmt.Fprintf(w, "  %s %-20s %d\n", label, k, counts[k])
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
	// The slack is for floating point: 70% less 45% comes out under 0.25.
	return p < 0.5 && q > 0.5 && q-p >= 0.25-1e-9 && q-p >= 2.4*se
}

// turn splits each athlete's period at its middle date and counts who passes
// the gate, and who has enough exchanges to be judged at all.
func turn(ctx context.Context, tx pgx.Tx, periods map[string]period, from, to time.Time, w io.Writer) error {
	users := slices.Collect(maps.Keys(periods))
	rows, err := tx.Query(ctx, `
		SELECT t.user_id, t.position, t.event, t.count, s.id, s.started_at
		FROM bjj_session_tags t JOIN sessions s ON s.id = t.session_id
		WHERE t.user_id = ANY($1) AND s.started_at >= $2 AND s.started_at < $3 AND s.ended_at IS NOT NULL
		  AND t.event IN ('scored', 'attempted', 'conceded', 'defended') AND t.position <> ''`,
		users, from, to)
	if err != nil {
		return failed("turn", err)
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
			return failed("turn", err)
		}
		tags[user] = append(tags[user], t)
	}
	if err := rows.Err(); err != nil {
		return failed("turn", err)
	}
	judged, passed := 0, 0
	for user, list := range tags {
		middle := periods[user].from.Add(periods[user].to.Sub(periods[user].from) / 2)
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
	fmt.Fprintf(w, "the turn: athletes with any exchange %d, with 25+ per half in a position %d, passing %d\n",
		len(tags), judged, passed)
	return nil
}
