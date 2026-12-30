/**
 * The way into the year recap, on Today and You (N593).
 *
 * Draws nothing until the server has answered that there is one, so before the
 * new year, with the flag off, or with too little logged, neither screen changes.
 */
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
import { localZone } from '@/lib/history';
import {
  dismissRecap,
  readRecap,
  recapYear,
  refreshRecap,
  type StoredRecap,
} from '@/lib/recapStore';
import { useAuthToken } from '@/lib/useAuthToken';

const RECHECK_MS = 60 * 60 * 1000;

export function RecapEntry({ dismissable = false }: { dismissable?: boolean }) {
  const { userId } = useAuth();
  const getToken = useAuthToken();
  const router = useRouter();
  const accent = useAccent();
  const year = recapYear();
  // Carries the athlete it was read for, so an account switch shows nothing
  // rather than the previous athlete's card for one frame.
  const [state, setState] = useState<(StoredRecap & { userId: string }) | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!userId) return;
      let alive = true;
      const show = async () => {
        const stored = await readRecap(userId, year);
        if (alive) setState({ ...stored, userId });
      };
      // Kept answer first, then the server's.
      show()
        .then(async () => {
          // These screens are focused all day; asking once an hour is enough.
          const { fetchedAt } = await readRecap(userId, year);
          if (fetchedAt && Date.now() - Date.parse(fetchedAt) < RECHECK_MS) return;
          await refreshRecap(userId, year, localZone(), getToken);
          await show();
        })
        // A card that cannot be read is not shown; nothing else depends on it.
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [userId, getToken, year]),
  );

  if (!state || state.userId !== userId || !state.recap) return null;
  if (dismissable && state.dismissed) return null;

  return (
    <View style={[styles.card, { borderColor: accent.ink }]}>
      <Pressable
        onPress={() => router.push('/recap')}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Your ${year} is ready. See your year.`}
        testID="recap-entry"
      >
        <Text style={styles.title}>Your {year} is ready</Text>
        <Text style={[styles.action, { color: accent.ink }]}>See your year</Text>
      </Pressable>
      {dismissable && (
        <Pressable
          onPress={() => {
            setState({ ...state, dismissed: true });
            dismissRecap(state.userId, year).catch(() => {});
          }}
          style={({ pressed }) => [styles.dismiss, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          testID="recap-entry-dismiss"
        >
          <Icon name="close" size={16} color={vola.textMuted} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: Radius.md,
    backgroundColor: vola.surface,
  },
  open: { flex: 1, padding: Spacing.lg, gap: Spacing.xs },
  title: { ...Typography.title, color: vola.text },
  action: { ...Typography.emphasis },
  pressed: { opacity: PRESS_OPACITY },
  dismiss: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
