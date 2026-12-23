import { AppState, type AppStateStatus } from 'react-native';

/**
 * `AppState.currentState`, narrowed to a value the orchestrators can compare.
 *
 * **Why this exists (N585, SDK 58 / React Native 0.88).** Six orchestrators
 * (`sync`, `authResume`, `biometricSync`, `healthConnectSync`, `healthkitSync`,
 * `shareInbox`) each opened with
 * `let previous: AppStateStatus = AppState.currentState;`. RN 0.88's generated
 * types type that field as `null | undefined | string` — wider than
 * `AppStateStatus`, and tsc rejects the assignment in all six.
 *
 * `lib/hrMonitor/orchestrator.ts` reads the same field and is deliberately NOT
 * routed through here: it compares it inline (`=== 'active'`) rather than
 * storing it, so the widened type never needed narrowing there and wrapping it
 * would add an indirection for no gain.
 *
 * The wider type is the HONEST one, and each of those call sites already said
 * so in a comment: `AppState.currentState` is documented as possibly null at
 * startup, and under jest it is not guaranteed to be a string at all. That is
 * why every one of them COMPARES the value (`previous === 'background'`)
 * instead of calling `.match` on it — a mistake that is Clerk's own sample code
 * for this pattern. The old `AppStateStatus` annotation was a claim the runtime
 * did not back; this function is the same safety those comments describe, done
 * once and checked rather than restated six times.
 *
 * Anything unrecognised — null, undefined, a non-string, or a status a future
 * RN adds — becomes `'unknown'`, which is a real `AppStateStatus` member and is
 * NOT one of the two "was away" states, so a startup read still reports "did
 * not just return from the background", exactly as a null did before.
 */
const APP_STATE_STATUSES = [
  'inactive',
  'background',
  'active',
  'extension',
  'unknown',
] as const satisfies readonly AppStateStatus[];

export function currentAppState(): AppStateStatus {
  const raw: unknown = AppState.currentState;
  return (APP_STATE_STATUSES as readonly string[]).includes(raw as string)
    ? (raw as AppStateStatus)
    : 'unknown';
}
