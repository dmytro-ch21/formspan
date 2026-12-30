#!/usr/bin/env python3
"""`pnpm run verify`: every gate in package.json, stopping at the first failure.

    pnpm run verify                      # the whole chain
    python3 scripts/verify.py --list     # what it would run, in order
    python3 scripts/verify.py --python   # the Python checks, for CI's Scripts job
    python3 scripts/verify.py --self-test

**Adding a check is adding one `package.json` script**, named with one of the
prefixes in ORDER, in its alphabetical place. Nothing else has to list it: not
`verify`, not `verify-affected.py`, and not `ci.yml` if the script is plain
Python. The chain used to be one hand-edited line, so any two branches adding a
check conflicted on it (H61, #1345).

`check-verify-chain.py` is what notices a gate that stopped running.
"""

import contextlib
import importlib.util
import io
import json
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent

# The order the prefixes run in: cheap and static first, test suites last.
ORDER = ("check:", "fmt:", "vet:", "build:", "lint:", "typecheck:", "test:")
# Minutes rather than seconds, so they go after everything else.
SLOW = ("check:govulncheck-api", "check:govulncheck-engine", "check:test-clock")

# `--python` leaves these out: CI's Scripts job has no node_modules, so they run
# (or are replaced by something that does) elsewhere.
NOT_IN_SCRIPTS_JOB = {
    "check:expo-compat": "the Mobile job runs it",
    "check:expo-config": "the Mobile job runs it",
    "check:expo-native-config": "the Mobile job runs it",
    "check:new-advisories": "needs `pnpm audit`; CI has Dependency review and runs its self-test",
    "check:test-clock": "runs the whole mobile suite; the nightly workflow runs it",
}
PYTHON_ONLY = re.compile(r"python3 scripts/[\w.-]+\.py( [\w-]+)*")
# Fewer than this means the selection is broken, not that checks were retired.
MIN_PYTHON = 20


def scripts():
    return json.loads((ROOT / "package.json").read_text())["scripts"]


def excluded():
    """The gates kept out of `verify`, each with its reason, in the checker."""
    spec = importlib.util.spec_from_file_location("verify_chain", ROOT / "scripts/check-verify-chain.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.ALLOWED_OUTSIDE


def chain(all_scripts, outside):
    """Every gate `verify` runs, in order. `routes:` is not listed: it runs
    inside `typecheck:mobile`."""
    names = [n for n in all_scripts if n.startswith(ORDER) and n not in outside]
    rank = {prefix: i for i, prefix in enumerate(ORDER)}
    return sorted(names, key=lambda n: (n in SLOW, rank[n.split(":")[0] + ":"], n))


def python_gates(all_scripts, names):
    return [
        n for n in names
        if n not in NOT_IN_SCRIPTS_JOB
        and all(PYTHON_ONLY.fullmatch(part.strip()) for part in all_scripts[n].split("&&"))
    ]


def run_gates(names, command, call=subprocess.call):
    if not names:
        print("verify: no gates to run, which is never right", file=sys.stderr)
        return 1
    for i, name in enumerate(names, 1):
        print(f"\n[{i}/{len(names)}] {name}", flush=True)
        code = call(command(name), cwd=ROOT)
        if code:
            print(f"\nverify FAILED at {name} (exit {code}); {len(names) - i} gates not run", file=sys.stderr)
            return 1
    print(f"\nverify ok: {len(names)} gates passed")
    return 0


def merged_cleanly(base, first, second):
    """Whether git merges two edits of `base` with no conflict and no driver."""
    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for name, text in (("ours", first), ("base", base), ("theirs", second)):
            paths.append(pathlib.Path(tmp) / name)
            paths[-1].write_text(text)
        return subprocess.run(["git", "merge-file", "-p", *map(str, paths)], capture_output=True).returncode == 0


def with_script(text, name):
    """package.json `text` with one script added in its alphabetical place."""
    lines = text.split("\n")
    start = lines.index('  "scripts": {') + 1
    end = lines.index("  },", start)
    at = next((i for i in range(start, end) if json.loads("{" + lines[i].rstrip(",") + "}").popitem()[0] > name), end - 1)
    lines.insert(at, f'    "{name}": "python3 scripts/x.py",')
    return "\n".join(lines)


def self_test():
    failures = []

    def expect(name, ok):
        if not ok:
            failures.append(name)

    fake = {"test:a": "t", "check:z": "c", "check:a": "c", "check:test-clock": "c",
            "build:web": "b", "routes:mobile": "r", "dev:web": "d", "verify": "v"}
    order = chain(fake, {"build:web": "slow"})
    expect("chain is every gate, in order", order == ["check:a", "check:z", "test:a", "check:test-clock"])

    def quietly(names, call):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return run_gates(names, str, call)

    def stub(failing):
        ran = []

        def call(cmd, cwd):
            ran.append(cmd)
            return 1 if cmd == failing else 0

        return ran, call

    ran, call = stub(None)
    expect("all green exits 0", quietly(order, call) == 0)
    expect("all green runs every gate", ran == order)
    ran, call = stub("check:z")
    expect("a failing gate fails verify", quietly(order, call) == 1)
    expect("and stops there", ran == ["check:a", "check:z"])
    expect("an empty chain is a failure", quietly([], stub(None)[1]) == 1)
    expect("a signal is a failure", quietly(["x"], lambda cmd, cwd: -9) == 1)

    real = scripts()
    mine = python_gates(real, chain(real, excluded()))
    expect(f"at least {MIN_PYTHON} Python gates, got {len(mine)}", len(mine) >= MIN_PYTHON)
    expect("node gates stay out of the Python job", "check:palette" not in mine and "check:expo-config" not in mine)
    expect("a new Python check joins the Scripts job",
           python_gates({"check:n": "python3 scripts/n.py --self-test && python3 scripts/n.py"}, ["check:n"]) == ["check:n"])
    expect("every left-out name is still a script", set(NOT_IN_SCRIPTS_JOB) <= set(real))

    # H61's claim, through real git: two branches each adding a check.
    text = (ROOT / "package.json").read_text()
    one, two = with_script(text, "check:agent-zzz"), with_script(text, "check:units-zzz")
    expect("two new checks merge without conflict", merged_cleanly(text, one, two))
    # The control. Without it "merges cleanly" could be a merge that cannot fail.
    expect("two checks in the same gap still conflict",
           not merged_cleanly(text, one, with_script(text, "check:agent-zzy")))

    for name in failures:
        print(f"verify self-test FAILED: {name}")
    if not failures:
        print(f"verify self-test ok: {len(mine)} Python gates")
    return 1 if failures else 0


def main(argv):
    if argv == ["--self-test"]:
        return self_test()
    all_scripts = scripts()
    names = chain(all_scripts, excluded())
    if argv == ["--list"]:
        print("\n".join(names))
        return 0
    if argv == ["--python"]:
        # The script bodies directly: the job that runs this has no pnpm.
        return run_gates(python_gates(all_scripts, names), lambda n: ["sh", "-c", all_scripts[n]])
    if argv:
        sys.exit(__doc__)
    return run_gates(names, lambda n: ["pnpm", "run", n])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
