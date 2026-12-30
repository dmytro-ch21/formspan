/**
 * "Shared with you" — every food a friend has sent, newest first (N587/#1304).
 *
 * The athlete's report: *"after accept it's impossible to find it"*. N532's
 * "Recently shared" is a window (thirty days, ten rows) on a list sorted some
 * other way; this is the place, with no window and no cap, shown a page at a
 * time.
 *
 * It reads the phone's own copy, so it works with no signal. What it must not
 * do is let that copy pass for the whole truth: "nothing has been shared" and
 * "that is all of them" are only said once the list has been pulled whole
 * (`PREF_FOODS_PULLED_AT`) and no sync is still running.
 */

import { useAuth } from '@clerk/clerk-expo';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View as RNView } from 'react-native';

import { AddToMeal } from '@/components/food/AddToMeal';
import { Text, View } from '@/components/Themed';
import { PressableScale } from '@/components/ui/PressableScale';
import { vola } from '@/constants/Colors';
import { useAccent } from '@/lib/AccentProvider';
import { sharedFoods } from '@/lib/foodLog';
import type { Food } from '@/lib/nutrition';
import { PREF_FOODS_PULLED_AT, readPref } from '@/lib/prefs';
import { SHARED_FOODS_PAGE_SIZE, savedFoodHref, sharedFromLine } from '@/lib/savedFoodsSort';
import { request as requestSync, syncNow, useSyncState } from '@/lib/sync';

type Loaded = { foods: Food[]; total: number; pulled: boolean };

export default function SharedFoodsScreen() {
  const { userId } = useAuth();
  const router = useRouter();
  const accent = useAccent();

  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // A ref, not state: every reload (focus, sync, pull) must ask for as many
  // rows as are on screen, or it would fold the list back to the first page.
  const shown = useRef(SHARED_FOODS_PAGE_SIZE);
  // A slower earlier read must not land on top of a later one.
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    try {
      const [page, pulledAt] = await Promise.all([
        sharedFoods(userId, shown.current),
        readPref(userId, PREF_FOODS_PULLED_AT),
      ]);
      if (seq !== loadSeq.current) return;
      setData({ ...page, pulled: pulledAt !== null });
      setError(null);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(err instanceof Error ? err.message : 'Could not read your shared food.');
    }
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      // Something accepted on the web, or on another phone, is only here after
      // a pull, and nothing else on this screen would ask for one.
      requestSync('shared food opened');
      void load();
    }, [load]),
  );

  // Read again when a sync starts or finishes: an accept's pull can land after
  // this screen is already open.
  const { syncing, lastSyncAt } = useSyncState();
  useEffect(() => {
    void load();
  }, [syncing, lastSyncAt, load]);

  async function onRefresh() {
    setRefreshing(true);
    try {
      await syncNow();
      await load();
    } finally {
      setRefreshing(false);
    }
  }

  function showMore() {
    shown.current += SHARED_FOODS_PAGE_SIZE;
    void load();
  }

  const hasMore = data !== null && data.total > data.foods.length;

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: 'Shared with you' }} />
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
        testID="shared-foods-screen"
      >
        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite" testID="shared-foods-error">
            {error}
          </Text>
        ) : null}

        {data === null && !error ? (
          <ActivityIndicator style={styles.loading} accessibilityLabel="Loading shared food" />
        ) : null}

        {data && data.total === 0 ? (
          syncing ? (
            <Text style={styles.note} testID="shared-foods-checking">
              Checking for shared food…
            </Text>
          ) : data.pulled ? (
            <Text style={styles.note} testID="shared-foods-empty">
              No food has been shared with you yet. When you accept a food or a meal a friend
              sends, it is listed here.
            </Text>
          ) : (
            <Text style={styles.note} testID="shared-foods-unchecked">
              Your saved food has not finished downloading to this phone, so this cannot say
              yet whether anything has been shared with you. Connect and pull down to check.
            </Text>
          )
        ) : null}

        {data && data.foods.length > 0 ? (
          <RNView>
            {data.foods.map((f) => {
              const from = sharedFromLine(f);
              return (
                <RNView key={f.id} style={styles.row}>
                <PressableScale
                  onPress={() => router.push(savedFoodHref(f))}
                  style={styles.body}
                  accessibilityRole="button"
                  // The label replaces the row's text for a screen reader, so
                  // everything on the row has to be in it.
                  accessibilityLabel={`Edit ${f.name}${f.kind === 'recipe' ? ', recipe' : ''}, ${Math.round(
                    f.kcal,
                  )} kcal, protein ${Math.round(f.protein_g)} g, carbs ${Math.round(
                    f.carb_g,
                  )} g, fat ${Math.round(f.fat_g)} g${from ? `, ${from}` : ''}`}
                  testID={`shared-foods-row-${f.id}`}
                >
                  <RNView style={styles.rowMain}>
                    <Text style={styles.name} numberOfLines={1}>
                      {f.name}
                    </Text>
                    {f.kind === 'recipe' ? <Text style={styles.mark}>Recipe</Text> : null}
                  </RNView>
                  <Text style={styles.macros} numberOfLines={1}>
                    {Math.round(f.kcal)} kcal · {Math.round(f.protein_g)}P/
                    {Math.round(f.carb_g)}C/{Math.round(f.fat_g)}F
                  </Text>
                  <Text style={styles.from} numberOfLines={1}>
                    {from}
                  </Text>
                </PressableScale>
                <AddToMeal food={f} testID={`shared-foods-add-${f.id}`} />
                </RNView>
              );
            })}
          </RNView>
        ) : null}

        {data && data.total > 0 ? (
          hasMore ? (
            <RNView style={styles.footer}>
              <Text style={styles.footerText} testID="shared-foods-count">
                Showing {data.foods.length} of {data.total}
              </Text>
              <PressableScale
                onPress={showMore}
                style={[styles.more, { borderColor: accent.accent }]}
                accessibilityRole="button"
                testID="shared-foods-more"
              >
                <Text style={[styles.moreText, { color: accent.ink }]}>Show more</Text>
              </PressableScale>
            </RNView>
          ) : (
            <Text style={[styles.footerText, styles.footer]} testID="shared-foods-end">
              {syncing
                ? 'Checking for more…'
                : data.pulled
                ? data.total === 1
                  ? 'That is the only food shared with you.'
                  : `That is all ${data.total} foods shared with you.`
                : 'That is all this phone has so far. Connect and pull down to check for more.'}
            </Text>
          )
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: vola.bg },
  container: { padding: 16, gap: 12, paddingBottom: 60 },
  loading: { marginTop: 24 },
  error: { color: vola.danger, fontSize: 13 },
  note: { fontSize: 13, color: vola.textMuted, lineHeight: 19, paddingVertical: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: vola.line,
  },
  body: { flex: 1, gap: 2 },
  rowMain: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', color: vola.text },
  mark: {
    fontSize: 10,
    fontWeight: '700',
    color: vola.textMuted,
    borderRadius: 6,
    paddingHorizontal: 5,
    paddingVertical: 1,
    backgroundColor: vola.line,
    overflow: 'hidden',
  },
  macros: { fontSize: 12, lineHeight: 16, color: vola.textMuted },
  from: { fontSize: 12, lineHeight: 16, color: vola.textMuted },
  footer: { alignItems: 'center', gap: 8, paddingVertical: 8, textAlign: 'center' },
  footerText: { fontSize: 12, color: vola.textDim },
  more: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 10 },
  moreText: { fontSize: 14, fontWeight: '700' },
});
