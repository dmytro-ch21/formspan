import { ClerkProvider, useAuth, useSignUp } from '@clerk/clerk-expo';
import { DeletionPendingScreen } from '@/components/account/DeletionPendingScreen';
import { useAccountDeletion, useDeletionAthlete } from '@/lib/accountDeletion';
import { useAuthToken } from '@/lib/useAuthToken';
import { clearTelemetryForSignOut, installTelemetry } from '@/lib/telemetryClient';
import { initSounds } from '@/lib/sounds';
import { cancelRestLockAlert } from '@/lib/restLockAlert';
import { initVoice } from '@/lib/voice';
import { clearSessionToken } from '@/lib/session';
import { useResumeSignOutGuard } from '@/lib/authResume';
import { useReducedMotion } from '@/lib/useReducedMotion';
import { useLayoutCanvas } from '@/lib/useLayoutCanvas';

import { AccentProvider, useAccent } from '@/lib/AccentProvider';
import { ModulesProvider } from '@/lib/ModulesProvider';
import { TrackEffortProvider } from '@/lib/TrackEffortProvider';
import { setSyncIdentity, startSyncOrchestrator } from '@/lib/sync';
import { setHealthKitSyncIdentity, startHealthKitImportOrchestrator } from '@/lib/healthkitSync';
import { setBiometricSyncIdentity, startBiometricSyncOrchestrator } from '@/lib/biometricSync';
import { setHRMonitorIdentity, startHRMonitorOrchestrator } from '@/lib/hrMonitor/orchestrator';
import {
  setHealthConnectSyncIdentity,
  startHealthConnectSyncOrchestrator,
} from '@/lib/healthConnectSync';
import { seedIfNeeded } from '@/lib/seed';
import { syncSessions } from '@/lib/sessionStore';

import { UnitsProvider } from '@/lib/UnitsProvider';
import { useFonts } from 'expo-font';
import { DarkTheme, Stack, ThemeProvider, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import 'react-native-reanimated';

import { AnimatedSplash } from '@/components/AnimatedSplash';
import { setShareInboxIdentity, startShareInboxOrchestrator } from '@/lib/shareInbox';

import { tokenCache } from '@/lib/tokenCache';
import { vola } from '@/constants/Colors';

const volaNavTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: vola.bg,
    card: vola.surface,
    border: vola.lineSoft,
    text: vola.text,
    // Overridden per-render in RootLayoutNav — this literal is only what a
    // module-level object can hold, and the accent is a preference.
    primary: vola.accent,
  },
};

export {
  // Catch any errors thrown by the Layout component.
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

// The native splash is a bare `#080B12` field (see app.json) and `AnimatedSplash`
// opens on the same bare field, so the handover between them has nothing to give
// it away whichever frame it lands on. The cross-fade is belt and braces.
SplashScreen.setOptions({ fade: true, duration: 200 });

const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY;

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
    // Barlow is the brand face. Loaded here rather than per screen because a
    // font that arrives after first paint reflows whatever is already on
    // screen, and the splash is held until `loaded` anyway.
    //
    // The condensed cut carries the numerals on the session card: a stat strip
    // set in the regular face either runs out of room or drops a size, and the
    // numbers are the design.
    Barlow: require('../assets/fonts/Barlow-Regular.ttf'),
    BarlowSemiBold: require('../assets/fonts/Barlow-SemiBold.ttf'),
    BarlowCondensedSemiBold: require('../assets/fonts/BarlowCondensed-SemiBold.ttf'),
    BarlowCondensedBold: require('../assets/fonts/BarlowCondensed-Bold.ttf'),
  });

  // Expo Router uses Error Boundaries to catch errors in the navigation tree.
  useEffect(() => {
    if (error) throw error;
  }, [error]);

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  if (!publishableKey) {
    // Fail loudly rather than rendering a half-working app that silently
    // can't authenticate.
    throw new Error(
      'EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY is not set — copy apps/mobile/.env.example to .env.local',
    );
  }

  return (
    <ClerkProvider publishableKey={publishableKey} tokenCache={tokenCache}>
      {/* Inside ClerkProvider because it keys on userId, and above the
          navigator because the tab bar is built from it. */}
      <ModulesProvider>
        {/* Above the navigator for the same reason ModulesProvider is: the tab
            bar takes its colour from here, so a value that lands one render
            late means the app comes up green and changes. */}
        <AccentProvider>
          <UnitsProvider>
            <TrackEffortProvider>
              <RootLayoutNav />
            </TrackEffortProvider>
          </UnitsProvider>
        </AccentProvider>
      </ModulesProvider>
    </ClerkProvider>
  );
}

/**
 * Every screen a signed-out user is allowed to be on. Adding a route here is
 * not optional bookkeeping — the guard below replaces any path not in this
 * list with `/sign-in`, so a missing entry makes the new screen unreachable.
 */
const AUTH_ROUTES = ['sign-in', 'sign-up', 'forgot-password'];

function RootLayoutNav() {
  const { isLoaded, isSignedIn, userId, getToken: clerkGetToken } = useAuth();
  const { signUp } = useSignUp();
  const getToken = useAuthToken();
  const segments = useSegments();
  const router = useRouter();
  const [splashDone, setSplashDone] = useState(false);

  // N190 (#607) — see lib/authResume.ts for the full account. `isSignedIn`
  // reading false the instant the phone comes back from a lock is not
  // necessarily a real sign-out: Clerk's RN SDK never refreshes anything in
  // the background, and the first read after resume can race a not-yet-
  // reconnected radio. `signedOutConfirmed` is the guard's real signal below
  // — `isSignedIn` itself is untouched everywhere else (the "signed in on an
  // auth screen" branch still reacts instantly, as it always has).
  const signedOutConfirmed = useResumeSignOutGuard(isLoaded, isSignedIn, clerkGetToken);

  // N600.
  const athlete = useDeletionAthlete(isSignedIn, userId, signedOutConfirmed);
  const deletion = useAccountDeletion(athlete, getToken);
  const locked = deletion?.pending ? deletion : null;

  // A sign-up that got as far as "account created, email not yet verified" and
  // was then interrupted — a killed app, a lost connection. Clerk keeps it on
  // the client, and `sign-up.tsx` knows how to resume it, but only if the user
  // is actually sent there. Sending them to sign-in instead strands them: the
  // password they chose can't sign in against an unverified account, and the
  // error doesn't hint that sign-up is where the exit is.
  //
  // A boolean, not the resource, so the effect doesn't re-run on every
  // identity change of a Clerk object it doesn't otherwise read.
  const hasPendingSignUp =
    signUp?.status === 'missing_requirements' &&
    (signUp.unverifiedFields?.includes('email_address') ?? false);

  // The orchestrator owns timers and an AppState listener, so it is started
  // once for the process rather than per screen — a listener per mounted
  // screen is how one foreground transition becomes five syncs.
  useEffect(() => startSyncOrchestrator(), []);

  // Who to sync as. Cleared on sign-out so a queued retry can't fire against
  // the previous athlete's rows.
  useEffect(() => {
    setSyncIdentity(isSignedIn ? (userId ?? null) : null, isSignedIn ? getToken : null);
  }, [isSignedIn, userId, getToken]);

  // N465: the same "own AppState listener, own identity" shape as the sync
  // orchestrator above, and deliberately a SEPARATE one — see
  // lib/healthkitSync.ts's doc comment for why a HealthKit import pass does
  // not share the outbox's retry/backoff machinery.
  useEffect(() => startHealthKitImportOrchestrator(), []);
  useEffect(() => {
    setHealthKitSyncIdentity(isSignedIn ? (userId ?? null) : null);
  }, [isSignedIn, userId]);

  // N477/#822: a THIRD, separate orchestrator — heart-rate/VO2max reading
  // needs a token from the very first step (unlike the two above), so it
  // takes lib/sync.ts's identity shape while keeping lib/healthkitSync.ts's
  // foreground-trigger shape. See lib/biometricSync.ts's own doc comment for
  // the full argument.
  useEffect(() => startBiometricSyncOrchestrator(), []);
  useEffect(() => {
    setBiometricSyncIdentity(isSignedIn ? (userId ?? null) : null, isSignedIn ? getToken : null);
  }, [isSignedIn, userId, getToken]);

  // N528/#958: the live heart-rate link — connect to the remembered monitor
  // on foreground, drop it on background, flush recorded samples. Same
  // identity/orchestrator pair as the three above.
  useEffect(() => startHRMonitorOrchestrator(), []);
  useEffect(() => {
    setHRMonitorIdentity(isSignedIn ? (userId ?? null) : null, isSignedIn ? getToken : null);
  }, [isSignedIn, userId, getToken]);

  // N478: the Android equivalent of the pair above, and a separate
  // orchestrator of its own for the same reason — see
  // lib/healthConnectSync.ts's doc comment. Unlike the HealthKit pass this
  // one needs a token (it pushes straight to the biometric API rather than
  // only writing local SQLite), so its identity carries `getToken` too.
  useEffect(() => startHealthConnectSyncOrchestrator(), []);
  useEffect(() => {
    setHealthConnectSyncIdentity(isSignedIn ? (userId ?? null) : null, isSignedIn ? getToken : null);
  }, [isSignedIn, userId, getToken]);

  // N529 (#960): the bell's count. A fifth "own AppState listener, own
  // identity" pair, and a separate one for the same reason the four above
  // are: it is one small read with nothing to retry, and folding it into the
  // outbox's backoff would delay a badge behind a session that cannot push.
  // `getToken` alone — no `userId` — because the read is only ever about
  // whoever the token is for. See lib/shareInbox.ts for the schedule.
  useEffect(() => startShareInboxOrchestrator(), []);
  useEffect(() => {
    setShareInboxIdentity(isSignedIn ? getToken : null);
  }, [isSignedIn, getToken]);

  // Catch what nobody catches: unhandled JS errors and unhandled promise
  // rejections. Installed once for the process, at the root, because an error
  // thrown outside a component tree — which is where the sync path throws,
  // since it runs off a timer — reaches no boundary at all.
  //
  // It observes rather than intercepts: the previous handler is always
  // chained, so the red box in development and the runtime's own behaviour in
  // production are unchanged. See `installTelemetry`.
  useEffect(() => {
    if (!isSignedIn) {
      // **Clear on sign-out, before anything else can flush.** Without this,
      // events buffered under one athlete — and that athlete's accumulated
      // loss tally — are POSTed under the NEXT athlete's token and attributed
      // to them in `health_events`. The window is real: a flush fires on a
      // 30s timer or at ten buffered events, so a fast account switch beats
      // it easily. Same reasoning as `setSyncIdentity` above, and review
      // found this missing. Handlers stay installed; only the buffer and the
      // token source are per-account.
      clearTelemetryForSignOut();
      return;
    }
    installTelemetry(getToken);
  }, [isSignedIn, getToken]);

  // Fill the caches once, so the app is usable before it is ever offline.
  //
  // Deliberately NOT awaited and NOT gating render: every screen already
  // paints cache-first with an honest empty state, and blocking a first
  // launch on five network calls would trade a rare bad gym session for a bad
  // first impression on every install. This just makes those caches non-empty
  // sooner than "whenever you happen to open the right screen".
  useEffect(() => {
    if (!isSignedIn || !userId) return;
    void seedIfNeeded(userId, getToken, {
      sessions: async () => {
        await syncSessions(userId, getToken);
      },
    }).catch(() => {
      // Offline on first launch is the ordinary case, not an error: nothing
      // is marked seeded, so the next launch tries again.
    });
  }, [isSignedIn, userId, getToken]);

  /*
    Load the timer chimes and claim the audio session's settings.

    Here rather than in the countdown, because building a player costs a file
    read and a decode: doing it on first play puts tens of milliseconds between
    a rest hitting zero and the sound, which reads as the timer being wrong
    rather than the sound being late.

    Not awaited and not gating render — see `lib/sounds.ts` for why every
    failure in there is swallowed. An app that would not start because a bell
    failed to decode would be absurd.
  */
  useEffect(() => {
    void initSounds(userId);
    // The same two jobs, for the guided workout's spoken cues: resolve which
    // voice this device has, and read whether the athlete wants to hear it.
    // Enumerating the voices is a native call worth making once, at launch,
    // rather than at the moment a countdown needs to say something.
    void initVoice(userId);
  }, [userId]);

  /*
    N195/#612: a rest-timer notification belongs to a countdown in a process,
    and a countdown does not survive its process. If the OS killed the app
    during a locked rest, that alert is still armed; clear it at launch so it
    cannot fire over whatever the athlete opened instead.
  */
  useEffect(() => {
    void cancelRestLockAlert();
  }, []);

  useEffect(() => {
    if (!isLoaded) return;

    // Keyed on the sign-in screen specifically, not on "is this the tabs".
    // The earlier version bounced any signed-in user off any route outside
    // (tabs) — harmless while sign-in was the only such route, but it made
    // every pushed screen unreachable the moment one existed: tapping a
    // workout navigated and was instantly replaced back to the tab root.
    // A *set* of auth routes, not one route: each of these sits outside the
    // signed-in app just as sign-in does, and keying on sign-in alone would
    // bounce a signed-out user straight back off the screen they just opened —
    // silently, one frame after it rendered. Every new auth screen belongs in
    // AUTH_ROUTES; that is the whole reason it's a named constant next to the
    // routes themselves rather than an inline `||` chain that grows.
    // Drop the brokered token once Clerk's "no session" reading is
    // CONFIRMED — a remote sign-out, a revoked session, an expired one. The
    // Settings button is NOT the only way out of a session, and the token is
    // persisted in the keychain, so relying on that button alone left the
    // next athlete on a shared device authenticating as the previous one
    // until the token expired. Keyed on the transition, so it runs once
    // rather than on every navigation while signed out.
    //
    // `signedOutConfirmed`, not `!isSignedIn`, is what gates BOTH of these —
    // see lib/authResume.ts. The `isSignedIn` branch below it is untouched:
    // becoming signed in is never something to hold back.
    if (signedOutConfirmed) void clearSessionToken();

    const onAuthScreen = AUTH_ROUTES.includes(segments[0] as string);
    if (signedOutConfirmed && !onAuthScreen) {
      router.replace(hasPendingSignUp ? '/sign-up' : '/sign-in');
    } else if (isSignedIn && onAuthScreen) {
      router.replace('/');
    }
  }, [isLoaded, isSignedIn, signedOutConfirmed, hasPendingSignUp, segments, router]);

  // Hold the UI until Clerk resolves, so the first frame isn't the wrong screen
  // followed by a visible redirect. This used to `return null` outright; now the
  // splash covers that gap instead of a blank screen doing it, and `ready` below
  // is what keeps the splash from lifting off one.
  return (
    <View style={styles.root}>
      {/* N600. In place of the app, not over it: a sheet, a modal, a deep link
          or Android's Back would all get past something drawn on top. */}
      {isLoaded && !locked ? <RootStack /> : null}
      {athlete && locked ? <DeletionPendingScreen userId={athlete} deletion={locked} /> : null}
      {splashDone ? null : (
        <AnimatedSplash ready={isLoaded} onFinish={() => setSplashDone(true)} />
      )}
      {/* The `DEV` pill (N132/#536) used to be mounted here, over the splash
          included. N529 (#960) moved the environment label to the Settings
          footer (`lib/environmentLabel.ts` says why, and what the move gives
          up) and gave this corner to the share bell in `ScreenHeader`. */}
    </View>
  );
}

// Always dark, and carrying VOLA's own ground rather than React Navigation's
// default near-black — the app has one palette.
function RootStack() {
  const accent = useAccent();
  const canvas = useLayoutCanvas();
  // Three states, not two, and the `?? false` is the whole point: `null` means
  // the OS has not answered yet, and the first push can easily happen before it
  // does. Treating `null` as "reduced" would silently replace the platform
  // transition with a cross-fade on every cold start, for everybody — the
  // opposite of what this gate is for. Holding (as `MacroRings` does) is not an
  // option here either: a `Stack` cannot decline to have a transition while it
  // waits. So the pending state falls back to the platform default, and the
  // cross-fade applies only once the OS has actually said yes.
  const reduced = useReducedMotion();
  return (
    <ThemeProvider value={{ ...volaNavTheme, colors: { ...volaNavTheme.colors, primary: accent.accent } }}>
      <Stack
        screenOptions={{
          // Reduce Motion is a request not to be moved across the screen, not a
          // request for the navigation to stop being legible — so the push still
          // happens, it just arrives rather than slides. `animationMatchesGesture`
          // is deliberately not set: both values here are platform animations,
          // and that option only matters when overriding with a directional
          // custom one.
          animation: (reduced ?? false) ? 'fade' : 'default',
          // One continuous ground on pushed screens too. The default header
          // paints its own surface colour and a hairline rule under it,
          // which on a dark theme reads as a seam splitting the screen into
          // two slabs — the same separation the tab shell just lost.
          headerStyle: { backgroundColor: vola.bg },
          headerShadowVisible: false,
          headerTintColor: accent.accent,
          headerTitleStyle: { color: vola.text },
          // Horizontal safe-area insets applied once, here, rather than in each
          // of 80 routes (N584, #1278). On every shipping iPhone in portrait
          // both are 0, so this is a no-op on hardware anyone is holding today;
          // it earns its keep on the two canvases that DO reserve horizontal
          // space — a notched phone in landscape, now reachable because the
          // portrait lock is gone, and the foldable's inner display, which
          // reserves a strip down whichever side the camera is on.
          //
          // Both sides are read. Which side is reserved follows the camera, not
          // the writing direction, so assuming a trailing edge is wrong in half
          // the poses and wrong the other half under RTL.
          contentStyle: {
            backgroundColor: vola.bg,
            paddingLeft: canvas.insets.left,
            paddingRight: canvas.insets.right,
          },
        }}
      >
        {/* `title` is never shown (the header is hidden) but it is what the
            next screen's back button says — without it that reads "(tabs)". */}
        {/* The tab shell is deliberately exempt from the horizontal padding
            above. `NativeTabs` is a real `UITabBarController`, which applies the
            safe area to its own bar and content; padding it from outside as well
            would inset the bar twice and leave it floating off the edge it is
            supposed to sit on. */}
        <Stack.Screen
          name="(tabs)"
          options={{
            headerShown: false,
            title: 'Today',
            contentStyle: { backgroundColor: vola.bg },
          }}
        />
        <Stack.Screen name="sign-in" options={{ title: 'Sign in' }} />
        <Stack.Screen name="sign-up" options={{ title: 'Create account' }} />
        <Stack.Screen name="forgot-password" options={{ title: 'Reset password' }} />
        {/* Pushed over the tabs so the workout keeps a back button to the
            list it came from, rather than becoming a tab of its own. */}
        <Stack.Screen name="workout/[id]" options={{ title: 'Workout' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        {/* A sheet, so swiping down closes the story. */}
        <Stack.Screen name="recap" options={{ presentation: 'modal', headerShown: false }} />
        <Stack.Screen name="settings/units" options={{ title: 'Units' }} />
        <Stack.Screen name="athlete/[username]" options={{ title: 'Profile' }} />
        <Stack.Screen name="profile/sharing" options={{ title: 'Your profile page' }} />
        <Stack.Screen name="profile-item" options={{ title: '' }} />
        <Stack.Screen name="account/delete" options={{ title: 'Delete account' }} />
        <Stack.Screen name="profile/edit" options={{ title: 'Edit profile' }} />
        {/* The check-in for one day. Titled here so the back button from it
            reads sensibly rather than "[date]". */}
        <Stack.Screen name="checkin/[date]" options={{ title: 'Check in' }} />
        {/* The catalog, pushed from You rather than owning a tab (N70). Titled
            here like every other pushed route, so its back button reads
            "Library" rather than the filename. `headerShown: false` —
            `library.tsx` draws its own `ScreenHeader` (N484): every
            `ScreenHeader` caller under `(tabs)` already gets this
            suppression at the segment level, but `library`, `phase/index.tsx`
            (its own inline `<Stack.Screen>`, not registered here) and, as of
            N504, `goals` below, all live OUTSIDE `(tabs)` and each needed it
            said explicitly — grep for `ScreenHeader` outside `app/(tabs)/`
            before adding a fourth without the same flag. Without it, the
            native header stacked on top of `ScreenHeader` — its own title
            row, safe-area padding and the VOLA wordmark — reading as a huge
            dead gap above the content. (`library.tsx` draws its own back
            button now, since `ScreenHeader` has none — see the comment above
            its `backButton` style; `goals.tsx` does the same.) */}
        <Stack.Screen name="library" options={{ title: 'Library', headerShown: false }} />
        {/* N504 — moved out of `(tabs)/` along with `goals` below (see
            `lib/tabs.ts`'s top-of-file comment): a `NativeTabs` tab with no
            button cannot be navigated to, so the old `href: null`
            off-bar mechanism has no equivalent here. Redirects instantly to
            Today and renders nothing itself (see `train.tsx`), so the header
            is moot either way — hidden for consistency with every other
            screen that draws its own chrome (here, none at all). */}
        <Stack.Screen name="train" options={{ headerShown: false }} />
        {/* N504 — moved out of `(tabs)/`, same reasoning as `train` above.
            `goals.tsx` draws its own `ScreenHeader` with a `leading` back
            button (N484's pattern, same as `library.tsx`), so `headerShown:
            false` here for the same reason as `library`. */}
        <Stack.Screen name="goals" options={{ title: 'Your target', headerShown: false }} />
        {/* N541 tranche 1 (#972) — the day panel. A pushed root screen drawing
            its own `ScreenHeader` with a back button, the same arrangement as
            `goals` above, so `headerShown: false` for the same reason. Reached
            from Today's header; deliberately NOT the landing screen — see
            `app/day.tsx`. */}
        <Stack.Screen name="day" options={{ title: 'Your day', headerShown: false }} />
        {/* N83: build/edit a curriculum on the phone. Titled here for the
            same reason `profile/edit` is — the file segment ("new",
            "[id]") would otherwise be what the back button reads. */}
        <Stack.Screen name="curriculum/index" options={{ title: 'My curricula' }} />
        <Stack.Screen name="curriculum/new" options={{ title: 'New curriculum' }} />
        <Stack.Screen name="curriculum/edit/[id]" options={{ title: 'Edit curriculum' }} />
        <Stack.Screen name="exercise/[id]" options={{ title: 'Exercise' }} />
        <Stack.Screen name="technique/[id]" options={{ title: 'Technique' }} />
        {/* N534. Titled here like every other pushed route, so the back button
            from it reads "Run type" rather than the filename "[id]". */}
        <Stack.Screen name="run-type/[id]" options={{ title: 'Run type' }} />
        {/* N535. Reached from any surface that quotes a zone — the run-type
            detail today, and the session report's zone breakdown next. */}
        <Stack.Screen name="hr-zones" options={{ title: 'Your zones' }} />
        <Stack.Screen name="position/[id]" options={{ title: 'Position' }} />
        <Stack.Screen name="session/start" options={{ title: 'Start' }} />
        <Stack.Screen name="session/[id]" options={{ title: 'Session' }} />
        {/* Presented as a sheet: picking an exercise is an interruption of
            logging, not a place you navigate to and stay. */}
        <Stack.Screen
          name="session/[id]/add"
          options={{ title: 'Add exercise', presentation: 'modal' }}
        />
      </Stack>
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  // The splash is absolutely positioned over this, and until Clerk resolves
  // there is nothing else in it — so it carries the background itself rather
  // than letting a white root show through for those frames.
  root: { flex: 1, backgroundColor: vola.bg },
});
