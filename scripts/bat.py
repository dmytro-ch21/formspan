#!/usr/bin/env python3
"""The tests a pull request runs: the hundred that matter most, and no others (H62).

    python3 scripts/bat.py mobile
    python3 scripts/bat.py backend     # needs TEST_DATABASE_URL
    python3 scripts/bat.py --self-test

They guard sign-in while offline, a workout logged offline reaching the server
once, history and volume, suggested reps, food and sharing, heart rate, one
athlete never reading another's data, and the API matching its contract.

Everything else — the rest of the phone and server tests, web, admin and engine
— runs nightly (.github/workflows/full-suite.yml). To add a test here, take one
out or stay under CAP.
"""

import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
CAP = 100
MODULE = "github.com/dmytro-ch21/vola/backend/internal/"

MOBILE = {
    'session': [
        'keeps serving a token that is expiring but still valid',
        'also survives Clerk throwing rather than returning null',
        'reports OfflineError when there is no usable token at all',
        'never claims the athlete is signed out',
        "refuses athlete A's cached token for athlete B",
        'uses a stored token without asking Clerk at all',
    ],
    'authResume': [
        'a momentary false right after resume is held, not confirmed, and clears if it self-corrects',
        'a false reading that outlasts the resume window IS confirmed — a genuine sign-out discovered on resume still redirects',
    ],
    'sync': [
        'coalesces a burst into the run in flight plus one',
        'reports offline only when the sync could not reach the server',
        'retries a transient failure',
        'does NOT retry a permanent rejection, which would grind forever',
    ],
    'blockedRows': [
        'records a permanent refusal against the row, with what the server said',
        'does NOT record a transient failure',
        'survives a relaunch — the message is on the row, not in memory',
        'keeps one athlete off another athlete repair list',
    ],
    'sessionsPendingPartition': [
        'pending + blocked equals every owed session — nothing counted twice or dropped',
        'never counts another athlete’s blocked rows',
    ],
    'workoutPush': [
        'creates it under the LOCAL id, then stops being owed',
        'does not create it a SECOND time when edited after its first push',
        'leaves the row dirty when an edit lands mid-push',
    ],
    'gripPush': [
        'carries the repair into the sets push that follows',
        'does not mark the row clean when an edit landed during a SUCCESSFUL push',
    ],
    'historyBackfill': [
        'pages through the server in bounded requests rather than one pull',
        'another user’s local rows do not disguise a fresh install as an established one',
    ],
    'foodBackfill': [
        'pulls the server window into the local store',
        'a window that fails stops the loop rather than silently skipping to the next one',
    ],
    'schema': [
        'a fresh install ends up at the current schema version',
        're-running migrate on the SAME database is idempotent',
        'upgrades a v7-shaped database by adding the ownership columns',
    ],
    'bjjPush': [
        'finishes the session BEFORE pushing the reflection',
    ],
    'tombstonePush': [
        'deletes on the server, then locally, for a synced session',
    ],
    'pullClobber': [
        "REFUSES the server's copy over an unsent edit",
    ],
    'sessionSummary': [
        'a lift reads duration, sets and tonnage',
        'a drop still adds its work to the tonnage',
        'a run reads distance and pace, never sets or tonnage',
    ],
    'foodLog': [
        'writes locally and owes a push, without touching the network',
        'reads back the day with no network at all',
        'a pushed, unedited entry is shareable',
    ],
    'barcodeApi': [
        'returns the food and its source on a hit',
        'rethrows an offline failure rather than calling it a miss',
    ],
    'foodQuantity': [
        'grams scale the macros, they do not round to whole servings',
        'a null serving_grams never produces NaN macros',
    ],
    'shareAcceptAll': [
        'is SEQUENTIAL: the second accept does not start until the first has landed',
        'keeps going past a failure, and reports the failure by id with its own message',
    ],
    'biometricSync': [
        'does nothing while the shared HealthKit toggle is off',
        'a session with real HR samples: uploads them, computes with hr_source window, and marks the ledger',
        'scopes the ledger per user',
    ],
    'healthkitSync': [
        'creates a session for a new workout, tagged with source and uuid',
        're-running import does not duplicate an already-imported run',
    ],
    'recapStore': [
        'keeps the recap for when there is no signal',
    ],
    'routes': [
        'never points at a route that does not exist',
    ],
}

BACKEND = {
    'modules/account': [
        'TestEveryPersonColumnIsErased',
        'TestEraseRemovesEverythingOfTheirsAndNothingElse',
    ],
    'modules/session': [
        'TestCreateAndGet_RecordsEveryMeasure',
        'TestSummarise_ExcludesWarmups',
        'TestCreate_RejectsAnotherUsersID',
        'TestOtherUsersSession_IsIndistinguishableFromMissing',
        'TestReplaceSets_AndFinish',
        'TestHistory_IsUserScopedAndComparesLikeForLike',
        'TestHistory_BucketsDaysInTheCallersTimezone',
        'TestRecords_DerivesBestsAndIgnoresWhatDoesNotCount',
        'TestGetDetail_NeverReadsAnotherAthletesCheckIns',
        'TestProgressV1_GoldenSquat_NeverInventsASetThatWasNeverPerformed',
        'TestProgressV2_GoldenSquat_NeverInventsASetThatWasNeverPerformed',
        'TestProgress_UnknownEffortNeverAddsLoad',
    ],
    'modules/feed': [
        'TestAFriendWhoNeverOptedInIsInvisible',
    ],
    'modules/workout': [
        'TestCreate_IsIdempotentForSameOwner',
        'TestWrites_AreOwnerOnly',
    ],
    'modules/nutrition': [
        'TestTheGuardsEachBlockOnTheirOwn',
        'TestSaveEntryIsAnUpsertOnTheClientID',
        'TestOneAthletesEvidenceIsNeverAnothers',
        'TestReorderingAnotherAthletesEntryIsNotFound',
        'TestProvenanceCannotNameAnotherAthletesFood',
        'TestListFoodsIsScopedAndSearchable',
    ],
    'modules/food': [
        'TestBarcodeCacheRoundTrips',
        'TestBarcodeFoodCannotClaimToBeOurContent',
    ],
    'modules/share': [
        'TestShareAcceptProducesAnIndependentCopy',
        'TestShareOnlyReachesFriends',
        'TestCannotShareWhatYouCannotSee',
        'TestOnlyTheRecipientAcceptsAndOnlyOnce',
        'TestInboxIsScopedAndTheHandleIsLive',
    ],
    'modules/biometric': [
        'TestListSamples_CrossUserIsolation',
        'TestComputeSessionMetrics_CannotBeComputedForAnotherUsersSession',
    ],
    'modules/running': [
        'TestGetDetailIsNotFoundForAnotherUser',
    ],
    'modules/bjj': [
        'TestGetPromotion_ScopedToTheOwner',
    ],
    'modules/body': [
        'TestListCheckins_IsScopedToTheCallerAndTheWindow',
    ],
    'modules/plan': [
        'TestGetUpdateDeleteCannotCrossUsers',
    ],
    'modules/recap': [
        'TestReleaseChoiceReachesTheAthlete',
        'TestGet',
        'TestGetNamesOnlyEarnedBadges',
    ],
    'platform/auth': [
        'TestRequireAdminRefusesASignedInAthlete',
        'TestRequireAuthRejectsDisallowedAzpWithoutLeakingTheAllowlist',
        'TestExhaustedBudgetRejectsBeforeTheHandler',
    ],
    'contract': [
        'TestProfileGet_MatchesSpec',
        'TestActivitiesList_MatchesSpec',
        'TestWorkoutGet_MatchesSpec',
        'TestSessionGet_MatchesSpec',
        'TestSessionGet_WithBodyweight_MatchesSpec',
        'TestTrackersList_MatchesSpec',
    ],
}

def total():
    return sum(map(len, MOBILE.values())) + sum(map(len, BACKEND.values()))


def pattern(titles):
    """A regex matching exactly these names at the end of a test's full name."""
    return "(" + "|".join(re.sub(r"([.*+?^${}()|\[\]\\])", r"\\\1", t) for t in titles) + ")$"


def mobile_missing(report):
    """The listed phone tests a Jest JSON report does not show as passed."""
    passed = {(pathlib.Path(suite["name"]).name, a["title"])
              for suite in report["testResults"] for a in suite["assertionResults"]
              if a["status"] == "passed"}
    return [f"{name}: {title}" for name, titles in MOBILE.items() for title in titles
            if (f"{name}.test.ts", title) not in passed]


def mobile():
    with tempfile.TemporaryDirectory() as tmp:
        out = pathlib.Path(tmp) / "jest.json"
        code = subprocess.call(
            ["npx", "jest", "--json", f"--outputFile={out}", "-t", pattern(sum(MOBILE.values(), [])),
             "--runTestsByPath", *[f"lib/__tests__/{name}.test.ts" for name in MOBILE]],
            cwd=ROOT / "apps/mobile", env={**os.environ, "TZ": "America/Los_Angeles"})
        if not out.exists():
            print("bat: jest wrote no report")
            return code or 1
        report = json.loads(out.read_text())
    ran, listed = report["numPassedTests"], sum(map(len, MOBILE.values()))
    # `-t` matches the end of a name, so another test can match a listed one.
    if ran > listed:
        print(f"bat: {ran} tests ran for {listed} listed; a new test's name ends like a listed one")
        code = code or 1
    return verdict("phone", code, mobile_missing(report), ran)


def backend_results(lines):
    """(passed top-level tests, output of the failed ones) from `go test -json`."""
    passed, failed, output = set(), set(), {}
    for line in lines:
        try:
            event = json.loads(line)
        except ValueError:
            print(line, end="")  # a build error, which is not JSON
            continue
        test = event.get("Test", "")
        key = (event.get("Package", "").removeprefix(MODULE), test.split("/")[0])
        if event.get("Action") == "output":
            output.setdefault(key, []).append(event.get("Output", ""))
        elif event.get("Action") == "fail":
            failed.add(key)
        elif event.get("Action") == "pass" and test and "/" not in test:
            passed.add(key)
    return passed, "".join("".join(output.get(key, [])[-40:]) for key in sorted(failed))


def backend():
    if not os.environ.get("TEST_DATABASE_URL"):
        print("bat: TEST_DATABASE_URL is not set; these tests would skip and read as green")
        return 1
    lines, code, errors = [], 0, ""
    # One run per package, each with only its own names: the same name in two
    # packages would otherwise run twice and count past the cap.
    for pkg, tests in BACKEND.items():
        run = subprocess.run(
            # -count=1: a cached result ignores the database and the API spec.
            ["go", "test", "-count=1", "-p", "1", "-timeout", "3m", "-json", "-run", f"^({'|'.join(tests)})$", f"./internal/{pkg}"],
            cwd=ROOT / "backend", capture_output=True, text=True,
            env={**os.environ, "REQUIRE_TEST_DATABASE": "1"})
        lines += run.stdout.splitlines(keepends=True)
        code, errors = code or run.returncode, errors + run.stderr
    passed, failures = backend_results(lines)
    print(failures + errors, end="")
    missing = [f"{pkg}: {n}" for pkg, tests in BACKEND.items() for n in tests if (pkg, n) not in passed]
    return verdict("server", code, missing, len(passed))


def verdict(side, code, missing, ran):
    # A renamed, deleted or skipped test is not a failing one to the runner that
    # ran it, so the list is checked against what passed.
    for line in missing:
        print(f"bat: listed test did not pass: {line}")
    print(f"BAT {side}: {ran} passed, {len(missing)} of the listed ones did not")
    return 1 if code or missing else 0


def list_problems():
    problems = []
    if total() > CAP:
        problems.append(f"{total()} tests are listed; the cap is {CAP}")
    title = re.compile(r"""^\s*(?:it|test)\(\s*(['"`])((?:\\.|(?!\1).)*)\1""", re.M)
    for name, listed in MOBILE.items():
        path = ROOT / f"apps/mobile/lib/__tests__/{name}.test.ts"
        found = [t.replace("\\'", "'").replace('\\"', '"') for _, t in title.findall(path.read_text())] if path.exists() else []
        problems += [f"{name}: `{t}` is in the file {found.count(t)} times, not once"
                     for t in listed if found.count(t) != 1]
    for pkg, listed in BACKEND.items():
        source = "".join(f.read_text() for f in (ROOT / "backend/internal" / pkg).glob("*_test.go"))
        problems += [f"{pkg}: no test `{n}`" for n in listed
                     if not re.search(rf"^func {n}\(t \*testing\.T\)", source, re.M)]
    return problems


def uncommented(text):
    return "\n".join(line for line in text.split("\n") if not line.lstrip().startswith("#"))


# The server image checks: nightly, and on pull requests that change the image.
IMAGE_RUNS = ("docker build -f Dockerfile -t vola-api:ci .",
              "python3 scripts/check-base-image-eol.py --from-scan trivy-image.json")
# What the nightly run has to run, since pull requests no longer do.
NIGHTLY_RUNS = ("pnpm run test:mobile", "pnpm run test:web", "pnpm run test:admin",
                "pnpm run check:test-clock", "python3 scripts/check-api-tests.py --mode all",
                "go test -count=1 -timeout 3m ./...", *IMAGE_RUNS)
OTHER_SUITES = (r"go test|test:(?:web|admin|mobile|engine|contract|api[\w:]*)|check-api-tests\.py --mode \w+"
                r"|(?:npx|exec) (?:jest|vitest)|pnpm (?:--filter \S+|--dir \S+) test|pnpm(?: run)? verify(?![\w:])")


def missing_runs(code, commands, where):
    return [f"{where} no longer runs `{cmd}`" for cmd in commands
            if not re.search(rf"^\s*(?:- )?run:\s*{re.escape(cmd)}\s*$", code, re.M)]


def nightly_problems(text):
    code = uncommented(text)
    problems = missing_runs(code, NIGHTLY_RUNS, "the nightly run")
    if 'exit-code: "1"' not in code:
        problems.append("the nightly image scan no longer fails on a vulnerability")
    return problems


# What makes the pull-request image checks run at all. Present but switched off
# looks exactly like present, so these are asserted line by line.
IMAGE_GATE = {
    "id: image": 1,
    "git diff --no-renames --name-only HEAD^1 HEAD": 1,
    'echo "changed=true" >> "$GITHUB_OUTPUT"': 1,
    'echo "changed=false" >> "$GITHUB_OUTPUT"': 1,
    "if: steps.image.outputs.changed == 'true'": 3,
    "if: ${{ !cancelled() && steps.docker_build.outcome == 'success' }}": 1,
    "severity: CRITICAL,HIGH": 1,
    "uses: aquasecurity/trivy-action@": 2,
}
IMAGE_INPUTS = ("backend/Dockerfile", "backend/.dockerignore", "backend/go.mod", "backend/go.sum",
                "scripts/check-base-image-eol.py", "scripts/alpine-eol.json", ".github/workflows/ci.yml")


def image_gate_problems(text):
    code = uncommented(text)
    problems = [f"ci.yml's image checks need `{line}` {n} time(s)"
                for line, n in IMAGE_GATE.items() if code.count(line) != n]
    inputs = re.search(r"inputs='([^']+)'", code)
    missed = [path for path in IMAGE_INPUTS if not (inputs and re.search(inputs[1], path))]
    if missed or (inputs and re.search(inputs[1], "backend/internal/a.go")):
        problems.append(f"ci.yml's image input list is wrong: {missed or 'matches any source file'}")
    return problems


def workflow_problems(text):
    """ci.yml must run both halves and the image checks, and no other test suite."""
    code = uncommented(text)
    problems = [f"ci.yml does not run `bat.py {mode}`" for mode in ("mobile", "backend")
                if not re.search(rf"^\s*(?:- )?run:\s*python3 scripts/bat\.py {mode}\s*$", code, re.M)]
    problems += missing_runs(code, IMAGE_RUNS, "ci.yml")
    if 'exit-code: "1"' not in code:
        problems.append("ci.yml's image scan no longer fails on a vulnerability")
    problems += [f"ci.yml runs another test suite on pull requests: `{m}`"
                 for m in re.findall(rf"(?<![\w-])(?:{OTHER_SUITES})", code)]
    return problems


def self_test():
    workflows = ROOT / ".github/workflows"
    ci = (workflows / "ci.yml").read_text()
    failures = (list_problems() + workflow_problems(ci) + image_gate_problems(ci)
                + nightly_problems((workflows / "full-suite.yml").read_text()))
    good = "".join(f"run: {cmd}\n" for cmd in (
        "python3 scripts/bat.py mobile", "python3 scripts/bat.py backend", *IMAGE_RUNS)) + 'exit-code: "1"\n'
    for label, ok in (
        ("a complete workflow passes", not workflow_problems(good)),
        ("an echoed mention is not a run", workflow_problems(good.replace("run: python3", "run: echo # python3", 1))),
        ("an extra suite is noticed", all(workflow_problems(good + f"run: {cmd}\n") for cmd in (
            "pnpm run test:web", "pnpm run test:engine", "npx jest", "pnpm --filter web test", "pnpm run verify"))),
        ("a dropped image check is noticed", len(workflow_problems(good.replace(IMAGE_RUNS[0], "true"))) == 1
         and len(workflow_problems(good.replace('exit-code: "1"', 'exit-code: "0"'))) == 1),
        ("switched-off image checks are noticed", all(image_gate_problems(ci.replace(old, new, 1)) for old, new in (
            ("id: image", "id: other"), ("outputs.changed == 'true'", "outputs.changed == 'no'"),
            ('echo "changed=true"', 'echo "changed=false"'), ("go\\.(mod|sum|work)", "go\\.(sum|work)"),
            ("--no-renames ", ""), ("severity: CRITICAL,HIGH", "severity: LOW"),
            ("steps.docker_build.outcome == 'success'", "failure()")))),
        ("an emptied nightly is noticed", len(nightly_problems("run: true\n")) == len(NIGHTLY_RUNS) + 1),
        ("a test that did not run is missing", len(mobile_missing({"testResults": []})) == sum(map(len, MOBILE.values()))),
        ("a skipped Go test is not a pass", not backend_results(
            ['{"Action":"skip","Package":"' + MODULE + 'contract","Test":"TestX"}\n'])[0]),
        ("parentheses are matched literally", re.search(pattern(["a (b)"]), "x a (b)")),
    ):
        if not ok:
            failures.append(label)
    for line in failures:
        print(f"bat self-test FAILED: {line}")
    if not failures:
        print(f"bat self-test ok: {total()} tests, cap {CAP}")
    return 1 if failures else 0


if __name__ == "__main__":
    modes = {"mobile": mobile, "backend": backend, "--self-test": self_test}
    if len(sys.argv) != 2 or sys.argv[1] not in modes:
        sys.exit(__doc__)
    sys.exit(modes[sys.argv[1]]())
