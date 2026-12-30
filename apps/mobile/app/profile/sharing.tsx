import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { Text } from '@/components/Themed';
import { Button } from '@/components/ui/Button';
import { vola } from '@/constants/Colors';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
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
  badges: {
    label: 'Badges',
    hint: 'Your competition and first-time badges.',
  },
  records: {
    label: 'Records',
    hint: 'The best set of up to six lifts, with its date.',
  },
  training: {
    label: 'Recent training',
    hint: 'Your last ten finished sessions: name, date and volume. Never your notes.',
  },
  weight: {
    label: 'Body weight',
    hint: 'Your latest weigh-in. Off unless you turn it on.',
  },
};

/** What friends see on your profile page. Nothing shows until you save once. */
export default function ProfileSharingScreen() {
  const getToken = useAuthToken();
  const router = useRouter();
  const accent = useAccent();
  const [settings, setSettings] = useState<PageSettings | null>(null);
  const [username, setUsername] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    Promise.all([fetchPageSettings(getToken), getProfile(getToken)])
      .then(([s, p]) => {
        setSettings(s);
        setUsername(p.username);
      })
      .catch(() => setError('Couldn’t load your settings. Check your connection.'));
  }, [getToken]);

  useFocusEffect(load);

  const save = async () => {
    if (!settings) return;
    setBusy(true);
    setError(null);
    try {
      setSettings(await savePageSettings(getToken, settings));
      setSaved(true);
    } catch {
      setError('Couldn’t save. What friends see has not changed.');
    } finally {
      setBusy(false);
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
          {SECTION_KEYS.map((key) => (
            <View key={key} style={styles.row}>
              <View style={styles.rowBody}>
                <Text style={styles.label}>{SECTION_COPY[key].label}</Text>
                <Text style={styles.muted}>{SECTION_COPY[key].hint}</Text>
              </View>
              <Switch
                value={settings[key]}
                onValueChange={(on) => {
                  setSaved(false);
                  setSettings({ ...settings, [key]: on });
                }}
                disabled={busy}
                trackColor={{ true: accent.accent, false: vola.line }}
                thumbColor={vola.text}
                accessibilityLabel={`${SECTION_COPY[key].label}. ${SECTION_COPY[key].hint}`}
                testID={`profile-section-${key}`}
              />
            </View>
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
      {settings && (
        <Button
          label={busy ? 'Saving…' : saved ? 'Saved' : 'Save'}
          onPress={() => void save()}
          disabled={busy}
          fullWidth
          testID="profile-sharing-save"
        />
      )}
      {settings?.confirmed && username ? (
        <Button
          label="See your page"
          variant="secondary"
          onPress={() =>
            router.push({
              pathname: '/athlete/[username]',
              params: { username },
            })
          }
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
  muted: { ...Typography.meta, color: vola.textMuted },
  error: { ...Typography.meta, color: vola.danger },
});
