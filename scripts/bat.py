#!/usr/bin/env python3
"""BAT: the business acceptance tests CI runs on every pull request.

    python3 scripts/bat.py mobile      # these files, plus what the diff reaches
    python3 scripts/bat.py backend     # needs TEST_DATABASE_URL
    python3 scripts/bat.py engine      # engine tests, only if engine/ changed
    python3 scripts/bat.py --self-test

Real code against real SQLite on the phone and real Postgres on the server, no
screen driving. What is not here runs when the diff reaches it, and everything
runs nightly (.github/workflows/full-suite.yml). Add a test here when it guards
something an athlete would lose data, money or privacy over.

A test listed here that no longer exists fails `--self-test`, so the suite
cannot shrink without anyone noticing.
"""

import importlib.util
import os
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


selector = load("verify-affected")

# What each group protects, in the words of the athlete.
MOBILE = {
    "offline never signs you out": ["session", "authResume", "useAuthToken"],
    "a workout logged offline syncs once": ["sync", "sessionsPendingPartition", "blockedRows", "cacheRace", "schema"],
    "a finished session is right": ["sessionSummary", "sessionBodyweight", "startSession", "historyBackfill"],
    "food: add, scan, portions, sharing": ["foodLog", "barcodeApi", "foodQuantity", "shareAcceptAll", "shareInbox"],
    "heart rate from the watch": ["biometricSync", "healthkit", "healthkitSync"],
    "the year recap and navigation": ["recapStore", "recapStory", "routes", "tabBar"],
}
# Whole packages: sessions (with suggested reps), food, sharing, recap, sign-in,
# the API contract and the server's wiring.
BACKEND = [
    "./internal/modules/session", "./internal/modules/food", "./internal/modules/share",
    "./internal/modules/recap", "./internal/platform/auth", "./internal/contract", "./cmd/api",
]
# One athlete never reads another's data: every test named for it, in every package.
PRIVACY = (r"Other|Another|Stranger|Cross|Owner|Owned|Scoped|Unauthorized|Unauthenticated|RequiresAuth|"
           r"IDOR|Foreign|Leak|SomeoneElse|NotVisible")
# Fewer matches than this means privacy tests were renamed away.
MIN_PRIVACY = 100


def mobile_files():
    base = ROOT / "apps/mobile/lib/__tests__"
    out = []
    for names in MOBILE.values():
        for name in names:
            found = [p for p in (base / f"{name}.test.ts", base / f"{name}.test.tsx") if p.exists()]
            out.append(str(found[0] if found else base / f"{name}.test.ts"))
    return out


def privacy_count():
    pattern = re.compile(rf"^func Test\w*(?:{PRIVACY})\w*\(", re.M)
    return sum(len(pattern.findall(p.read_text())) for p in (ROOT / "backend").rglob("*_test.go"))


def changed():
    return selector.changed_files()


def mobile():
    diff = changed()
    # A dependency change moves every test.
    if any(p in ("pnpm-lock.yaml", "pnpm-workspace.yaml") for p in diff):
        return subprocess.call(["pnpm", "run", "test:mobile"], cwd=ROOT)
    return 0 if selector.mobile_tests(diff, always=mobile_files()) else 1


def backend():
    api = load("check-api-tests")
    api.fail_fast_if_no_database()
    diff = changed()
    module = "github.com/dmytro-ch21/vola/backend/"
    hit, total = selector.affected_packages(diff) if any(p.startswith("backend/") for p in diff) else (set(), None)
    whole = sorted({p.replace("./", module) for p in BACKEND} | hit)
    print(f"BAT: {len(whole)} packages in full ({len(hit)} reached by the diff)", flush=True)
    code = api.run_all(tuple(whole))
    if code:
        return code
    listed = subprocess.run(["go", "list", "./internal/...", "./cmd/..."], cwd=ROOT / "backend",
                            check=True, capture_output=True, text=True).stdout.split()
    rest = [p for p in listed if p not in whole]
    print(f"BAT: privacy tests in the other {len(rest)} packages", flush=True)
    return api.run_all(("-run", PRIVACY, *rest)) if rest else 0


def engine():
    if not any(p.startswith(("engine/", ".github/workflows/")) for p in changed()):
        print("engine: unchanged, tests skipped (they run nightly)")
        return 0
    return subprocess.call(["go", "test", "-timeout", "3m", "./..."], cwd=ROOT / "engine")


def self_test():
    failures = [f"listed test does not exist: {f}" for f in mobile_files() if not os.path.exists(f)]
    failures += [f"listed package does not exist: {p}" for p in BACKEND if not (ROOT / "backend" / p).is_dir()]
    count = privacy_count()
    if count < MIN_PRIVACY:
        failures.append(f"only {count} privacy tests match, expected at least {MIN_PRIVACY}")
    workflow = ROOT / ".github/workflows/ci.yml"
    for mode in ("mobile", "backend", "engine"):
        if f"scripts/bat.py {mode}" not in workflow.read_text():
            failures.append(f"ci.yml does not run `bat.py {mode}`")
    for line in failures:
        print(f"bat self-test FAILED: {line}")
    if not failures:
        print(f"bat self-test ok: {len(mobile_files())} mobile files, {len(BACKEND)} packages, {count} privacy tests")
    return 1 if failures else 0


if __name__ == "__main__":
    modes = {"mobile": mobile, "backend": backend, "engine": engine, "--self-test": self_test}
    if len(sys.argv) != 2 or sys.argv[1] not in modes:
        sys.exit(__doc__)
    sys.exit(modes[sys.argv[1]]())
