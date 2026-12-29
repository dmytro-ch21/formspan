/**
 * Types for `react-native-view-shot`, declared here rather than read from the
 * package — and only because the package's own source does not compile.
 *
 * **Half of a two-part mechanism.** `apps/mobile/tsconfig.json`'s `paths` entry
 * for this package is the other half, and its comment carries the full account:
 * SDK 58 pins `react-native-view-shot@6.1.1`, whose `src/index.tsx` fails under
 * React Native 0.88's generated types (`ViewShotRef` collapses to `never`), and
 * `skipLibCheck` cannot reach a `.tsx`. That entry redirects resolution to the
 * package's compiled `lib/index.js` so JEST still loads real code; because a
 * `paths` target names an exact file, tsc does no adjacent `.d.ts` lookup and
 * takes its types from HERE instead.
 *
 * Neither half works alone. An ambient declaration on its own is ignored — tsc
 * prefers a specifier that resolves to a typed file, which `src/index.tsx` is.
 * A `paths` entry on its own either keeps the broken source (if aimed at `src`)
 * or leaves the module untyped (`TS7016`, if aimed at `lib/index.js`).
 *
 * **These declarations are copied VERBATIM from the package's own
 * `lib/index.d.ts`** — its compiled output, which is correct; only `src` fails —
 * narrowed to the surface this app imports: `captureRef` and `releaseCapture`.
 * They are genuinely enforced, not a silent `any`: verified by passing
 * `format: 'NOT_A_FORMAT'` to `captureRef` and watching tsc reject it against
 * the union below. `pnpm run check:expo-compat` pins the version, so the real
 * signatures cannot change under this file without a version bump a human
 * reviews.
 *
 * **Delete this file, and that `paths` entry, when the SDK's pinned version
 * compiles again.** 6.2.0 onward exists; moving off the pin unilaterally would
 * redden `check:expo-compat`, which is the louder guard of the two.
 */
declare module 'react-native-view-shot' {
  import type { Component, RefObject } from 'react';

  export interface CaptureOptions {
    fileName?: string;
    width?: number;
    height?: number;
    format?: 'jpg' | 'png' | 'webp' | 'webm' | 'raw';
    quality?: number;
    result?: 'tmpfile' | 'base64' | 'data-uri' | 'zip-base64';
    snapshotContentContainer?: boolean;
    handleGLSurfaceViewOnAndroid?: boolean;
    useRenderInContext?: boolean;
  }

  interface HostElement {
    readonly nodeType: number;
  }

  export type CaptureTarget =
    | number
    | Component
    | HostElement
    | RefObject<Component | HostElement | null>
    | null;

  export function captureRef(view: CaptureTarget, optionsObject?: CaptureOptions): Promise<string>;
  export function releaseCapture(uri: string): void;
}
