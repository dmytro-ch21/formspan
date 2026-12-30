# `docs/testing/scenarios/` — functional test scenarios, from H61 onward

**One change, one file. Nothing here or in `../functional-scenarios.md` is
appended to**, so two pull requests adding scenarios never conflict.

    YYYY-MM-DD-<ticket-id>-<slug>.md      e.g. 2026-12-30-n600-recap-share.md

Open with a `## <feature>` heading naming the endpoint or screen, then the same
groups as before: **Happy path**, **Edge cases & errors**, **Auth & security**.

    ## Year recap badges (`GET /v1/recaps/{year}`, N596)

    **Happy path**
    - ...

A scenario that no longer matches the app is **corrected or deleted where it
is**, in this directory or in `../functional-scenarios.md`.

Search both:

    grep -rn 'PATTERN' docs/testing/functional-scenarios.md docs/testing/scenarios/

`pnpm run check:doc-merge` checks the file names and shape.
