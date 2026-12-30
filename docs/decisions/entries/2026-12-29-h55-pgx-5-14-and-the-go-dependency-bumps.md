## 2026-12-29 — H55 (#1295): the Go bumps, and the two things pgx changed under us

Replaces dependabot's #1277. pgx goes to 5.14.0 (three security fixes, one of
them high severity), with keyfunc, anthropic-sdk-go, golang-jwt, golang-migrate,
openai-go and x/image.

**jwkset is held at 0.11.4, not 0.13.0.** 0.13.0 declares `go 1.27.0`, which
would move the whole module, and the pinned build image with it, to a new Go
release inside a dependency bump. 0.11.4 is what keyfunc 3.9.2 requires, and the
backend uses jwkset only in a test. Go 1.27 is its own change. Dependabot will
offer 0.13.0 again.

**Both failures were deliberate pgx changes.**

- **The boot ping took 60s, not 10s, and this was a production defect.** Since
  5.12 the pool's background `minConns` pre-fill ignores the deadline of the
  context given to `NewWithConfig` and has a 60s timeout of its own. The ping
  failed on time; the `pool.Close()` after it waited for the pre-fill. `NewPool`
  now pings on a single connection before the pool exists, so the failure path
  has no pool to close. A successful boot costs one extra connection, and the
  pre-fill is no longer cancelled by the boot context.
- **`unrecognized configuration parameter "+search_path"` was a latent bug in a
  test.** Since 5.11 pgx parses URIs as libpq does: `+` in a query value is a
  literal, and `url.Values.Encode` writes a space as `+`. The test now sends
  `search_path` as a parameter of its own.

The same 5.11 parser change applies to `DATABASE_URL`: a `+` in a query value,
or an unencoded `@` in a password, now reads differently. The deployed values
were not read.

**openai-go needed a setting, found in review and not by a test.** 3.56.0 capped
the wait it would take from `Retry-After` at 8s; 3.111.0 waits up to two minutes
when `MaxRetryDelay` is unset. A 429 asking for 20s then outlived the request's
deadline and arrived as a timeout with no status, which is metered: the athlete
would have paid a daily estimate for our rate limit (F16). `newOpenAI` sets the
8s cap. The existing transport tests turn retries off, so they could not see it.

anthropic-sdk-go (the non-default provider) now also retries a 200 whose body
drops part-way, so one call can be billed up to three times. Left as is.

**otel is at 1.47.0, above what anything requires.** The new anthropic-sdk-go
imports the tracing API, which made 1.44.0 reachable and govulncheck flag it
(GO-2026-6974). Nothing registers a tracer provider.
