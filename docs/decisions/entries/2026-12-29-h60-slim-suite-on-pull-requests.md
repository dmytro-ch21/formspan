## 2026-12-29 — H60: pull requests run a slim suite, everything runs nightly (#1342)

The user: *"i dont want ci to run all tests i need a slim version suite"*.

- **On a pull request** CI runs `scripts/bat.py`: a fixed list of the tests that
  guard offline sign-in, offline logging, finished sessions, food and sharing,
  heart rate, the recap, the API contract and every "another athlete's data"
  test, plus whatever the diff reaches. Type checks, lint and builds are unchanged.
- **Nightly** `.github/workflows/full-suite.yml` runs everything, including the
  clock-shift audit, and opens an issue when it fails.
- Measured locally: 958 mobile tests in 8 s (of 6,616), the backend part 78 s.
- **The cost:** a break outside the list and outside what the diff reaches is
  found the next morning, after it merged.
- A listed test or package that no longer exists fails `bat.py --self-test`.
- Not yet seen: the nightly workflow runs only from `main`.
