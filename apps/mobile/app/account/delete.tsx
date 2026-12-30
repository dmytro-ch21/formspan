import { useAuth } from '@clerk/clerk-expo';
import { Stack } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, ScrollView, StyleSheet } from 'react-native';

import { Text } from '@/components/Themed';
import { Button } from '@/components/ui/Button';
import { vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import {
  deletionDate,
  GRACE_DAYS,
  refreshDeletion,
  requestDeletion,
} from '@/lib/accountDeletion';
import { useAuthToken } from '@/lib/useAuthToken';

/** What the athlete is agreeing to, in the order they would ask it (N600). */
export const DELETION_FACTS = [
  `After ${GRACE_DAYS} days, everything you have logged is erased: workouts, food, weigh-ins, photos, heart-rate data, belt history and your profile. Then your sign-in is removed.`,
  `Until then you can change your mind: sign in and restore your account.`,
  'Other athletes stop seeing you straight away.',
  'Foods, workouts and sequences your friends already accepted stay with them, without your name. Ones they have not accepted disappear.',
  'Your public workouts and curricula are deleted, including for anyone following them.',
  'Delete the app as well to remove the copy kept on this phone.',
];

export default function DeleteAccountScreen() {
  const { userId } = useAuth();
  const getToken = useAuthToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second tap on the alert's button before React has re-rendered.
  const sending = useRef(false);

  const send = async () => {
    if (!userId || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      // The lock screen takes over as soon as this answers.
      await requestDeletion(userId, getToken);
    } catch {
      // The server may have it even though the reply was lost, so ask.
      try {
        const now = await refreshDeletion(userId, getToken);
        if (!now.pending) setError('Your account has not been scheduled. Try again.');
      } catch {
        setError('Couldn’t reach VOLA to confirm this. Check your connection and try again.');
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const confirm = () => {
    const due = deletionDate(new Date(Date.now() + GRACE_DAYS * 86_400_000).toISOString());
    Alert.alert('Delete your account?', `Everything is erased on ${due} unless you restore it first.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => void send() },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} testID="delete-account-screen">
      <Stack.Screen options={{ title: 'Delete account' }} />
      {DELETION_FACTS.map((fact) => (
        <Text key={fact} style={styles.fact}>
          {fact}
        </Text>
      ))}
      {error ? (
        <Text style={styles.error} accessibilityLiveRegion="polite" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Button
        label={busy ? 'Sending…' : 'Delete my account'}
        variant="secondary"
        onPress={confirm}
        disabled={busy}
        fullWidth
        testID="delete-account-confirm"
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: Spacing.lg, gap: Spacing.lg },
  fact: { ...Typography.body, color: vola.text },
  error: { ...Typography.body, color: vola.danger },
});
