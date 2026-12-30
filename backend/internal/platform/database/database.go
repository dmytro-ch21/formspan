// Package database provides the shared Postgres connection pool.
package database

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Pool sizing and lifecycle values. N171/#548: these used to be entirely
// pgxpool.New's undocumented defaults; the values below are picked and
// justified against this app's actual deploy shape rather than left implicit.
// If any of the assumptions below (max_connections, service topology) are
// ever confirmed to be different in the real Railway environment, revisit
// these together — they were sized as one budget, not independently.
const (
	// maxConns is the ceiling for THIS pool instance (one per process).
	//
	// Arithmetic: Postgres' own default max_connections is 100.
	// docs/architecture/deployment.md and railway/*.toml record no
	// Railway-specific Postgres plan/tier or connection-limit override for
	// the real `staging` Postgres, so this assumes the common unconfigured
	// default rather than a measured one — that assumption is the one thing
	// here most worth re-checking if it's ever confirmed otherwise.
	//
	// Off that 100, reserve headroom for connections this pool does not
	// account for: Postgres itself reserves a handful for superuser access
	// (superuser_reserved_connections defaults to 3), `cmd/migrate` opens its
	// own short-lived connection during every deploy's pre-deploy step, and
	// staging is reachable by hand via `DATABASE_URL_PUBLIC` for incident
	// response (docs/architecture/deployment.md). Call that reserve 10,
	// leaving ~90 usable across every long-lived pool that can exist at once.
	//
	// Today exactly one long-running service (`api`) holds a pool against
	// this Postgres — `worker`/`admin-api` are planned but not deployed
	// (docs/architecture/deployment.md, "Staging & production" section) — but
	// a rolling Railway deploy briefly runs the OLD and NEW `api` containers
	// side by side, and the planned services will add pools of their own.
	// Budgeting for up to 4 concurrent pool-holding processes (2 overlapping
	// `api` instances mid-deploy, plus `worker` and `admin-api` once they
	// exist) against ~90 usable connections gives ~22 each; 20 is a clean
	// number with a small margin under that.
	//
	// Caught in review, worth naming rather than silently accepting: this
	// budget doesn't count `cmd/seed`, `cmd/exportcontent` or
	// `cmd/shadowreplay`, which also call NewPool and would also get
	// MaxConns=20. All three are short-lived, manually-invoked, one-shot
	// tools rather than long-running services, so the realistic overlap risk
	// is low — but "low" is not "zero": a manually-run `exportcontent`
	// against staging that happens to land mid-rolling-deploy is a real,
	// if unlikely, way to exceed the 4-process assumption above. If the real
	// topology ever grows past 4 concurrent pool-holders (long-running OR
	// one-shot, overlapping), or a confirmed Postgres plan sets
	// max_connections to something else, redo this arithmetic rather than
	// bumping the number on instinct.
	maxConns = 20

	// minConns keeps a small number of connections warm so a request arriving
	// after a quiet period doesn't pay a fresh connect+auth round trip on the
	// pool's first acquire. Kept deliberately small: this is an early-stage
	// product with low steady-state traffic, and holding connections open
	// with nothing to do is exactly what maxConnIdleTime below exists to
	// avoid. 2 absorbs a couple of concurrent requests without a cold
	// connect and is a rounding error against the 20-connection ceiling.
	minConns = 2

	// maxConnLifetime recycles every connection after 30 minutes regardless
	// of use, bounding how long any single server-side resource — a stale
	// query plan pinned to old table statistics, a subtly leaked prepared
	// statement or temp object — can live on one backend. 30-60 minutes is
	// the commonly recommended range; 30 (the shorter end) was picked because
	// this pool is small (20 conns) and recycling one is cheap at this scale,
	// so there's no reason to lean toward the longer end.
	maxConnLifetime = 30 * time.Minute

	// maxConnIdleTime closes an idle connection after 5 minutes so the pool
	// shrinks back toward minConns once a burst of traffic has passed,
	// instead of holding maxConns open indefinitely on the strength of one
	// busy moment.
	maxConnIdleTime = 5 * time.Minute

	// healthCheckPeriod is pgxpool's own documented default (1 minute) for
	// its periodic background liveness check of idle connections — distinct
	// from the bootstrapPingTimeout below, which only covers the one-time
	// startup check. No evidence yet that this app's traffic pattern needs a
	// tighter or looser interval, so this states the default explicitly
	// rather than leaving it implicit.
	healthCheckPeriod = 1 * time.Minute

	// bootstrapPingTimeout bounds the one-time connectivity check NewPool
	// performs at process startup — this is the literal "a dead database
	// blocks boot for a bounded time" acceptance criterion.
	//
	// Deliberately longer than /v1/readyz's own 3-second runtime deadline
	// (backend/cmd/api/readyz.go's readinessDeadline): that check runs
	// repeatedly against a database that is normally already up, so it can
	// afford to be tight. This one runs exactly once, at boot, and has to
	// tolerate a real but slow Postgres cold start (Railway resuming a
	// paused instance, or general cold-start latency during a deploy)
	// without mistaking it for a dead database. 10 seconds is comfortably
	// above a slow-but-real cold start and comfortably below the point where
	// a hung boot becomes indistinguishable from a deploy that is simply
	// still building.
	bootstrapPingTimeout = 10 * time.Second
)

// NewPool opens a connection pool — explicitly configured per the constants
// above rather than left to pgxpool.New's undocumented defaults — and
// confirms the database is actually reachable under a bounded timeout before
// returning, so callers fail fast at startup (within bootstrapPingTimeout)
// rather than hanging indefinitely against a dead database.
//
// The check runs on its own single connection, BEFORE the pool exists, and
// that order is load-bearing. Since pgx 5.12 the pool's background minConns
// pre-fill ignores the cancellation and deadline of the context handed to
// NewWithConfig and carries its own 60-second timeout instead. A failed ping
// through the pool then returns on time, but the pool.Close() that must
// follow it waits for the pre-fill to give up: NewPool took 60s, not 10s,
// against a listener that accepts and never answers (H55/#1295). With no
// pool created on the failure path, there is nothing to wait for.
func NewPool(ctx context.Context, databaseURL string) (*pgxpool.Pool, error) {
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("database: parse config: %w", err)
	}
	config.MaxConns = maxConns
	config.MinConns = minConns
	config.MaxConnLifetime = maxConnLifetime
	config.MaxConnIdleTime = maxConnIdleTime
	config.HealthCheckPeriod = healthCheckPeriod

	if err := bootstrapPing(ctx, config.ConnConfig.Copy()); err != nil {
		return nil, fmt.Errorf("database: bootstrap ping (%s timeout): %w", bootstrapPingTimeout, err)
	}

	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		return nil, fmt.Errorf("database: create pool: %w", err)
	}
	return pool, nil
}

// bootstrapPing connects once, pings and disconnects, all inside
// bootstrapPingTimeout.
func bootstrapPing(ctx context.Context, config *pgx.ConnConfig) error {
	ctx, cancel := context.WithTimeout(ctx, bootstrapPingTimeout)
	defer cancel()

	conn, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close(ctx) }()

	return conn.Ping(ctx)
}
