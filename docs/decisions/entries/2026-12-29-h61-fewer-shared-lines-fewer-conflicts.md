## 2026-12-29 — H61: two shared files stop causing conflicts (#1345)

The user: *"also see why we have conflicts and lets make an improvment to avoid
them"*. Of the last 60 commits on `main`, 40 touched `history.md` (already
frozen by H58), 30 `functional-scenarios.md`, and 7 each `package.json` (its
one-line `verify`) and `ci.yml`. GitHub cannot run the local merge driver, so
two appends conflict and the second pull request gets no CI.

- **Scenarios** are one file each under `docs/testing/scenarios/`. The old file
  takes no new sections but is still corrected in place.
- **`verify`** is `scripts/verify.py`: every gate-named script in
  `package.json`, cheap first. `scripts` is kept in alphabetical order, so two
  new checks land in different places.
- **CI's Scripts job** is one step, `verify.py --python`. A new Python check no
  longer needs a line in `ci.yml`. Its per-check explanations left the workflow
  with the steps; each script's docstring has them.
- **`verify:affected`** runs a check with no rule on every change, instead of
  failing until somebody adds one to its shared table.

**Dropping a gate.** A list could lose a link; a derived chain loses a gate when
its script is deleted or renamed, or the runner skips it. `check:verify-chain`
compares the gates with the merge base and with what the runner runs, and its
`--self-test` breaks each. **It is vacuous on a push to `main`**, where the merge
base is `HEAD`, like the migration and task-list checks.

**What still conflicts:** two new checks whose names are neighbours in the sort,
the same script or workflow edited twice, `contracts/public.openapi.yaml` and
`pnpm-lock.yaml`. Those last two were not touched.

**A branch open across this** that added scenarios or a `verify` link conflicts
one last time.
