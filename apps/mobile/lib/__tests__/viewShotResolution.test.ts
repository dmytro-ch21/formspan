import * as viewShot from 'react-native-view-shot';

/**
 * `react-native-view-shot` still resolves to REAL CODE under jest.
 *
 * **This test exists because a green suite once proved nothing here (N585,
 * Expo SDK 58).** SDK 58 pins `react-native-view-shot@6.1.1`, whose own
 * `src/index.tsx` does not type-check under React Native 0.88, so
 * `apps/mobile/tsconfig.json` redirects the package with a `paths` entry. The
 * obvious target for that entry is the package's `lib/index.d.ts` — and it is
 * wrong, invisibly:
 *
 * `jest-expo` converts `compilerOptions.paths` into jest `moduleNameMapper`
 * (`jest-expo/src/preset/withTypescriptMapping.js`), so whatever that entry
 * names is what THE TEST SUITE LOADS. Pointed at a declaration file, jest
 * transformed it into an EMPTY module and `captureRef` became `undefined`.
 *
 * The full suite stayed green at 394/394 through all of that, because every
 * test that touches this module mocks it — so nothing exercised the real
 * resolution, and nothing could have noticed. Measured directly: with that
 * target, the two assertions below returned `undefined`.
 *
 * So the `paths` target is `lib/index.js`, the package's compiled entry, which
 * is real working code; the TYPES come from the ambient declaration in
 * `types/react-native-view-shot.d.ts` instead. This test is the half of that
 * arrangement a reader cannot see from either file: it fails the moment the
 * redirect starts handing jest something that is not a module.
 *
 * Deliberately UNMOCKED, and deliberately asserting `typeof`, not behaviour —
 * the question is whether the module resolved, not what it does. The native
 * side is absent under jest, so calling either function is not the test.
 */
describe('react-native-view-shot resolution', () => {
  it('exposes the real captureRef, not an empty module', () => {
    expect(typeof (viewShot as { captureRef?: unknown }).captureRef).toBe('function');
  });

  it('exposes the real releaseCapture, not an empty module', () => {
    expect(typeof (viewShot as { releaseCapture?: unknown }).releaseCapture).toBe('function');
  });
});
