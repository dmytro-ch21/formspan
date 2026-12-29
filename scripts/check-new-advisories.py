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

KNOWN LIMITATION, measured rather than reasoned about
-----------------------------------------------------
`pnpm audit` reports advisories for packages in the RESOLVED dependency graph,
not for every line in the lockfile. Injecting a `joi@17.11.0:` entry into
`pnpm-lock.yaml` by hand -- no importer referencing it, a fabricated integrity
-- and running this gate produced "1 package added, none carrying a high or
critical advisory": the diff correctly identified `joi` as added, and the
lookup found nothing, because `pnpm audit` never mentioned it. On the real
#1275 branch `joi` was genuinely installed as a transitive dependency of
`eas-cli`, so `pnpm audit` would have reported it and this gate would have
fired.

So the diff half is exact and the lookup half inherits `pnpm audit`'s view.
That is a real narrowing and it is stated here rather than buried: this gate
catches an added package that is actually installed, which is the case that
occurs after `pnpm install`, and it will not catch a lockfile edited without
installing. A version keyed directly against an advisory database -- OSV's
`querybatch`, say -- would not have that limitation; it was attempted here and
the API was unreachable from this environment (`CERTIFICATE_VERIFY_FAILED`),
so it is left as the obvious improvement rather than claimed as done.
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

# `pnpm-lock.yaml` keys packages at indent 2 under `packages:` / `snapshots:`.
# Three things the obvious regex gets wrong, all of them measured against the
# real file rather than assumed:
#
# 1. SCOPED KEYS ARE QUOTED. pnpm writes `  '@babel/core@7.29.7':`, not
#    `  @babel/core@7.29.7:` -- because a leading `@` would otherwise be YAML's
#    reserved indicator. The first version of this reader did not accept the
#    quotes and therefore matched ZERO scoped packages: 1,929 specs found,
#    1,020 quoted keys silently skipped, including every `@expo/*`, `@clerk/*`
#    and `@babel/*` -- precisely the namespaces this repo's advisories live in.
#    Its self-test passed, because the fixture was written in the unquoted form
#    the author assumed. Caught by review, not by the test.
# 2. PEER SUFFIXES. `'@babel/core@7.29.7(supports-color@8.1.1)'` is one entry
#    for one package; the parenthesised part is the peer context. Splitting on
#    the last `@` without stripping it yields the peer's name, not the
#    package's.
# 3. Scoped names carry their own `@`, so the version split is on the LAST one
#    that is not inside a peer suffix.
PKG_LINE = re.compile(r"^  (?P<q>'?)(?P<spec>(?:@[^/@\s']+/)?[^@\s']+@[^:\s']+)(?P=q):\s*$")
PEER_SUFFIX = re.compile(r"\(.*\)$")


def specs(lock_text: str) -> set[str]:
    """Every `name@version` the lockfile pins, peer suffixes stripped."""
    out = set()
    for line in lock_text.splitlines():
        m = PKG_LINE.match(line)
        if m:
            out.add(PEER_SUFFIX.sub("", m.group("spec")))
    return out


def name_of(spec: str) -> str:
    """The package name. `@babel/core@7.0.0` -> `@babel/core`, `joi@1.2` -> `joi`."""
    return PEER_SUFFIX.sub("", spec)[: PEER_SUFFIX.sub("", spec).rindex("@")]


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


def group(data: object) -> dict[str, list[dict]] | None:
    """`pnpm audit --json`'s payload, grouped by package name. None = unusable.

    Validates the STRUCTURE, never the text. The first version asked
    `"advisories" not in proc.stdout`, which an error payload satisfies
    trivially -- pnpm's own failure messages carry the
    `/security/advisories/bulk` endpoint URL in them, so a registry error would
    have parsed as a clean tree. A security gate that reads an error as a pass
    is worse than no gate, because it reports success. Caught by review.

    It is a separate function so `--self-test` can exercise THIS code rather
    than a copy of its logic. The first self-test reimplemented the checks
    inline, so mutating the real validation left the suite green -- a guard
    tested by a reimplementation of itself is true by construction, which is
    the apparatus failure this repo keeps finding. Caught by mutation #3.
    """
    if not isinstance(data, dict):
        return None
    if data.get("error"):
        return None
    adv_map = data.get("advisories")
    if not isinstance(adv_map, dict):
        return None
    out: dict[str, list[dict]] = {}
    for adv in adv_map.values():
        if isinstance(adv, dict):
            out.setdefault(adv.get("module_name", ""), []).append(adv)
    return out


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
    return group(data)


def self_test() -> int:
    """Parsing and set-difference, against the REAL lockfile forms.

    The first version of this self-test passed while the reader matched zero
    scoped packages, because its fixture was `  @babel/core@7.0.0:` -- the form
    the author assumed -- and pnpm actually writes `  '@babel/core@7.29.7':`.
    A stub built from an assumption cannot falsify that assumption. Every
    fixture below is now copied from the shape the real file uses, and the
    controls at the end assert that against the real file rather than trusting
    the fixtures.
    """
    cases = [
        ("  joi@17.11.0:\n", {"joi@17.11.0"}, "plain name, unquoted"),
        ("  '@babel/core@7.29.7':\n", {"@babel/core@7.29.7"}, "scoped name IS QUOTED in the real file"),
        ("  '@babel/core@7.29.7(supports-color@8.1.1)':\n", {"@babel/core@7.29.7"},
         "peer suffix stripped, not read as the peer's version"),
        ("  node-forge@1.3.1:\n", {"node-forge@1.3.1"}, "hyphenated name"),
        ("packages:\n  a@1.0.0:\n    resolution: {integrity: sha512-x}\n",
         {"a@1.0.0"}, "ignores indented non-package lines"),
        ("  not-a-package:\n", set(), "a key with no version is not a package"),
        ("    nested@1.0.0:\n", set(), "indent 4 is not a package key"),
    ]
    bad = 0
    for text, want, why in cases:
        got = specs(text)
        if got != want:
            print(f"  SELF-TEST FAIL ({why}): {got!r} != {want!r}", file=sys.stderr)
            bad += 1

    for spec, want, why in [
        ("@babel/core@7.29.7", "@babel/core", "scoped split on the version @, not the scope @"),
        ("joi@17.11.0", "joi", "plain split"),
        ("@babel/core@7.29.7(supports-color@8.1.1)", "@babel/core", "peer suffix ignored"),
    ]:
        if name_of(spec) != want:
            print(f"  SELF-TEST FAIL ({why}): {name_of(spec)!r} != {want!r}", file=sys.stderr)
            bad += 1

    # The real case, in the real form: a base without joi, a head with it.
    base = specs("packages:\n  react@19.0.0:\n  node-forge@1.3.1:\n")
    head = specs("packages:\n  react@19.0.0:\n  node-forge@1.3.1:\n  joi@17.11.0:\n")
    if (head - base) != {"joi@17.11.0"}:
        print(f"  SELF-TEST FAIL (#1275 fixture): added = {head - base!r}", file=sys.stderr)
        bad += 1
    if (base - head) != set():
        print("  SELF-TEST FAIL: removals leaked into the added set", file=sys.stderr)
        bad += 1
    # A SCOPED package must survive the diff too -- the case the old reader
    # dropped entirely, and the one an advisory is most likely to be keyed on.
    sbase = specs("packages:\n  '@expo/cli@0.1.0':\n")
    shead = specs("packages:\n  '@expo/cli@0.1.0':\n  '@expo/code-signing-certificates@0.0.5':\n")
    if (shead - sbase) != {"@expo/code-signing-certificates@0.0.5"}:
        print(f"  SELF-TEST FAIL (scoped diff): {shead - sbase!r}", file=sys.stderr)
        bad += 1

    # ---- controls against the REAL lockfile, not the fixtures ----
    real = specs(LOCK.read_text())
    if not real:
        print("  SELF-TEST FAIL: the real lockfile parsed to zero packages, which "
              "means the reader is broken, not that the tree is empty.", file=sys.stderr)
        bad += 1
    if not any(sp.startswith("@") for sp in real):
        print("  SELF-TEST FAIL: the real lockfile yielded NO scoped packages. "
              "pnpm quotes every scoped key, so a reader that rejects quotes "
              "silently skips ~1,000 of them -- the original defect, returning.",
              file=sys.stderr)
        bad += 1
    if any("'" in sp or sp.endswith(")") for sp in real):
        print("  SELF-TEST FAIL: a parsed spec still carries a quote or a peer "
              "suffix; it will never match an advisory's module_name.", file=sys.stderr)
        bad += 1

    # ---- the advisory reader must not read an error as a clean tree ----
    import json as _json
    error_payload = _json.dumps({
        "error": {"message": "request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed"}
    })
    empty_payload = _json.dumps({"advisories": {}})
    checks = [
        (error_payload, None, "an error payload mentioning the advisories URL is NOT a clean tree"),
        # The shape that ISOLATES the error check: an error AND a
        # well-formed-but-empty advisories map. Without this fixture, disabling
        # the `data.get("error")` branch left the suite green, because the
        # error-only payload was caught by the missing-`advisories` branch
        # instead. Two guards, one fixture, and the mutation walked straight
        # through the gap. Found by mutation #3, twice.
        (_json.dumps({"error": {"message": "ETIMEDOUT"}, "advisories": {}}), None,
         "an error payload that ALSO carries an advisories map is not clean"),
        (empty_payload, {}, "a genuine empty result is clean, and distinguishable from an error"),
        ('{"advisories": null}', None, "a null advisories field is not a clean tree"),
        ('[]', None, "a non-object payload is not a clean tree"),
    ]
    for payload, want, why in checks:
        try:
            data = _json.loads(payload)
        except Exception:
            data = None
        got = group(data)          # the REAL function, not a copy of its logic
        if got != want:
            print(f"  SELF-TEST FAIL ({why}): {got!r} != {want!r}", file=sys.stderr)
            bad += 1

    if bad:
        return 1
    total = len(cases) + 3 + 3 + 3 + len(checks)
    print(f"all cases pass ({total} assertions, incl. the #1275 joi fixture, the "
          f"quoted-scoped-key control against the real lockfile ({len(real)} specs, "
          f"{sum(1 for x in real if x.startswith('@'))} scoped), and the "
          f"error-is-not-clean fixtures)")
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
