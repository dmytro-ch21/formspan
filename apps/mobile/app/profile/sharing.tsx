import { useAuth } from '@clerk/clerk-expo';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { Text } from '@/components/Themed';
import { Button } from '@/components/ui/Button';
import { PressableScale } from '@/components/ui/PressableScale';
import { vola } from '@/constants/Colors';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
import { isNotFound } from '@/lib/apiError';
import {
  fetchPageSettings,
  savePageSettings,
  SECTION_KEYS,
  type PageSettings,
  type SectionKey,
} from '@/lib/profilePage';
import { getProfile } from '@/lib/profile';
import { useAuthToken } from '@/lib/useAuthToken';

export const SECTION_COPY: Record<SectionKey, { label: string; hint: string }> = {
  belt: { label: 'Belt', hint: 'Your current belt and stripes.' },
  badges: { label: 'Badges', hint: 'Your competition and first-time badges.' },
  records: { label: 'Records', hint: 'The best set of up to six lifts, with its date.' },
  training: {
    label: 'Recent training',
    hint: 'Your last ten finished sessions: name, sport, date and time, sets and volume. Shown even if your training is not in the feed. Never your notes.',
  },
  weight: { label: 'Body weight', hint: 'Your latest weigh-in. Off unless you turn it on.' },
  programs: {
    label: 'Programs',
    hint: 'Your workouts, including copies of VOLA or public ones. Not ones a friend sent you. Notes stay private.',
  },
  recipes: {
    label: 'Recipes',
    hint: 'Recipes you made, not ones sent to you. Friends can save a copy.',
  },
};

/**
 * What friends see on your profile page. Nothing shows until the first save;
 * after it each switch saves as it is flipped, like the ones in Settings, so
 * "hidden" on screen is hidden.
 */
export default function ProfileSharingScreen() {
  const { userId } = useAuth();
  // Remounted on an account switch: nobody sees another athlete's switches.
  return <Sharing key={userId ?? ''} />;
}

function Sharing() {
  const getToken = useAuthToken();
  const router = useRouter();
  const accent = useAccent();
  const [settings, setSettings] = useState<PageSettings | null>(null);
  const [username, setUsername] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Choices made before the first save, which a refetch must not undo.
  const edited = useRef(false);
  // Bumped by every flip and save: a read that started before one says nothing
  // about what is true after it.
  const version = useRef(0);

  const load = useCallback(() => {
    setError(null);
    const at = version.current;
    Promise.all([
      fetchPageSettings(getToken),
      // No profile yet is an ordinary first run, not a failure.
      getProfile(getToken).then(
        (p) => p.username,
        (err: unknown) => {
          if (isNotFound(err)) return null;
          throw err;
        },
      ),
    ])
      .then(([s, name]) => {
        setUsername(name);
        if (version.current !== at) return;
        setSettings((was) => (was && edited.current ? was : s));
      })
      .catch(() => setError('Couldn’t load your settings. Check your connection.'));
  }, [getToken]);

  useFocusEffect(load);

  const save = async (next: PageSettings) => {
    version.current++;
    setSettings(next);
    setBusy(true);
    setError(null);
    try {
      setSettings(await savePageSettings(getToken, next));
      edited.current = false;
    } catch {
      // The server may have saved it and lost the reply, so ask rather than
      // show the old switches as if they were still true.
      try {
        setSettings(await fetchPageSettings(getToken));
        edited.current = false;
        setError('Couldn’t save that. These switches are what friends see now.');
      } catch {
        setSettings(null);
        edited.current = false;
        setError(
          'Couldn’t confirm the change, so friends may see either setting. Try again with a connection.',
        );
      }
    } finally {
      // Again: a read started while this was in flight is out of date too.
      version.current++;
      setBusy(false);
    }
  };

  const flip = (key: SectionKey) => {
    if (!settings) return;
    const next = { ...settings, [key]: !settings[key] };
    if (settings.confirmed) void save(next);
    else {
      version.current++;
      edited.current = true;
      setSettings(next);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} testID="profile-sharing-screen">
      <Stack.Screen options={{ title: 'Your profile page' }} />
      <Text style={styles.body}>
        Friends you have accepted can visit your profile. Anyone else sees only your name and photo.
      </Text>
      {settings && !settings.confirmed && (
        <Text style={styles.body}>Friends see nothing here until you save.</Text>
      )}
      {!settings && !error && <ActivityIndicator />}
      {settings && (
        <View style={styles.group}>
          {SECTION_KEYS.map((key, i) => (
            <PressableScale
              key={key}
              style={[styles.row, i > 0 && styles.divided]}
              onPress={() => flip(key)}
              disabled={busy}
              accessibilityRole="switch"
              accessibilityState={{ checked: settings[key], disabled: busy }}
              accessibilityLabel={`${SECTION_COPY[key].label}. ${SECTION_COPY[key].hint}`}
              testID={`profile-section-${key}`}
            >
              <View style={styles.rowBody}>
                <Text style={styles.label}>{SECTION_COPY[key].label}</Text>
                <Text style={styles.muted}>{SECTION_COPY[key].hint}</Text>
              </View>
              {/* The row is the control; the switch only draws its state. */}
              <View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <Switch
                  value={settings[key]}
                  trackColor={{ true: accent.accent, false: vola.line }}
                  thumbColor={vola.text}
                />
              </View>
            </PressableScale>
          ))}
        </View>
      )}
      {error && (
        <>
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
          {!settings && <Button label="Try again" variant="secondary" onPress={load} />}
        </>
      )}
      {settings && !settings.confirmed && (
        <Button
          label={busy ? 'Saving…' : 'Save'}
          onPress={() => void save(settings)}
          disabled={busy}
          fullWidth
          testID="profile-sharing-save"
        />
      )}
      {settings && username ? (
        <Button
          label="See your page"
          variant="secondary"
          onPress={() => router.push({ pathname: '/athlete/[username]', params: { username } })}
          fullWidth
          testID="profile-sharing-preview"
        />
      ) : null}
      {username === null && (
        <Button
          label="Pick a username so friends can find you"
          variant="secondary"
          onPress={() => router.push('/profile/edit')}
          fullWidth
        />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.xxl },
  body: { ...Typography.body, color: vola.textMuted },
  group: {
    backgroundColor: vola.surface,
    borderRadius: Radius.card,
    paddingHorizontal: Spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    paddingVertical: Spacing.md,
  },
  rowBody: { flex: 1, gap: Spacing.xxs },
  label: { ...Typography.emphasis, color: vola.text },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: vola.line },
  muted: { ...Typography.meta, color: vola.textMuted },
  error: { ...Typography.meta, color: vola.danger },
});
