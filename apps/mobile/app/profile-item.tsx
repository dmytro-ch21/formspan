import { useAuth } from '@clerk/clerk-expo';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/ui/Button';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { vola } from '@/constants/Colors';
import { ApiError, isNotFound } from '@/lib/apiError';
import { forgetSavedFoodsPulled } from '@/lib/foodLog';
import { cacheWorkouts } from '@/lib/sessionStore';
import { listWorkouts } from '@/lib/workouts';
import {
  copyFriendItem,
  fetchFriendItem,
  isItemKind,
  isPathValue,
  type ItemKind,
  type ProgramDetail,
  type RecipeDetail,
} from '@/lib/profilePage';
import { request } from '@/lib/sync';
import { formatDistance, formatWeight, type UnitSystem } from '@/lib/units';
import { useAuthToken } from '@/lib/useAuthToken';
import { useUnits } from '@/lib/useUnits';

type Item = ProgramDetail | RecipeDetail;

/**
 * One of a friend's programs or recipes, and saving your own copy (N606).
 * Read from the server each time: it is their data, and they can hide it.
 */
export default function ProfileItemScreen() {
  const { userId } = useAuth();
  const { username, kind, id } = useLocalSearchParams<{
    username: string;
    kind: ItemKind;
    id: string;
  }>();
  if (!isItemKind(kind) || !isPathValue(username) || !isPathValue(id)) {
    return (
      <View style={styles.scroll}>
        <Text style={styles.muted}>There is nothing here.</Text>
      </View>
    );
  }
  // Remounted per item and account, so nothing carries over between them.
  return <ItemView key={`${userId}/${username}/${kind}/${id}`} />;
}

function ItemView() {
  const { userId } = useAuth();
  const { username, kind, id, mine } = useLocalSearchParams<{
    username: string;
    kind: ItemKind;
    id: string;
    mine?: string;
  }>();
  const getToken = useAuthToken();
  const router = useRouter();
  const { units, unitsReady } = useUnits();
  const [item, setItem] = useState<Item | null>(null);
  const [error, setError] = useState<string | null>(null);
  // `onPhone`: a program can only be edited once it is in this phone's cache.
  const [copy, setCopy] = useState<{ id: string; onPhone: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const gone = `This ${kind} isn’t shared any more.`;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setError(null);
      try {
        setItem(await fetchFriendItem<Item>(getToken, username, kind, id, signal));
      } catch (err) {
        if (signal?.aborted) return;
        // Withdrawn: what was on screen goes too.
        if (isNotFound(err)) setItem(null);
        setError(isNotFound(err) ? gone : 'Couldn’t load this. Check your connection.');
      }
    },
    [getToken, username, kind, id, gone],
  );

  useFocusEffect(
    useCallback(() => {
      const controller = new AbortController();
      void load(controller.signal);
      return () => controller.abort();
    }, [load]),
  );

  // A copy is made on the server, so this phone has not heard of it yet.
  // True when it is here and can be opened.
  const bringOver = async (): Promise<boolean> => {
    if (!userId) return false;
    try {
      if (kind === 'recipe') {
        await forgetSavedFoodsPulled(userId);
        request('profile-item-copied');
      } else {
        // The whole list: the cache drops whatever is missing from it.
        await cacheWorkouts(userId, await listWorkouts(getToken, 'mine'));
      }
      return true;
    } catch {
      return false;
    }
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const made = await copyFriendItem(getToken, username, kind, id);
      setCopy({ id: made.id, onPhone: await bringOver() });
    } catch (err) {
      if (isNotFound(err)) {
        setItem(null);
        setError(gone);
      } else if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
        setSaveError('Couldn’t save a copy. Try again.');
      } else {
        // It may have been saved and the reply lost.
        void bringOver();
        setSaveError('Couldn’t confirm the copy. Check your own list before trying again.');
      }
    } finally {
      setSaving(false);
    }
  };

  const openCopy = () => {
    if (!copy) return;
    if (kind === 'program') router.push({ pathname: '/workout/[id]', params: { id: copy.id } });
    else router.push('/food/saved');
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} testID="profile-item-screen">
      <Stack.Screen options={{ title: kind === 'program' ? 'Program' : 'Recipe' }} />
      {!item && !error && <ActivityIndicator />}
      {error && (
        <>
          <Text style={styles.muted} accessibilityLiveRegion="polite">
            {error}
          </Text>
          {error !== gone && (
            <Button label="Try again" variant="secondary" onPress={() => void load()} />
          )}
        </>
      )}
      {item && unitsReady && (
        <>
          <Text style={styles.name} accessibilityRole="header">
            {item.name}
          </Text>
          <Text style={styles.muted}>From @{username}</Text>
          {'kcal' in item && (
            <Text style={styles.muted}>
              {`Per serving${item.serving_label ? ` (${item.serving_label})` : ''}: ${Math.round(item.kcal)} kcal · ${Math.round(item.protein_g)} g protein · ${Math.round(item.carb_g)} g carbs · ${Math.round(item.fat_g)} g fat`}
            </Text>
          )}
          {'kcal' in item
            ? item.items.map((i, n) => (
                <Row
                  key={n}
                  title={i.name}
                  detail={`${i.quantity} × ${i.serving_label || 'serving'}`}
                />
              ))
            : item.items.map((i, n) => (
                <Row key={n} title={i.exercise_name} detail={targets(i, units)} />
              ))}
          {!mine &&
            (copy ? (
              <View style={styles.saved}>
                <Text style={styles.muted} accessibilityLiveRegion="polite">
                  {savedCopy(kind, copy.onPhone)}
                </Text>
                {(kind === 'recipe' || copy.onPhone) && (
                  <Button
                    label={kind === 'program' ? 'Open your copy' : 'Go to your foods'}
                    variant="secondary"
                    onPress={openCopy}
                    testID="profile-item-open"
                  />
                )}
              </View>
            ) : (
              <Button
                label={saving ? 'Saving…' : 'Save a copy'}
                disabled={saving}
                onPress={() => void save()}
                fullWidth
                testID="profile-item-save"
              />
            ))}
          {saveError && (
            <Text style={styles.muted} accessibilityLiveRegion="polite">
              {saveError}
            </Text>
          )}
        </>
      )}
    </ScrollView>
  );
}

function savedCopy(kind: ItemKind, onPhone: boolean): string {
  if (kind === 'recipe') return 'Saved to your foods. It appears once your phone syncs.';
  return onPhone
    ? 'Saved to your workouts.'
    : 'Saved to your workouts. It isn’t on this phone yet: open your workouts with a connection.';
}

function targets(i: ProgramDetail['items'][number], u: UnitSystem): string {
  const sets =
    i.target_sets && i.target_reps
      ? `${i.target_sets} × ${i.target_reps}`
      : i.target_sets
        ? `${i.target_sets} sets`
        : i.target_reps
          ? `${i.target_reps} reps`
          : null;
  return (
    [
      sets,
      i.target_weight_kg ? formatWeight(i.target_weight_kg, u) : null,
      i.target_seconds ? `${i.target_seconds} s` : null,
      i.target_distance_m ? formatDistance(i.target_distance_m, u) : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'No targets set'
  );
}

function Row({ title, detail }: { title: string; detail: string }) {
  return (
    <View style={styles.row} accessible>
      <Text style={styles.rowTitle}>{title}</Text>
      <Text style={styles.muted}>{detail}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.xxl },
  name: { ...Typography.title, color: vola.text },
  row: {
    backgroundColor: vola.surface,
    borderRadius: Radius.md,
    padding: Spacing.md,
    gap: Spacing.xxs,
  },
  rowTitle: { ...Typography.emphasis, color: vola.text },
  saved: { gap: Spacing.sm },
  muted: { ...Typography.meta, color: vola.textMuted },
});
