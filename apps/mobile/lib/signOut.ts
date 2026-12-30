import { clearSessionToken } from './session';

/**
 * Sign out of this phone.
 *
 * The brokered token is cleared on BOTH sides, deliberately. Before, so no
 * request slips through with the old token while the session tears down. After,
 * because until `signOut()` actually completes Clerk will still happily mint a
 * fresh token — so an outbox drain running concurrently could re-populate the
 * cache and the keychain in the gap. The epoch counter in session.ts closes the
 * in-flight variant of it.
 *
 * `signOut()` is awaited, and its failure swallowed: it can fail offline, and
 * the local credential is already gone, which is the part that matters.
 */
export async function signOutHere(signOut: () => Promise<unknown>): Promise<void> {
  await clearSessionToken();
  try {
    await signOut();
  } catch {
    // See above.
  }
  await clearSessionToken();
}
