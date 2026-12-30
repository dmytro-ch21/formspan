package worker

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// probeReadWrite is the "small real write/read against its own database"
// N150/#554's design guidance names for the 5-concurrent-workers
// reproduction — real Postgres traffic against the run's own ephemeral
// database and role, not a no-op connect.
func probeReadWrite(ctx context.Context, dbURL string) error {
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, `CREATE TABLE worker_probe(x int)`); err != nil {
		return fmt.Errorf("create: %w", err)
	}
	if _, err := conn.Exec(ctx, `INSERT INTO worker_probe(x) VALUES (1)`); err != nil {
		return fmt.Errorf("insert: %w", err)
	}
	var x int
	if err := conn.QueryRow(ctx, `SELECT x FROM worker_probe`).Scan(&x); err != nil {
		return fmt.Errorf("select: %w", err)
	}
	if x != 1 {
		return fmt.Errorf("round-trip mismatch: got %d, want 1", x)
	}
	return nil
}

// rendezvousTimeout is the one wall-clock bound in this test, and it is not a
// performance bound: a passing run never waits on it. It only says how long
// the first worker to arrive at a point waits for the other four before they
// are declared queued behind it. Measured 2026-12-29 (F71), the widest gap
// between first and last arrival was 263ms across 30 runs at load average
// 85-126 (10-CPU host, 40 host and 8 Docker-VM busy loops on top of other
// sessions). Keep it well under the package's own `go test -timeout 3m`, so
// that real serialization reds as this test's failure and not as a package
// panic.
const rendezvousTimeout = 45 * time.Second

// rendezvous holds each of n workers at a named point until all n are there.
// Parallel workers all get there however slow the host is. A worker queued
// behind something another one holds never does, because the holder is
// waiting here for it.
type rendezvous struct {
	n       int
	timeout time.Duration

	mu     sync.Mutex
	points map[string]*meeting
	stuck  string        // why it was broken by a timeout; empty otherwise
	broken chan struct{} // closed once nobody should wait any more
}

type meeting struct {
	arrived int
	first   time.Time
	spread  time.Duration // first arrival to last
	all     chan struct{}
}

func newRendezvous(n int, timeout time.Duration) *rendezvous {
	return &rendezvous{n: n, timeout: timeout, points: map[string]*meeting{}, broken: make(chan struct{})}
}

func (r *rendezvous) arrive(point string) {
	r.mu.Lock()
	m := r.points[point]
	if m == nil {
		m = &meeting{first: time.Now(), all: make(chan struct{})}
		r.points[point] = m
	}
	m.arrived++
	if m.arrived == r.n {
		m.spread = time.Since(m.first)
		close(m.all)
	}
	r.mu.Unlock()

	select {
	case <-m.all:
	case <-r.broken:
	case <-time.After(r.timeout):
		r.release(fmt.Sprintf("only %d of %d workers reached %q within %s",
			m.count(r), r.n, point, r.timeout))
	}
}

func (m *meeting) count(r *rendezvous) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return m.arrived
}

// release lets every current and future waiter through. reason is empty when
// a worker failed for its own cause, which is not evidence of serialization.
func (r *rendezvous) release(reason string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	select {
	case <-r.broken:
	default:
		r.stuck = reason
		close(r.broken)
	}
}

// meetAtGit puts a `git` in front of the real one on PATH that waits at the
// rendezvous before running any of the given subcommands.
func meetAtGit(t *testing.T, r *rendezvous, subcommands ...string) {
	t.Helper()
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	bin, signals := t.TempDir(), t.TempDir()
	script := fmt.Sprintf(`#!/bin/sh
case "$1" in
%s)
	: > '%[2]s'/"$1.$$.arrived"
	while [ ! -e '%[2]s'/"$1.$$.go" ]; do
		[ -d '%[2]s' ] || exit 1
		sleep 0.02
	done ;;
esac
exec '%[3]s' "$@"
`, strings.Join(subcommands, "|"), signals, realGit)
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	go func() {
		seen := map[string]bool{}
		for {
			select {
			case <-done:
				return
			case <-time.After(10 * time.Millisecond):
			}
			arrivals, _ := filepath.Glob(filepath.Join(signals, "*.arrived"))
			for _, path := range arrivals {
				if seen[path] {
					continue
				}
				seen[path] = true
				go func() {
					sub, _, _ := strings.Cut(filepath.Base(path), ".")
					r.arrive("git " + sub)
					_ = os.WriteFile(strings.TrimSuffix(path, ".arrived")+".go", nil, 0o644)
				}()
			}
		}
	}()
}

// meetAtPostgres returns adminURL rerouted through a local proxy that waits
// at the rendezvous before forwarding any of the given statements.
func meetAtPostgres(t *testing.T, r *rendezvous, adminURL string, statements ...string) string {
	t.Helper()
	u, err := url.Parse(adminURL)
	if err != nil || u.Host == "" {
		t.Fatalf("TEST_DATABASE_URL must be a postgres:// URL (parse error: %v)", err != nil)
	}
	upstream := u.Host
	if u.Port() == "" {
		upstream = net.JoinHostPort(u.Hostname(), "5432")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			client, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer client.Close()
				server, err := net.Dial("tcp", upstream)
				if err != nil {
					return
				}
				defer server.Close()
				go func() { _, _ = io.Copy(client, server) }()
				buf := make([]byte, 32<<10)
				for {
					n, err := client.Read(buf)
					for _, s := range statements {
						if bytes.Contains(buf[:n], []byte(s+" ")) {
							r.arrive("postgres " + s)
						}
					}
					if _, werr := server.Write(buf[:n]); err != nil || werr != nil {
						return
					}
				}
			}()
		}
	}()
	u.Host = ln.Addr().String()
	q := u.Query()
	q.Set("sslmode", "disable") // the proxy has to be able to read statements
	u.RawQuery = q.Encode()
	return u.String()
}

// TestFiveConcurrentWorkersProvisionWithoutSerializing is steps-to-test #1
// from N150/#554: 5 goroutines, each provisioning its OWN ephemeral database
// via Runner.Provision and doing a real write/read against it.
//
// "Without serializing" is tested as: all 5 can be in the same step at the
// same time. Each external step Provision takes (git clone, checkout, remote;
// CREATE ROLE, CREATE DATABASE, ALTER DATABASE) waits for all 5 workers to
// reach it, and so does holding all 5 finished workspaces at once. A lock,
// pool or queue spanning any of those leaves the others unable to arrive.
//
// It deliberately compares no durations (F71/#1308). A wall-clock ratio
// against a single-worker baseline went red on a loaded CI runner with all 5
// workers overlapping, and sum(per-worker)/wall-clock does not separate the
// cases either: a worker's duration includes its time in the queue.
func TestFiveConcurrentWorkersProvisionWithoutSerializing(t *testing.T) {
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	src, first, _ := makeSourceRepo(t)

	const n = 5
	const live = "all workspaces provisioned and in use"
	gitSteps := []string{"clone", "checkout", "remote"}
	sqlSteps := []string{"CREATE ROLE", "CREATE DATABASE", "ALTER DATABASE"}

	r := newRendezvous(n, rendezvousTimeout)
	meetAtGit(t, r, gitSteps...)
	proxied := meetAtPostgres(t, r, admin, sqlSteps...)

	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			runner := &Runner{RepoURL: src, WorkRoot: t.TempDir(), AdminDBURL: proxied}
			ws, err := runner.Provision(ctx, int64(9301+i), 1, fmt.Sprintf("worker-%d", i), first, nil, "")
			if err != nil {
				errs[i] = fmt.Errorf("provision: %w", err)
				r.release("")
				return
			}
			defer func() {
				if err := ws.Teardown(context.Background()); err != nil && errs[i] == nil {
					errs[i] = fmt.Errorf("teardown: %w", err)
				}
			}()
			if err := probeReadWrite(ctx, ws.DBURL); err != nil {
				errs[i] = fmt.Errorf("probe: %w", err)
				r.release("")
				return
			}
			r.arrive(live)
		}(i)
	}
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("worker %d failed: %v", i, err)
		}
	}
	if r.stuck != "" {
		t.Fatalf("Provision is serialized: %s. The workers that did arrive were waiting there for the rest, "+
			"so the rest were queued behind something those hold (a lock, a pool, a queue). "+
			"A slow host delays arrivals but does not stop them.", r.stuck)
	}

	// A step nobody waited at was not tested: a renamed git subcommand or a
	// reworded statement must not turn this into a test of nothing.
	points := []string{live}
	for _, s := range gitSteps {
		points = append(points, "git "+s)
	}
	for _, s := range sqlSteps {
		points = append(points, "postgres "+s)
	}
	for _, p := range points {
		m := r.points[p]
		if m == nil || m.arrived != n {
			t.Fatalf("rendezvous %q was not reached by all %d workers — the test no longer observes that step", p, n)
		}
		t.Logf("%-50s all %d arrived within %s of the first", p, n, m.spread)
	}
}
