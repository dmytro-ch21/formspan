import { useAuth } from '@clerk/clerk-expo';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/Themed';
import { Button } from '@/components/ui/Button';
import { vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import {
  cancelDeletion,
  canRestore,
  deletionDate,
  type Deletion,
  refreshDeletion,
} from '@/lib/accountDeletion';
import { signOutHere } from '@/lib/signOut';
import { useAuthToken } from '@/lib/useAuthToken';

/**
 * Stands in for the whole app while the account waits to be deleted (N600): the
 * athlete can restore it or sign out, and nothing else.
 */
export function DeletionPendingScreen({ userId, deletion }: { userId: string; deletion: Deletion }) {
  const { signOut } = useAuth();
  const getToken = useAuthToken();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restorable = canRestore(deletion);

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelDeletion(userId, getToken);
    } catch {
      // Refused because the date has passed, or not reached at all.
      try {
        await refreshDeletion(userId, getToken);
        setError('Your account was not restored.');
      } catch {
        setError('Couldn’t reach VOLA. Restoring needs a connection.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.cover} testID="deletion-pending">
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: insets.top + Spacing.xl, paddingBottom: insets.bottom + Spacing.xl },
        ]}>
        <Text style={styles.title} accessibilityRole="header">
          {deletion.erased ? 'Your account is deleted' : 'Your account is being deleted'}
        </Text>
        <Text style={styles.body}>
          {restorable && deletion.due_at
            ? `Everything is erased on ${deletionDate(deletion.due_at)}. Until then other athletes cannot see you, and you can restore it.`
            : 'The date has passed, so it can no longer be restored.'}
        </Text>
        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite" accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        {restorable ? (
          <Button
            label={busy ? 'Restoring…' : 'Restore my account'}
            onPress={() => void restore()}
            disabled={busy}
            fullWidth
            testID="deletion-restore"
          />
        ) : null}
        <Button
          label="Sign out"
          variant="secondary"
          onPress={() => void signOutHere(signOut)}
          fullWidth
          testID="deletion-sign-out"
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { flex: 1, backgroundColor: vola.bg },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: Spacing.lg, gap: Spacing.lg },
  title: { ...Typography.title, color: vola.text },
  body: { ...Typography.body, color: vola.text },
  error: { ...Typography.body, color: vola.danger },
});
