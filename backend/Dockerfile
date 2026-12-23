# Builds every binary under cmd/* into /app/bin/. Railway services all use
# this same image; which binary actually runs is decided per-service by the
# start command in the matching railway/*.toml (see railway/api.toml).
#
# The patch version is PINNED, and it must move in the same commit as the `go`
# directive in go.mod -- the two are one decision, not two.
#
# Why pinned rather than a floating `golang:1.26-alpine`: this image's toolchain
# is where the DEPLOYED BINARY's standard library comes from, while CI tests and
# scans whatever `go-version-file: backend/go.mod` resolves to. A floating tag
# can drift in BOTH directions away from that:
#
#   * Behind the directive -- caught loudly. The official golang images set
#     GOTOOLCHAIN=local, so the image cannot fetch a toolchain to cover the gap
#     and `go mod download` fails by name:
#       go: go.mod requires go >= 1.26.12 (running go 1.26.7; GOTOOLCHAIN=local)
#     (Reproduced against a real stale base, go1.26.7, with --network none.)
#   * AHEAD of the directive -- SILENT, and this is the case that decided it.
#     The moment go1.26.13 ships, a fresh pull builds the deployed binary with
#     .13 while CI tested and scanned .12. Nothing anywhere reports that, and it
#     is exactly the "CI and the image disagree" state H45 (#1274) was filed on.
#
# Floating buys nothing to offset that. CI's govulncheck scans the DIRECTIVE's
# toolchain, so the next stdlib advisory batch turns it red and forces a go.mod
# edit regardless -- a floating base saves no work, it only gives up
# reproducibility. Bump both lines together; govulncheck will tell you when.
FROM golang:1.26.12-alpine AS build

WORKDIR /src

COPY go.mod go.sum* ./
RUN go mod download

COPY . .

# The -X stamps the deploy attestation into cmd/migrate.
#
# cmd/migrate REFUSES to apply migrations to a database that is not local
# unless it can prove the migration set is what origin/main holds. Inside this
# image there is no git and no repository to compare against, so the proof is
# this link-time stamp instead: the image was built by the deploy pipeline from
# the ref that pipeline is wired to, and its /app/migrations is whatever that
# ref contained.
#
# This is what keeps the legitimate path free. A real deploy sets no
# environment variable, answers no prompt and disables nothing — the binary
# already carries the attestation. There is deliberately no env-var equivalent:
# anything readable from a shell would be exported in a shell profile within a
# fortnight, and the guard would be decoration. Forging this locally takes a
# deliberate ldflags invocation, which is not something anyone does by accident.
#
# See backend/internal/platform/migrateguard and issue #465.
RUN CGO_ENABLED=0 go build \
      -ldflags "-X github.com/dmytro-ch21/vola/backend/internal/platform/migrateguard.BuildChannel=deploy" \
      -o /app/bin/ ./cmd/...

# H49 (#1286): 3.24, not 3.20 — the version and the `apk upgrade` below are
# one decision, not two.
#
# Alpine 3.20 reached END OF LIFE on 2026-04-01, 3.21 on 2026-11-01, 3.23 runs
# only to 2027-11-01; 3.24 runs to 2028-06-01 (alpinelinux.org/releases.json).
#
# #1286 concluded the opposite — "every newer tag is worse: 3 or 13 findings" —
# on a sound measurement of the wrong pair: it compared BARE newer images
# against a bare 3.20, while the fix adds the upgrade line regardless. With the
# upgrade applied, 3.20 and 3.24 both scan at ZERO HIGH/CRITICAL.
#
# But those two zeros DO NOT MEAN THE SAME THING, and that is the real reason
# to move. Upgraded 3.20 still carries busybox 1.36.1-r31; upgraded 3.24 gets
# 1.37.0-r35. 3.20's secdb simply stops listing busybox fixes — so its zero is
# partly "no fixes are published for this branch any more", not "the packages
# are current". The silent green below was already beginning.
#
# How that failure actually works, stated carefully because the obvious
# explanation is wrong: it is NOT that unfixed CVEs show up as `not-fixed` and
# get dropped by `ignore-unfixed`. Alpine's secdb records FIXES only, so a
# vulnerability never fixed on a branch does not appear in the feed at all,
# with or without that flag. An EOL branch therefore goes quiet rather than
# loud — the scan keeps printing zero while the packages age. That is a silent
# green, and it is strictly worse than the loud red this change clears.
#
# Note also that an EOL branch is not immediately abandoned: 3.20's own musl
# fix (1.2.5-r4) was built 2026-10-21, over six months past its EOL. The
# guarantee ends; individual fixes still land. Which is exactly what makes it
# untrustworthy — some do, some (busybox here) do not, and nothing says which.
#
# One behavioural difference worth knowing: the `app` user's uid/gid moves from
# 100/101 to 101/102 across this bump. Nothing in `railway/` references a uid
# and the container writes no host-mounted volume, so this is noted rather than
# handled.
#
# H51 (#1288): this base is now CHECKED, not merely commented — but NOT by
# reading this line. `scripts/check-base-image-eol.py` reads the OS Trivy
# reports for the image CI actually builds (`Metadata.OS`, e.g. `3.24.4`) and
# fails once that branch is past its EOL date, within 60 days of it, unknown to
# the vendored snapshot of alpinelinux.org/releases.json, or undeterminable.
#
# Reading the built image rather than this file is deliberate twice over. Four
# review rounds found nine ways a `FROM`-line parser diverged from Docker's own
# lexer, ending with `syntax=` directives that select a different BuildKit
# frontend and so cannot be parsed at all. And the scan judges what SHIPPED
# where this line only records what was REQUESTED — which is the H49 mechanism
# itself, since `alpine:3.20` kept resolving to fresh patch builds of a dead
# branch while the `FROM` line never changed. So editing this tag is not what
# the guard watches; the image is.
FROM alpine:3.24

# This stage upgrades while the build stage above pins the toolchain EXACTLY,
# and the two look contradictory until you name what each protects:
#   - Build stage: the deployed binary's stdlib must be the one CI scanned with
#     govulncheck, so an unpinned toolchain would make the scan describe a
#     different binary than the one shipped (H45/#1274).
#   - This stage: carries ca-certificates and the base and nothing else, runs
#     CGO_ENABLED=0 static binaries, so the only thing the upgrade can pull is
#     the published security-patch set. Pinning it would mean choosing to ship
#     known-fixed CVEs.
# "Floating" overstates it, though: Docker caches this RUN layer against the
# parent image and the command string, so it does not re-run until the
# `alpine:3.24` tag moves or the cache is dropped. A cold CI build can
# therefore scan newer packages than a warm build ships — the same
# scan-describes-a-different-image problem the build-stage pin exists to avoid,
# and not one this change solves.
RUN apk upgrade --no-cache && \
    apk add --no-cache ca-certificates && \
    addgroup -S app && adduser -S app -G app

COPY --from=build /app/bin/ /app/bin/
COPY migrations/ /app/migrations/

# The pre-deploy chain, as a script rather than a command string.
#
# Railway executes preDeployCommand as argv and does not run it through a
# shell: "/app/bin/migrate up && /app/bin/seed" ran migrations and never ran
# seed, leaving staging with an empty exercise catalog behind a green
# healthcheck.
#
# Specifically, migrate exited 0 from a clean `up`. Since cmd/migrate rejects
# anything but exactly one argument, it cannot have received `&&` and the seed
# path and ignored them — Railway dropped them during parsing. How it handles
# quotes is still unobserved, so `sh -c '...'` would be a fix resting on an
# assumption. A single token has nothing to split and no such dependency.
RUN printf '#!/bin/sh\nset -eu\n/app/bin/migrate up\n/app/bin/seed\n' \
      > /app/bin/predeploy && chmod +x /app/bin/predeploy

USER app
WORKDIR /app

# Overridden per-service by railway/*.toml's startCommand.
CMD ["/app/bin/api"]
