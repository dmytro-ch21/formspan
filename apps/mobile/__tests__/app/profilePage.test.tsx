import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import AthleteScreen from '../../app/athlete/[username]';
import ProfileSharingScreen from '../../app/profile/sharing';
import { ProfilePageNotice } from '../../components/profile/ProfilePageNotice';

const mockApi = jest.fn();
const mockPush = jest.fn();
const mockPrefs = new Map<string, string>();
const mockGetToken = async () => 't';
let mockUsername = 'sam';

jest.mock('@/lib/apiRequest', () => ({
  apiRequest: (_t: unknown, path: string, init?: { method?: string; body?: string }) =>
    mockApi(init?.method ?? 'GET', path, init?.body),
}));
const mockProfile = jest.fn(async () => ({ username: 'me_handle' }));
const mockRefocus = { current: 0 };
jest.mock('@/lib/profile', () => ({ getProfile: () => mockProfile() }));
jest.mock('@/lib/apiError', () => ({
  ApiError: class extends Error {},
  isNotFound: (e: { status?: number }) => e?.status === 404,
}));
jest.mock('@/lib/useAuthToken', () => ({ useAuthToken: () => mockGetToken }));
jest.mock('@/lib/useUnits', () => ({ useUnits: () => ({ units: 'metric', unitsReady: true }) }));
jest.mock('@/lib/prefs', () => ({
  PREF_PROFILE_NOTICE: 'profile_page_notice',
  readPref: async (u: string, k: string) => mockPrefs.get(`${u}/${k}`) ?? null,
  writePref: async (u: string, k: string, v: string) => void mockPrefs.set(`${u}/${k}`, v),
}));
jest.mock('@clerk/clerk-expo', () => ({ useAuth: () => ({ userId: 'me' }) }));
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    Stack: { Screen: () => null },
    useRouter: () => ({ push: mockPush }),
    useLocalSearchParams: () => ({ username: mockUsername }),
    // Bumping `mockRefocus` stands for the screen being focused again.
    useFocusEffect: (fn: () => void) => useEffect(fn, [fn, mockRefocus.current]),
  };
});

const settings = (confirmed: boolean) => ({
  belt: true,
  badges: true,
  records: true,
  training: true,
  weight: false,
  confirmed,
});

const friendPage = {
  username: 'sam',
  display_name: 'Sam',
  relation: 'friend',
  belt: { belt: 'blue', stripes: 2, degree: 0 },
  records: [
    {
      exercise_id: 'press',
      exercise_name: 'Bench Press',
      records: [
        {
          kind: 'heaviest_weight',
          value: 100,
          reps: 5,
          assisted_reps: 2,
          weight_kg: 100,
          achieved_on: '2026-03-01',
        },
      ],
    },
  ],
  badges: [
    { kind: 'something_new', basis: 'measured', achieved_on: null },
    { kind: 'first_podium', basis: 'reported', achieved_on: '2026-05-02' },
  ],
  training: [],
};

beforeEach(() => {
  mockApi.mockReset();
  mockPush.mockReset();
  mockPrefs.clear();
  mockUsername = 'sam';
});

describe('an athlete’s page', () => {
  it('shows the sections sent, and nothing for the ones that were not', async () => {
    mockApi.mockResolvedValue(friendPage);
    await render(<AthleteScreen />);
    await waitFor(() => screen.getByText('Bench Press'));
    expect(screen.getByText('Heaviest · 5 × 100kg (2 assisted) · 1 Mar 2026')).toBeTruthy();
    expect(screen.getByText('Sam')).toBeTruthy();
    expect(screen.queryByText('Body weight')).toBeNull();
    // A shown list with nothing in it says so; a badge this build cannot name is skipped.
    expect(screen.getAllByText('Nothing yet.')).toHaveLength(1);
    expect(screen.getByText('2 May 2026 · Self-reported')).toBeTruthy();
    expect(mockApi).toHaveBeenCalledWith('GET', '/users/sam/page', undefined);
  });

  it('offers a friend request to somebody who is not a friend', async () => {
    mockApi.mockImplementation(async (method: string) =>
      method === 'GET' ? { username: 'sam', display_name: null, relation: 'none' } : undefined,
    );
    await render(<AthleteScreen />);
    await waitFor(() => screen.getByTestId('athlete-add'));
    await act(async () => fireEvent.press(screen.getByTestId('athlete-add')));
    expect(mockApi).toHaveBeenCalledWith('POST', '/friends/requests', '{"username":"sam"}');
    expect(screen.getByText('Request sent.')).toBeTruthy();
  });

  it('never shows one athlete’s page under another’s name', async () => {
    mockApi.mockResolvedValueOnce(friendPage).mockReturnValue(new Promise(() => {}));
    const view = await render(<AthleteScreen />);
    await waitFor(() => screen.getByText('Bench Press'));
    mockUsername = 'alex';
    await view.rerender(<AthleteScreen />);
    expect(screen.queryByText('Bench Press')).toBeNull();
  });
});

describe('the switches', () => {
  const answer = (confirmed: boolean) =>
    mockApi.mockImplementation(async (method: string, _path: string, body?: string) =>
      method === 'PUT' ? { ...JSON.parse(body!), confirmed: true } : settings(confirmed),
    );
  const puts = () => mockApi.mock.calls.filter(([m]) => m === 'PUT');
  const press = async (id: string) => {
    await act(async () => fireEvent.press(screen.getByTestId(id)));
  };
  const on = (key: string) =>
    screen.getByTestId(`profile-section-${key}`).props.accessibilityState.checked;

  it('sends nothing before the first save, then saves each flip', async () => {
    answer(false);
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-weight'));
    expect(screen.getByText('Friends see nothing here until you save.')).toBeTruthy();
    expect(on('weight')).toBe(false);

    await press('profile-section-records');
    expect(puts()).toHaveLength(0);
    await press('profile-sharing-save');
    expect(mockApi).toHaveBeenCalledWith(
      'PUT',
      '/profile/page-settings',
      '{"belt":true,"badges":true,"records":false,"training":true,"weight":false}',
    );
    expect(screen.queryByTestId('profile-sharing-save')).toBeNull();

    await press('profile-section-training');
    expect(puts()).toHaveLength(2);
    expect(on('training')).toBe(false);
    await press('profile-sharing-preview');
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/athlete/[username]',
      params: { username: 'me_handle' },
    });
  });

  const failingSave = (after: () => Promise<object>) => {
    let saved = false;
    mockApi.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        saved = true;
        throw new Error('offline');
      }
      return saved ? after() : settings(true);
    });
  };

  it.each([
    ['the server did not take it', true],
    ['the server took it and the reply was lost', false],
  ])('shows what the server holds after a failed save when %s', async (_name, held) => {
    failingSave(async () => ({ ...settings(true), records: held }));
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    await press('profile-section-records');
    expect(on('records')).toBe(held);
    expect(screen.getByText(/what friends see now/)).toBeTruthy();
  });

  it('shows no switch state at all when it cannot be confirmed', async () => {
    failingSave(async () => {
      throw new Error('offline');
    });
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    await press('profile-section-records');
    expect(screen.queryByTestId('profile-section-records')).toBeNull();
    expect(screen.getByText(/friends may see either setting/)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('ignores a read that answers after a flip', async () => {
    let answerLate: (v: object) => void = () => {};
    let reads = 0;
    mockApi.mockImplementation(async (method: string, _path: string, body?: string) => {
      if (method === 'PUT') return { ...JSON.parse(body!), confirmed: true };
      return ++reads === 1 ? settings(true) : new Promise((r) => (answerLate = r));
    });
    const view = await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    mockRefocus.current++;
    await view.rerender(<ProfileSharingScreen />);
    await press('profile-section-records');
    await act(async () => answerLate(settings(true)));
    expect(on('records')).toBe(false);
  });

  it('ignores a read started during a save, however late it answers', async () => {
    let finishSave: () => void = () => {};
    let answerLate: (v: object) => void = () => {};
    let reads = 0;
    mockApi.mockImplementation((method: string, _path: string, body?: string) => {
      if (method === 'PUT') {
        return new Promise(
          (r) => (finishSave = () => r({ ...JSON.parse(body!), confirmed: true })),
        );
      }
      return ++reads === 1 ? Promise.resolve(settings(true)) : new Promise((r) => (answerLate = r));
    });
    const view = await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    await press('profile-section-records');
    mockRefocus.current++;
    await view.rerender(<ProfileSharingScreen />);
    await act(async () => finishSave());
    await act(async () => answerLate(settings(true)));
    expect(on('records')).toBe(false);
  });

  it('keeps unsaved choices when the screen is shown again', async () => {
    answer(false);
    const view = await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    await press('profile-section-records');
    mockRefocus.current++;
    await view.rerender(<ProfileSharingScreen />);
    await act(async () => {});
    expect(mockApi.mock.calls.filter(([m]) => m === 'GET')).toHaveLength(2);
    expect(on('records')).toBe(false);
  });

  it('works for an athlete who has no profile yet', async () => {
    mockProfile.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }));
    answer(false);
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-records'));
    expect(screen.getByText('Pick a username so friends can find you')).toBeTruthy();
  });
});

describe('the one-time notice', () => {
  it('shows until saved, and stays away once dismissed', async () => {
    mockApi.mockResolvedValue(settings(false));
    const view = await render(<ProfilePageNotice />);
    await waitFor(() => screen.getByTestId('profile-notice'));
    await act(async () => fireEvent.press(screen.getByTestId('profile-notice-dismiss')));
    expect(screen.queryByTestId('profile-notice')).toBeNull();
    await view.unmount();

    mockApi.mockClear();
    await render(<ProfilePageNotice />);
    await act(async () => {});
    expect(screen.queryByTestId('profile-notice')).toBeNull();
    expect(mockApi).not.toHaveBeenCalled();
  });

  it.each([
    ['the switches are saved', async () => settings(true)],
    ['there is no connection', async () => Promise.reject(new Error('offline'))],
  ])('says nothing when %s', async (_name, reply) => {
    mockApi.mockImplementation(reply);
    await render(<ProfilePageNotice />);
    await act(async () => {});
    expect(screen.queryByTestId('profile-notice')).toBeNull();
  });
});
