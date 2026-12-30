import { useAuth } from '@clerk/clerk-expo';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/Themed';
import { Icon } from '@/components/ui/Icon';
import { vola } from '@/constants/Colors';
import { PRESS_OPACITY } from '@/constants/Motion';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
import { fetchPageSettings } from '@/lib/profilePage';
import { PREF_PROFILE_NOTICE, readPref, writePref } from '@/lib/prefs';
import { useAuthToken } from '@/lib/useAuthToken';

/**
 * Tells an athlete, once, that friends can visit their profile and lets them
 * choose what it shows. Gone once they have saved or dismissed it; either way
 * nothing is shared without a save.
 */
export function ProfilePageNotice() {
  const { userId } = useAuth();
  const getToken = useAuthToken();
  const router = useRouter();
  const accent = useAccent();
  const [shownFor, setShownFor] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      (async () => {
        if (await readPref(userId, PREF_PROFILE_NOTICE)) {
          if (alive) setShownFor(null);
          return;
        }
        const { confirmed } = await fetchPageSettings(getToken);
        // Saved: nothing left to tell, so stop asking the server.
        if (confirmed) await writePref(userId, PREF_PROFILE_NOTICE, '1');
        if (alive) setShownFor(confirmed === false ? userId : null);
      })()
        // Offline or unanswered: say nothing rather than guess.
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [userId, getToken]),
  );

  if (!userId || shownFor !== userId) return null;

  return (
    <View style={[styles.card, { borderColor: accent.ink }]}>
      <Pressable
        onPress={() => router.push('/profile/sharing')}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
        accessibilityRole="button"
        testID="profile-notice"
      >
        <Text style={styles.title}>Friends can visit your profile</Text>
        <Text style={styles.muted}>Nothing shows until you choose.</Text>
        <Text style={[styles.action, { color: accent.ink }]}>Choose what to show</Text>
      </Pressable>
      <Pressable
        onPress={() => {
          setShownFor(null);
          writePref(userId, PREF_PROFILE_NOTICE, '1').catch(() => {});
        }}
        style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Dismiss"
        testID="profile-notice-dismiss"
      >
        <Icon name="close" size={16} color={vola.textMuted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: Radius.md,
    backgroundColor: vola.surface,
  },
  open: { flex: 1, padding: Spacing.lg, gap: Spacing.xs },
  title: { ...Typography.emphasis, color: vola.text },
  muted: { ...Typography.meta, color: vola.textMuted },
  action: { ...Typography.emphasis },
  pressed: { opacity: PRESS_OPACITY },
  dismiss: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
