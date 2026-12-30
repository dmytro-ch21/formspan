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
jest.mock('@/lib/profile', () => ({ getProfile: async () => ({ username: 'me_handle' }) }));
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
    useFocusEffect: (fn: () => void) => useEffect(fn, [fn]),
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
        { kind: 'heaviest_weight', value: 100, reps: 5, weight_kg: 100, achieved_on: '2026-03-01' },
      ],
    },
  ],
  badges: [{ kind: 'something_new', achieved_on: null }],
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
    expect(screen.getByText('Heaviest · 5 × 100kg · 1 Mar 2026')).toBeTruthy();
    expect(screen.getByText('Sam')).toBeTruthy();
    expect(screen.queryByText('Body weight')).toBeNull();
    // A shown list with nothing in it says so; a badge this build cannot name is skipped.
    expect(screen.getAllByText('Nothing yet.')).toHaveLength(2);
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
    mockApi.mockImplementation(async (method: string, _path: string, body?: string) => {
      return method === 'PUT' ? { ...JSON.parse(body!), confirmed: true } : settings(confirmed);
    });

  it('saves every switch as shown, and only then offers the preview', async () => {
    answer(false);
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-section-weight'));
    expect(screen.getByText('Friends see nothing here until you save.')).toBeTruthy();
    expect(screen.queryByTestId('profile-sharing-preview')).toBeNull();
    expect(screen.getByTestId('profile-section-weight').props.value).toBe(false);

    await act(async () =>
      fireEvent(screen.getByTestId('profile-section-records'), 'valueChange', false),
    );
    expect(mockApi.mock.calls.filter(([m]) => m === 'PUT')).toHaveLength(0);
    await act(async () => fireEvent.press(screen.getByTestId('profile-sharing-save')));
    expect(mockApi).toHaveBeenCalledWith(
      'PUT',
      '/profile/page-settings',
      '{"belt":true,"badges":true,"records":false,"training":true,"weight":false}',
    );
    expect(screen.queryByText('Friends see nothing here until you save.')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('profile-sharing-preview')));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/athlete/[username]',
      params: { username: 'me_handle' },
    });
  });

  it('says nothing changed when a save fails', async () => {
    mockApi.mockImplementation(async (method: string) => {
      if (method === 'PUT') throw new Error('offline');
      return settings(true);
    });
    await render(<ProfileSharingScreen />);
    await waitFor(() => screen.getByTestId('profile-sharing-save'));
    await act(async () => fireEvent.press(screen.getByTestId('profile-sharing-save')));
    expect(screen.getByText('Couldn’t save. What friends see has not changed.')).toBeTruthy();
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
