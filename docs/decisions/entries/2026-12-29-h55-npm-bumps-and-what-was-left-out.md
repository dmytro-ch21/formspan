## 2026-12-29 — H55 (#1295): the npm bumps, and the ones not taken

With the Go group (H55), the open dependabot PRs were worked through. This takes
#1270 (next 16.5.3, @clerk/nextjs 7.15.3, tailwindcss 4.3.5) and #1266
(@redocly/cli 2.99.0, eslint-config-next 16.5.3, @testing-library/dom and
react-native) in one change, because they share a lockfile and
eslint-config-next moves with next.

**Not taken, #1271 (mobile).** It was raised against Expo SDK 57. On SDK 58,
`expo install --check` reports the dependencies up to date, and most of the rest
of that PR (react-native 0.89.1, reanimated 4.9.0, worklets 0.15.0,
react-native-web 0.22.0, svg 15.16.2) is past what the SDK pins.
react-native-nitro-modules 0.37.2 is not SDK-pinned but is native code, and no
device build was made to check it. The ignore list gap that keeps raising this
is H57 (#1294).

**Not taken, #1009 (eslint 10).** Reproduced outside the repo with eslint
10.17.0 and eslint-plugin-react 7.37.5, its latest release:
`contextOrFilename.getFilename is not a function`. That plugin, and
eslint-plugin-import and -jsx-a11y, declare no eslint 10 peer, and both
eslint-config-next depends on all three (eslint-config-expo on the first two).
H56 (#1296) holds the choice of how to stop Dependabot raising it.

**sharp and source-map-js moved as well.** `check:new-advisories` failed on
sharp 0.35.6 and source-map-js 1.3.0, which next 16.5.3 and tailwind bring in.
Neither version is vulnerable: the script matches an advisory to any added
version of a package name, without reading the range. The vulnerable copies were
sharp 0.35.4 (the root pin) and source-map-js 1.2.1, both already on main. The
pin moves to 0.35.6, the version Next now uses, which is what the pin is for, and
the lockfile takes 1.3.0 throughout. The script's range blindness is not fixed
here.

**Next 16.5 broke one admin test, not the app.** `errorBoundary.test.tsx` calls
Next's internal error handlers: the HTML one gained a third argument, and the
render modules now need the `AsyncLocalStorage` Next's server runtime installs,
so the test imports `node-environment-baseline` first. Both handler tests still
fail when the API client stops stamping the digest.
