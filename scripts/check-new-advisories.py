#!/usr/bin/env python3
"""Fail when a branch ADDS an npm package carrying a high or critical advisory.

H46 (#1276). `check-verify-chain.py` asserts every `package.json` gate is in
the `verify` chain, which is real — but three PR gates are standalone
workflows and were invisible to it. The expensive one was **Dependency
review**: on #1275, pinning `eas-cli@24.8.0` pulled in `joi@17.11.0`
transitively with two HIGH advisories, and local `verify` was green on
everything that branch touched. The failure appeared only as a red check in
CI, and only because somebody read the checks instead of trusting the local
run.

WHY THIS IS A DIFF GATE, AND WHY THE OBVIOUS FIX WOULD HAVE BEEN DELETED
-----------------------------------------------------------------------
The ticket proposed `pnpm audit --audit-level=high` in `verify`. Measured on
`main` at e0664ac3, that reports **54 high and 6 critical** — every one of
them transitive through Expo's own toolchain (`@expo/cli` -> `node-forge`,
and so on), none of them anything this repo chose or can currently drop. A
gate that is red on `main` on the day it ships is a gate somebody removes
within a week, taking the problem it solved with it, and the removal looks
like unblocking rather than regression. That is CLAUDE.md's "And verify that
it can PASS" rule, and the measurement is what caught it.

`actions/dependency-review-action` does not have that problem because it is
not an absolute gate: it compares the PR's base against its head and reports
only what the PR INTRODUCES. So the local equivalent has to do the same thing
-- hence this script compares lockfiles rather than scanning one.

WHAT IT IS NOT
--------------
An approximation, deliberately, and it does not replace the CI job:

- It reads `pnpm-lock.yaml`, so it sees npm dependencies only. Go modules are
  covered separately by `check:govulncheck-api` / `check:govulncheck-engine`,
  which are already in the chain.
- It compares against the merge base with `origin/main`. On `main` itself the
  added set is empty and the check is trivially green -- correct, since `main`
  introduces nothing relative to itself, and the pre-existing 60 are not this
  gate's business.
- The advisory data comes from `pnpm audit --json`, i.e. the registry. There
  is no vendored database to go stale, and no offline mode: a check that went
  green when it could not reach the advisory source would be the
  absence-reads-as-answer failure this whole file exists to close.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCK = ROOT / "pnpm-lock.yaml"
BASE_REF = "origin/main"
BLOCKING = {"high", "critical"}

# `pnpm-lock.yaml` keys packages as `  name@version:` under `packages:` and
# `snapshots:`. Scoped names carry their own `@`, so the split is on the LAST
# one -- `@babel/core@7.0.0` is name `@babel/core`, not `` / `babel/core@7.0.0`.
PKG_LINE = re.compile(r"^  (?P<spec>(?:@[^/@\s]+/)?[^@\s]+@[^:\s]+):\s*$")


def specs(lock_text: str) -> set[str]:
    """Every `name@version` the lockfile pins."""
    return {m.group("spec") for m in (PKG_LINE.match(l) for l in lock_text.splitlines()) if m}


def name_of(spec: str) -> str:
    return spec[: spec.rindex("@")]


def base_lock() -> str | None:
    """The lockfile as of the merge base with origin/main, or None."""
    try:
        mb = subprocess.run(
            ["git", "merge-base", BASE_REF, "HEAD"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout.strip()
        return subprocess.run(
            ["git", "show", f"{mb}:pnpm-lock.yaml"],
            cwd=ROOT, capture_output=True, text=True, check=True,
        ).stdout
    except subprocess.CalledProcessError:
        return None


def advisories() -> dict[str, list[dict]] | None:
    """`pnpm audit --json`, grouped by package name. None if unreachable."""
    try:
        proc = subprocess.run(
            ["pnpm", "audit", "--json"],
            cwd=ROOT, capture_output=True, text=True, timeout=300,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    # pnpm exits non-zero when it FINDS advisories, so the exit code says
    # nothing about whether the call worked. The payload does.
    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        return None
    out: dict[str, list[dict]] = {}
    for adv in (data.get("advisories") or {}).values():
        out.setdefault(adv.get("module_name", ""), []).append(adv)
    if not out and "advisories" not in (proc.stdout or ""):
        return None  # no payload at all -> treat as unreachable, never as clean
    return out


def self_test() -> int:
    """Parsing and set-difference, with the real #1275 case as a fixture."""
    cases = [
        ("  joi@17.11.0:\n", {"joi@17.11.0"}, "plain name"),
        ("  @babel/core@7.0.0:\n", {"@babel/core@7.0.0"}, "scoped name keeps its slash"),
        ("  node-forge@1.3.1:\n", {"node-forge@1.3.1"}, "hyphenated name"),
        ("packages:\n  a@1.0.0:\n    resolution: {integrity: sha512-x}\n",
         {"a@1.0.0"}, "ignores indented non-package lines"),
        ("  not-a-package:\n", set(), "a key with no version is not a package"),
    ]
    bad = 0
    for text, want, why in cases:
        got = specs(text)
        if got != want:
            print(f"  SELF-TEST FAIL ({why}): {got!r} != {want!r}", file=sys.stderr)
            bad += 1
    if name_of("@babel/core@7.0.0") != "@babel/core":
        print("  SELF-TEST FAIL: scoped name split on the wrong @", file=sys.stderr)
        bad += 1
    if name_of("joi@17.11.0") != "joi":
        print("  SELF-TEST FAIL: plain name split wrong", file=sys.stderr)
        bad += 1

    # The real case: a base without joi, a head with it.
    base = specs("packages:\n  react@19.0.0:\n")
    head = specs("packages:\n  react@19.0.0:\n  joi@17.11.0:\n")
    added = head - base
    if added != {"joi@17.11.0"}:
        print(f"  SELF-TEST FAIL (#1275 fixture): added = {added!r}", file=sys.stderr)
        bad += 1
    # And the inverse, so the diff cannot pass by reporting everything.
    if (base - head) != set():
        print("  SELF-TEST FAIL: removals leaked into the added set", file=sys.stderr)
        bad += 1
    if specs(LOCK.read_text()) == set():
        print("  SELF-TEST FAIL: the real lockfile parsed to zero packages, "
              "which means the reader is broken, not that the tree is empty.",
              file=sys.stderr)
        bad += 1

    if bad:
        return 1
    print(f"all cases pass ({len(cases) + 4} assertions, incl. the #1275 joi fixture)")
    return 0


def main() -> int:
    if "--self-test" in sys.argv:
        return self_test()

    if not LOCK.exists():
        print("pnpm-lock.yaml is missing.", file=sys.stderr)
        return 1

    head = specs(LOCK.read_text())
    if not head:
        print("pnpm-lock.yaml parsed to zero packages — the reader is broken, "
              "not the tree. Fix the parser; do not read this as clean.",
              file=sys.stderr)
        return 1

    base_text = base_lock()
    if base_text is None:
        print(f"could not read pnpm-lock.yaml at the merge base with {BASE_REF} "
              "(is the remote fetched?). Not treating that as 'nothing added'.",
              file=sys.stderr)
        return 1

    added = head - specs(base_text)
    if not added:
        print(f"no npm packages added relative to {BASE_REF} — nothing for this gate to check")
        return 0

    adv = advisories()
    if adv is None:
        print(f"{len(added)} package(s) added relative to {BASE_REF}, but the "
              "advisory source could not be reached. A green answer here would "
              "mean 'nobody asked', which is not the same as 'nothing found'.",
              file=sys.stderr)
        return 1

    hits: list[tuple[str, dict]] = []
    for spec in sorted(added):
        for a in adv.get(name_of(spec), []):
            if (a.get("severity") or "").lower() in BLOCKING:
                hits.append((spec, a))

    if hits:
        print(f"this branch ADDS {len(hits)} high/critical advisor"
              f"{'y' if len(hits) == 1 else 'ies'} that {BASE_REF} does not carry:\n",
              file=sys.stderr)
        for spec, a in hits:
            print(f"  {spec}  [{a.get('severity')}]  {a.get('title', '?')}", file=sys.stderr)
            if a.get("url"):
                print(f"      {a['url']}", file=sys.stderr)
        print("\nThis is what CI's `Dependency review` job reports, asked before the "
              "push instead of after. Pre-existing advisories on the base are "
              "deliberately NOT counted — only what this branch introduces.",
              file=sys.stderr)
        return 1

    print(f"{len(added)} npm package(s) added relative to {BASE_REF}, none carrying "
          "a high or critical advisory")
    return 0


if __name__ == "__main__":
    sys.exit(main())
