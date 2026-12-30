import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, AppState } from 'react-native';

import DeleteAccountScreen from '../../app/account/delete';
import { DeletionPendingGate } from '../../components/account/DeletionPendingGate';
import { canRestore } from '../../lib/accountDeletion';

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
    ['the date has passed', pending(-1)],
    ['the data is already gone', pending(20, true)],
  ])('offers only sign-out once %s', async (_name, status) => {
    mockApi.mockResolvedValue(status);
    await render(<DeletionPendingGate userId="a" />);
    await waitFor(() => screen.getByTestId('deletion-pending'));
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

  it('says nothing was scheduled when it could not be sent', async () => {
    mockApi.mockImplementation(async (method: string) => (method === 'POST' ? offline() : none));
    await ask();
    await answer('Delete account');
    await waitFor(() => screen.getByText(/has not been scheduled/));
    expect(gate()).toBeNull();
  });
});

it('can be restored only before the date and before the data is gone', () => {
  expect(canRestore(pending(1))).toBe(true);
  expect(canRestore(pending(-1))).toBe(false);
  expect(canRestore(pending(1, true))).toBe(false);
  expect(canRestore({ pending: true, erased: false })).toBe(false);
});
