import { apiRequest } from './apiRequest';
import type { RecordKind } from './records';
import type { TokenGetter } from './useAuthToken';

/** Another athlete's page (N604/N605). Online only: it is their data, not ours. */
export type PageRecord = {
  kind: RecordKind;
  value: number;
  reps: number | null;
  weight_kg: number | null;
  assisted_reps: number | null;
  achieved_on: string;
};

export type ProfilePage = {
  username: string;
  display_name: string | null;
  avatar_url?: string;
  relation: 'self' | 'friend' | 'none';
  belt?: { belt: string; stripes: number; degree: number };
  badges?: { kind: string; basis: 'measured' | 'reported'; achieved_on: string | null }[];
  records?: {
    exercise_id: string;
    exercise_name: string;
    records: PageRecord[];
  }[];
  training?: {
    sport: string;
    name: string;
    started_at: string;
    ended_at: string;
    working_sets: number;
    tonnage_kg: number;
  }[];
  weight?: { weight_kg: number; measured_on: string };
};

export const SECTION_KEYS = ['belt', 'badges', 'records', 'training', 'weight'] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export type PageSettings = Record<SectionKey, boolean> & {
  /** False until this athlete has saved: friends see nothing until then. */
  confirmed: boolean;
};

export function fetchProfilePage(
  getToken: TokenGetter,
  username: string,
  signal?: AbortSignal,
): Promise<ProfilePage> {
  return apiRequest<ProfilePage>(getToken, `/users/${encodeURIComponent(username)}/page`, {
    signal,
  });
}

export function fetchPageSettings(getToken: TokenGetter): Promise<PageSettings> {
  return apiRequest<PageSettings>(getToken, '/profile/page-settings');
}

export function savePageSettings(getToken: TokenGetter, s: PageSettings): Promise<PageSettings> {
  const body = Object.fromEntries(SECTION_KEYS.map((k) => [k, s[k]]));
  return apiRequest<PageSettings>(getToken, '/profile/page-settings', {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

/** "2026-03-01" as "1 Mar 2026", read as a calendar day rather than an instant. */
export function pageDate(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
