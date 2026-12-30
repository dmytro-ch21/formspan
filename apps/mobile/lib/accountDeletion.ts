/**
 * "Delete my account" (N600).
 *
 * The server holds the request; this keeps the last answer on the phone, so an
 * account waiting to be deleted stays locked with no signal. A status that
 * cannot be fetched never locks anybody out: only a stored "pending" does.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { apiRequest } from './apiRequest';
import { PREF_ACCOUNT_DELETION, readPref, writePref } from './prefs';
import type { TokenGetter } from './useAuthToken';

export type Deletion = {
  pending: boolean;
  requested_at?: string;
  due_at?: string;
  /** The data is gone and only the sign-in is left to remove. */
  erased: boolean;
};

export const GRACE_DAYS = 30;

type Listener = (userID: string, deletion: Deletion) => void;
const listeners = new Set<Listener>();

function parse(value: string | null): Deletion | null {
  if (!value) return null;
  try {
    const d = JSON.parse(value) as Deletion;
    return typeof d?.pending === 'boolean' ? d : null;
  } catch {
    return null;
  }
}

export async function readDeletion(userID: string): Promise<Deletion | null> {
  return parse(await readPref(userID, PREF_ACCOUNT_DELETION));
}

async function send(userID: string, getToken: TokenGetter, method: string): Promise<Deletion> {
  const d = await apiRequest<Deletion>(getToken, '/account/deletion', { method });
  if (typeof d?.pending !== 'boolean') throw new Error('Unexpected reply.');
  // The server has answered: show it even if it cannot be kept.
  await writePref(userID, PREF_ACCOUNT_DELETION, JSON.stringify(d)).catch(() => {});
  listeners.forEach((l) => l(userID, d));
  return d;
}

export const refreshDeletion = (userID: string, getToken: TokenGetter) =>
  send(userID, getToken, 'GET');
export const requestDeletion = (userID: string, getToken: TokenGetter) =>
  send(userID, getToken, 'POST');
export const cancelDeletion = (userID: string, getToken: TokenGetter) =>
  send(userID, getToken, 'DELETE');

/** Whether the athlete can still change their mind. */
export function canRestore(d: Deletion, now: number = Date.now()): boolean {
  return !d.erased && !!d.due_at && Date.parse(d.due_at) > now;
}

export function deletionDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/**
 * This athlete's deletion status: what was stored, then what the server says,
 * asked again each time the app comes back to the front.
 */
export function useAccountDeletion(userID: string, getToken: TokenGetter): Deletion | null {
  const [state, setState] = useState<{ userID: string; deletion: Deletion } | null>(null);

  useEffect(() => {
    let answered = false;
    let live = true;
    const show: Listener = (id, deletion) => {
      if (!live || id !== userID) return;
      answered = true;
      setState({ userID, deletion });
    };
    listeners.add(show);
    // A slow read of the stored copy must not overwrite a newer answer.
    readDeletion(userID)
      .then((d) => {
        if (d && live && !answered) setState({ userID, deletion: d });
      })
      .catch(() => {});
    const ask = () => {
      refreshDeletion(userID, getToken).catch(() => {});
    };
    ask();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') ask();
    });
    return () => {
      live = false;
      listeners.delete(show);
      sub.remove();
    };
  }, [userID, getToken]);

  // Never the previous athlete's, for the frame before the effect runs.
  return state?.userID === userID ? state.deletion : null;
}
