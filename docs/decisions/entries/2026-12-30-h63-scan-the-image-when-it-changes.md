## 2026-12-30 — H63: scan the server image on pull requests that change it (#1354)

H62 moved the image build and its Trivy and base-image end-of-life scans to the
nightly run, so a fixable flaw could merge and deploy to staging before the next
night. They are back in the Backend job, run when `Dockerfile`, `.dockerignore`,
`go.mod`, `go.sum`, the end-of-life check or `ci.yml` changes, and when the diff
cannot be read. The nightly run is unchanged and still catches a flaw published
after a merge. `bat.py --self-test` fails if either workflow drops them.

Review found that renaming one of those files away skipped the scans, because
the diff listed only the new path; it now uses `--no-renames`. The guard also
checks the conditions that switch the scans on, not only that they are written.

Gap: a change to server source or migrations alone does not build the image. A
new import from an already-required module can link new code into the binary;
govulncheck still runs on every pull request and the nightly scans the image.
