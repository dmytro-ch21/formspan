## 2026-12-30 — H63: scan the server image on pull requests that change it (#1354)

H62 moved the image build and its Trivy and base-image end-of-life scans to the
nightly run, so a fixable flaw could merge and deploy to staging before the next
night. They are back in the Backend job, run when `Dockerfile`, `.dockerignore`,
`go.mod`, `go.sum`, the end-of-life check or `ci.yml` changes, and when the diff
cannot be read. The nightly run is unchanged and still catches a flaw published
after a merge. `bat.py --self-test` fails if either workflow drops them.

Gap: a change to server source or migrations alone does not build the image; a
broken `COPY` of a new directory would be found at deploy or the next night.
