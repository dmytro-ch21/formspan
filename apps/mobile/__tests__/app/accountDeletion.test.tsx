import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { Alert, AppState } from 'react-native';

import DeleteAccountScreen from '../../app/account/delete';
import { DeletionPendingScreen } from '../../components/account/DeletionPendingScreen';
import {
  canRestore,
  refreshDeletion,
  requestDeletion,
  useAccountDeletion,
  useDeletionAthlete,
} from '../../lib/accountDeletion';

/** N600: asking to delete an account, and what the app does while it waits. */

const mockPrefs = new Map<string, string>();
const mockApi = jest.fn();
const mockSignOut = jest.fn(async () => {});
let mockUserId = 'a';
const mockGetToken = async () => 'token';

jest.mock('@/lib/prefs', () => ({
  PREF_ACCOUNT_DELETION: 'account_deletion',
  readPref: async (user: string, key: string) => mockPrefs.get(`${user}/${key}`) ?? null,
  writePref: async (user: string, key: string, value: string) => {
    mockPrefs.set(`${user}/${key}`, value);
  },
}));
jest.mock('@/lib/apiRequest', () => ({
  apiRequest: (_t: unknown, path: string, init: RequestInit) => mockApi(init.method, path),
}));
jest.mock('@/lib/signOut', () => ({ signOutHere: (out: () => unknown) => out() }));
jest.mock('@/lib/useAuthToken', () => ({ useAuthToken: () => mockGetToken }));
jest.mock('@clerk/clerk-expo', () => ({
  useAuth: () => ({ userId: mockUserId, signOut: mockSignOut }),
}));
jest.mock('expo-router', () => ({ Stack: { Screen: () => null } }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

/** The hook and the screen, joined as the root layout joins them. */
function DeletionPendingGate({ userId }: { userId: string }) {
  const deletion = useAccountDeletion(userId, mockGetToken);
  return deletion?.pending ? <DeletionPendingScreen userId={userId} deletion={deletion} /> : null;
}

const day = 86_400_000;
const pending = (inDays: number, erased = false) => ({
  pending: true,
  due_at: new Date(Date.now() + inDays * day).toISOString(),
  erased,
});
const none = { pending: false, erased: false };
const store = (user: string, value: object) =>
  mockPrefs.set(`${user}/account_deletion`, JSON.stringify(value));
const offline = () => Promise.reject(new Error('offline'));

let foreground: ((s: string) => void)[] = [];
let alert: jest.SpyInstance;

beforeEach(() => {
  mockPrefs.clear();
  mockApi.mockReset().mockResolvedValue(none);
  mockSignOut.mockClear();
  mockUserId = 'a';
  foreground = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_e, fn) => {
    foreground.push(fn as (s: string) => void);
    return { remove: () => {} } as ReturnType<typeof AppState.addEventListener>;
  });
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const settle = () => act(async () => {});
const gate = () => screen.queryByTestId('deletion-pending');
/** Press a button of the last alert shown. */
const answer = (text: string) =>
  act(async () => {
    const buttons = alert.mock.calls.at(-1)?.[2] as { text: string; onPress?: () => void }[];
    buttons.find((b) => b.text === text)?.onPress?.();
  });

describe('the lock while deletion is pending', () => {
  it('draws nothing for an ordinary account, and nothing when it cannot ask', async () => {
    await render(<DeletionPendingGate userId="a" />);
    await settle();
    expect(mockApi).toHaveBeenCalledWith('GET', '/account/deletion');
    expect(gate()).toBeNull();
    mockPrefs.clear();
    mockApi.mockImplementation(offline);
    await render(<DeletionPendingGate userId="a" />);
    await settle();
    expect(gate()).toBeNull();
  });

  it('stays locked with no signal, from what the server last said', async () => {
    store('a', pending(20));
    mockApi.mockImplementation(offline);
    await render(<DeletionPendingGate userId="a" />);
    await settle();
    expect(gate()).not.toBeNull();
    expect(screen.getByTestId('deletion-restore')).toBeTruthy();
  });

  it("never shows one athlete the other's status", async () => {
    store('a', pending(20));
    mockApi.mockImplementation(offline);
    const view = await render(<DeletionPendingGate userId="a" />);
    await settle();
    await view.rerender(<DeletionPendingGate userId="b" />);
    await settle();
    expect(gate()).toBeNull();
  });

  it('opens again when the server says it was restored elsewhere', async () => {
    store('a', pending(20));
    mockApi.mockImplementation(offline);
    await render(<DeletionPendingGate userId="a" />);
    await settle();
    mockApi.mockResolvedValue(none);
    await act(async () => foreground.forEach((f) => f('active')));
    await waitFor(() => expect(gate()).toBeNull());
  });

  it('restores', async () => {
    mockApi.mockImplementation(async (method: string) => (method === 'GET' ? pending(20) : none));
    await render(<DeletionPendingGate userId="a" />);
    await waitFor(() => screen.getByTestId('deletion-restore'));
    await fireEvent.press(screen.getByTestId('deletion-restore'));
    await waitFor(() => expect(gate()).toBeNull());
    expect(mockApi).toHaveBeenCalledWith('DELETE', '/account/deletion');
  });

  it('stays locked and says so when restoring cannot reach the server', async () => {
    store('a', pending(20));
    mockApi.mockImplementation(offline);
    await render(<DeletionPendingGate userId="a" />);
    await waitFor(() => screen.getByTestId('deletion-restore'));
    await fireEvent.press(screen.getByTestId('deletion-restore'));
    await waitFor(() => screen.getByText('Couldn’t reach VOLA. Restoring needs a connection.'));
    expect(gate()).not.toBeNull();
  });

  it.each([
    ['the date has passed', pending(-1), 'Your account is being deleted'],
    ['the data is already gone', pending(20, true), 'Your account is deleted'],
  ])('offers only sign-out once %s', async (_name, status, title) => {
    mockApi.mockResolvedValue(status);
    await render(<DeletionPendingGate userId="a" />);
    await waitFor(() => screen.getByTestId('deletion-pending'));
    // Not "deleted" until the server says the data is gone.
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByTestId('deletion-restore')).toBeNull();
    await fireEvent.press(screen.getByTestId('deletion-sign-out'));
    expect(mockSignOut).toHaveBeenCalled();
  });
});

describe('asking to delete', () => {
  const ask = async () => {
    await render(
      <>
        <DeleteAccountScreen />
        <DeletionPendingGate userId="a" />
      </>,
    );
    await settle();
    await fireEvent.press(screen.getByTestId('delete-account-confirm'));
  };
  const posted = () => mockApi.mock.calls.filter(([m]) => m === 'POST').length;

  it('sends nothing until confirmed, and nothing on cancel', async () => {
    await ask();
    expect(posted()).toBe(0);
    await answer('Cancel');
    expect(posted()).toBe(0);
  });

  it('locks the app once the server has it', async () => {
    mockApi.mockImplementation(async (method: string) => (method === 'POST' ? pending(30) : none));
    await ask();
    await answer('Delete account');
    await waitFor(() => screen.getByTestId('deletion-pending'));
    expect(posted()).toBe(1);
  });

  it('says nothing was scheduled only when the server says so', async () => {
    mockApi.mockImplementation(async (method: string) => (method === 'POST' ? offline() : none));
    await ask();
    await answer('Delete account');
    await waitFor(() => screen.getByText('Your account has not been scheduled. Try again.'));
    expect(gate()).toBeNull();
  });

  it('claims neither way when the server cannot be asked', async () => {
    await ask();
    mockApi.mockImplementation(offline);
    await answer('Delete account');
    await waitFor(() => screen.getByText(/to confirm this/));
  });

  it('locks when the request arrived but its reply was lost', async () => {
    let asked = false;
    mockApi.mockImplementation(async (method: string) => {
      if (method === 'POST') {
        asked = true;
        return offline();
      }
      return asked ? pending(30) : none;
    });
    await ask();
    await answer('Delete account');
    await waitFor(() => screen.getByTestId('deletion-pending'));
  });
});

it('drops a check that answers after the athlete has asked', async () => {
  let reply: (v: object) => void = () => {};
  mockApi.mockImplementation((method: string) =>
    method === 'GET' ? new Promise((r) => (reply = r)) : Promise.resolve(pending(30)),
  );
  const early = refreshDeletion('a', mockGetToken);
  await requestDeletion('a', mockGetToken);
  reply(none);
  await early;
  expect(JSON.parse(mockPrefs.get('a/account_deletion') ?? '{}').pending).toBe(true);
});

it('keeps the athlete through a "signed out" that is not confirmed', async () => {
  type Auth = [boolean, string | null, boolean];
  const view = await renderHook(([signedIn, id, confirmed]: Auth) => useDeletionAthlete(signedIn, id, confirmed), {
    initialProps: [true, 'a', false] as Auth,
  });
  expect(view.result.current).toBe('a');
  await view.rerender([false, null, false]);
  expect(view.result.current).toBe('a');
  await view.rerender([false, null, true]);
  expect(view.result.current).toBeNull();
  await view.rerender([true, 'b', false]);
  expect(view.result.current).toBe('b');
});

it('can be restored only before the date and before the data is gone', () => {
  expect(canRestore(pending(1))).toBe(true);
  expect(canRestore(pending(-1))).toBe(false);
  expect(canRestore(pending(1, true))).toBe(false);
  expect(canRestore({ pending: true, erased: false })).toBe(false);
});
