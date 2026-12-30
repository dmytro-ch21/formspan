#!/usr/bin/env python3
"""Run only the `verify` checks that the files you changed can affect.

    pnpm run verify:affected              # changes since origin/main, incl. uncommitted
    pnpm run verify:affected -- --dry-run # print the plan and run nothing

CI runs a slim suite on every pull request (scripts/bat.py) and everything
nightly, so this is the fast local pass and not the gate. Two rules keep it from skipping something silently:

- a changed file no rule knows about runs the full `verify`;
- a gate with no rule here runs on every change. A rule is how a gate earns the
  right to be skipped, so adding one is optional and adding a gate is not an
  edit to this file.

Exit 0 everything that ran passed, 1 something failed.
"""

import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MOBILE, WEB, ADMIN, API, ENGINE = "apps/mobile/", "apps/web/", "apps/admin/", "backend/", "engine/"
CONTRACTS, DOCS, BRAND = "contracts/", "docs/", "assets/brand/"
APPS = (MOBILE, WEB, ADMIN)

# A change to any of these can affect anything.
EVERYTHING = ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".github/", "packages/", ".vola-agent/",
              "scripts/verify.py")
# Files no check reads.
NOTHING = ("README.md", "CLAUDE.md", ".claude/", ".gitignore", "railway/", "tests/")

# gate in `verify` -> path prefixes that trigger it. A check's own script always
# triggers it too. An empty tuple means only that.
RULES = {
    "check:tasks": ("docs/TASKS.md",),
    "check:doc-merge": (DOCS,),
    "check:verify-chain": (),
    "check:verify-affected": (),
    "check:verify-runner": (),
    "check:bat": ("apps/mobile/lib/__tests__/", "backend/"),
    "check:ci-detector": (),
    "check:pr-work": (),
    "check:evidence-latch": (),
    "check:conflict-label": (),
    "check:vuln-watch": ("backend/go.mod", "engine/go.mod"),
    "check:agent-policy": (CONTRACTS, "apps/mobile/eas.json", "apps/mobile/app.config.js",
                           "apps/mobile/lib/db.ts", "apps/mobile/lib/activities.ts",
                           "apps/admin/src/", "backend/internal/platform/auth/", "backend/migrations/"),
    "check:palette": (BRAND, "apps/mobile/constants/", "apps/web/src/app/", "apps/web/src/lib/",
                      "apps/admin/src/app/"),
    "check:icons": (BRAND, "apps/mobile/components/ui/"),
    "check:design-tokens": (BRAND, "apps/mobile/constants/", "apps/web/src/app/", "apps/admin/src/app/"),
    "check:native-deps-guard": ("apps/mobile/package.json",),
    "check:migration-versions": ("backend/migrations/",),
    "check:python": ("scripts/",),
    "check:grip-parity": (MOBILE, WEB, "backend/internal/modules/exercise/"),
    "check:rate-parity": ("apps/mobile/lib/anthropometry.ts", "backend/internal/modules/nutrition/"),
    "check:telemetry-parity": ("apps/mobile/lib/", "apps/web/src/lib/"),
    "check:timeout-parity": ("apps/mobile/lib/", "apps/web/src/lib/", "apps/admin/src/lib/",
                             "backend/internal/modules/nutrition/"),
    "check:health-permissions-parity": ("apps/mobile/app.config.js", "apps/mobile/lib/healthConnect.ts"),
    "check:units": ("apps/mobile/lib/", "apps/web/src/lib/"),
    "check:unit-literals": (MOBILE, WEB, ADMIN, API),
    "check:evals": ("apps/mobile/lib/bjjSession.ts", "backend/internal/modules/bjj/",
                    "backend/internal/modules/technique/", "docs/evals/"),
    "check:eas-production-safety": ("apps/mobile/eas.json", "apps/mobile/package.json",
                                    "apps/mobile/scripts/"),
    "check:dependabot-scope": ("apps/mobile/package.json", "apps/web/package.json", "apps/admin/package.json"),
    "check:new-advisories": (),
    "check:release-age-exemptions": (),
    "check:expo-compat": ("apps/mobile/package.json",),
    "check:expo-config": ("apps/mobile/app.config.js", "apps/mobile/app.json", "apps/mobile/package.json",
                          "apps/mobile/plugins/"),
    "check:base-image-eol": (),
    "check:expo-native-config": ("apps/mobile/app.config.js", "apps/mobile/app.json",
                                 "apps/mobile/package.json", "apps/mobile/plugins/", "apps/mobile/assets/"),
    "fmt:api": (API,),
    "vet:api": (API,),
    "build:api": (API,),
    "check:govulncheck-api": ("backend/go.mod", "backend/go.sum"),
    "test:contract": (API, CONTRACTS, "docs/design/"),
    "fmt:engine": (ENGINE,),
    "vet:engine": (ENGINE,),
    "build:engine": (ENGINE,),
    "check:govulncheck-engine": ("engine/go.mod", "engine/go.sum"),
    "test:engine": (ENGINE,),
    "lint:openapi": (CONTRACTS, ".redocly.yaml"),
    "lint:mobile": (MOBILE,),
    "check:lint-ratchet": APPS,
    "check:rntl-awaits": (MOBILE,),
    "test:mobile": APPS + (API, CONTRACTS, BRAND),
    # Runs the whole mobile suite again with the clock moved, so only when the
    # clock shim itself changes. The nightly run does it too.
    "check:test-clock": ("apps/mobile/jest.setup.js", "apps/mobile/lib/__tests__/support/"),
    "typecheck:mobile": (MOBILE,),
    "check:brand-copies": (BRAND, "apps/mobile/assets/", "apps/web/public/", "apps/web/src/app/",
                           "apps/admin/src/app/"),
    "check:brand-rasters": (BRAND, "apps/mobile/assets/", "scripts/brand-rasters.json"),
    "lint:web": (WEB,),
    "typecheck:web": (WEB,),
    "test:web": (WEB, CONTRACTS),
    "lint:admin": (ADMIN,),
    "typecheck:admin": (ADMIN,),
    "test:admin": (ADMIN, CONTRACTS),
}


def scripts():
    return json.loads((ROOT / "package.json").read_text())["scripts"]


def links():
    spec = importlib.util.spec_from_file_location("verify", ROOT / "scripts/verify.py")
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    return verify.chain(scripts(), verify.excluded())


def own_scripts(link):
    return re.findall(r"(?:apps/mobile/)?scripts/[\w./-]+\.(?:py|mjs|js)", scripts()[link])


def known(path):
    if path.startswith(NOTHING):
        return True
    if path.startswith((MOBILE, WEB, ADMIN, API, ENGINE, CONTRACTS, DOCS, BRAND, ".redocly.yaml")):
        return True
    # A script no `verify` link runs is still parsed by check:python.
    return path.startswith("scripts/")


def plan(changed):
    """The links to run, in `verify` order, or None for the whole chain."""
    if any(p.startswith(EVERYTHING) or not known(p) for p in changed):
        return None
    out = []
    for link in links():
        if link in RULES:
            triggers = RULES[link] + tuple(own_scripts(link))
            if not triggers or not any(p.startswith(triggers) for p in changed):
                continue
        if changed:
            out.append(link)
    return out


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def changed_files():
    base = git("merge-base", "origin/main", "HEAD").strip()
    names = git("diff", "--name-only", base).split("\n") + git("ls-files", "--others", "--exclude-standard").split("\n")
    return sorted({n for n in names if n})


# Tests that read source files from disk. Jest's import graph cannot find them.
def scanning_tests():
    tests = (ROOT / MOBILE / "lib/__tests__").glob("*.test.ts*")
    return sorted(str(t) for t in tests if re.search(r"readFileSync|readdirSync|globSync", t.read_text()))


def mentioning(changed, outside, tests):
    """Tests that name a changed file from outside their own tree.

    A JSON catalog, a design doc or a contract read by path is invisible to both
    Jest's import graph and Go's package graph.
    """
    names = {pathlib.PurePath(p).name for p in changed if not p.startswith(outside)}
    return [t for t in tests if names and any(n in t.read_text() for n in names)]


def run(cmd, cwd=ROOT, env=None):
    print(f"\n$ {' '.join(cmd) if len(cmd) < 12 else ' '.join(cmd[:11]) + ' …'}", flush=True)
    return subprocess.run(cmd, cwd=cwd, env=env).returncode == 0


def mobile_tests(changed, always=()):
    mine = [p for p in changed if p.startswith(MOBILE)]
    # Config changes move every test.
    if any(re.match(r"apps/mobile/(jest|babel|tsconfig|package\.json|app\.config|metro)", p) for p in mine):
        return run(["pnpm", "run", "test:mobile"])
    env = {**os.environ, "TZ": "America/Los_Angeles"}
    files = [str(ROOT / p) for p in mine if (ROOT / p).exists()]
    related = []
    if files:
        listed = subprocess.run(["npx", "jest", "--listTests", "--findRelatedTests", *files],
                                cwd=ROOT / MOBILE, env=env, capture_output=True, text=True)
        if listed.returncode != 0:
            print(listed.stderr)
            return False
        related = [l for l in listed.stdout.split("\n") if l.endswith((".ts", ".tsx"))]
    readers = mentioning(changed, MOBILE, (ROOT / MOBILE / "lib/__tests__").glob("*.test.ts*"))
    tests = sorted(set(related) | set(scanning_tests()) | {str(t) for t in readers} | set(always))
    print(f"mobile: {len(tests)} test files for {len(mine)} changed files")
    # On CI the worker count is jest.config.js's to choose (#409).
    workers = [] if os.environ.get("CI") else ["--maxWorkers=3"]
    return run(["npx", "jest", *workers, "--runTestsByPath", *tests], cwd=ROOT / MOBILE, env=env)


def affected_packages(changed):
    """The Go packages a change reaches, and how many there are in all."""
    mine = [p for p in changed if p.startswith(API)]
    listed = subprocess.run(
        ["go", "list", "-f", '{{.ImportPath}}|{{.Dir}}|{{join .Imports " "}} {{join .TestImports " "}} {{join .XTestImports " "}}', "./..."],
        cwd=ROOT / API, check=True, capture_output=True, text=True,
    ).stdout
    packages = [line.split("|") for line in listed.split("\n") if line]
    dirs = {pathlib.Path(d): name for name, d, _ in packages}
    hit = set()
    for p in mine:
        owner = next((dirs[d] for d in (ROOT / p).parents if d in dirs), None)
        if owner is None:  # go.mod, a migration, the Dockerfile
            hit = {name for name, _, _ in packages}
            break
        hit.add(owner)
    while True:
        more = {name for name, _, imports in packages if name not in hit and hit & set(imports.split())}
        if not more:
            break
        hit |= more
    for test in mentioning(changed, API, (ROOT / API).rglob("*_test.go")):
        if test.parent in dirs:
            hit.add(dirs[test.parent])
    return hit, len(packages)


def backend_tests(changed):
    hit, total = affected_packages(changed)
    if not hit:
        return True  # test:contract already ran what there is to run
    if not os.environ.get("TEST_DATABASE_URL"):
        print("NOTE: TEST_DATABASE_URL is unset, so Postgres tests will SKIP. CI runs the ones it selects.")
    print(f"backend: {len(hit)} of {total} packages")
    return run(["go", "test", "-p", "1", "-timeout", "3m", *sorted(hit)], cwd=ROOT / API)


def self_test():
    failures = []

    def expect(name, ok):
        if not ok:
            failures.append(name)

    expect("every rule names a gate verify runs", set(RULES) <= set(links()))
    unruled = [l for l in links() if l not in RULES]
    mobile = plan(["apps/mobile/app/recap.tsx"])
    expect("mobile change runs mobile tests", "test:mobile" in mobile and "typecheck:mobile" in mobile)
    expect("mobile change skips web and Go", not {"test:web", "test:engine", "vet:api"} & set(mobile))
    api = plan(["backend/internal/modules/recap/recap.go"])
    expect("backend change vets and contract-tests", {"vet:api", "test:contract"} <= set(api))
    expect("backend change skips web and engine", not {"test:web", "typecheck:mobile", "test:engine"} & set(api))
    docs = plan(["docs/decisions/entries/x.md"])
    expect("docs change runs only doc checks", [l for l in docs if l not in unruled] == ["check:doc-merge"])
    expect("a check's own script triggers it", "check:palette" in plan(["scripts/validate_palette.mjs"]))
    expect("lockfile runs everything", plan(["pnpm-lock.yaml"]) is None)
    expect("workflow runs everything", plan([".github/workflows/ci.yml"]) is None)
    expect("an unknown file runs everything", plan(["something-new.toml"]) is None)
    dropped = RULES.pop("check:palette")
    expect("a gate with no rule runs", "check:palette" in plan(["docs/x.md"]))
    RULES["check:palette"] = dropped
    expect("there are source-scanning tests", len(scanning_tests()) > 10)

    for name in failures:
        print(f"verify-affected self-test FAILED: {name}")
    if not failures:
        print("verify-affected self-test ok")
    return 1 if failures else 0


def main(argv):
    if "--self-test" in argv:
        return self_test()
    changed = changed_files()
    selected = plan(changed)
    print(f"{len(changed)} changed files")
    if selected is None:
        print("A change here can affect anything: running the full verify.")
        return 0 if "--dry-run" in argv or run(["pnpm", "-w", "run", "verify"]) else 1
    print(f"{len(selected)} of {len(links())} checks: {' '.join(selected) or '(none)'}")
    if "--dry-run" in argv:
        return 0
    failed = []
    for link in selected:
        if link == "test:mobile":
            ok = mobile_tests(changed)
        else:
            ok = run(["pnpm", "run", link])
        if ok and link == "test:contract":
            ok = backend_tests(changed)
        if not ok:
            failed.append(link)
            break
    print(f"\nFAILED: {failed[0]}" if failed else "\nAffected checks passed. CI adds the slim suite; nightly runs the rest.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
