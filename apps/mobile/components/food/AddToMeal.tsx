import { useAuth } from '@clerk/clerk-expo';
import { useState } from 'react';
import { AccessibilityInfo, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PressableScale } from '@/components/ui/PressableScale';
import { vola } from '@/constants/Colors';
import { useAccent } from '@/lib/AccentProvider';
import { logFood } from '@/lib/foodLog';
import { MODAL_ORIENTATIONS } from '@/lib/modalOrientations';
import { MEALS, scale, slotForClock, todayString, type Food, type Meal } from '@/lib/nutrition';
import { request } from '@/lib/sync';

const STEP = 0.5;

function mealLabel(m: Meal): string {
  return m === 'snack' ? 'Snacks' : m[0].toUpperCase() + m.slice(1);
}

const count = (n: number) => `${n} ${n === 1 ? 'portion' : 'portions'}`;

/**
 * "Add" on a saved or shared food: which meal today, how many portions.
 *
 * These lists could only open an editor, so a food somebody sent could not be
 * put into a meal from where it was being looked at.
 */
export function AddToMeal({
  food,
  label = '+ Add',
  wide = false,
  testID,
}: {
  food: Food;
  label?: string;
  wide?: boolean;
  testID?: string;
}) {
  const { userId } = useAuth();
  const accent = useAccent();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const [meal, setMeal] = useState<Meal>('breakfast');
  const [portions, setPortions] = useState(1);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<Meal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = () => {
    // Read when opened, not when the list first drew.
    setMeal(slotForClock(new Date()));
    setPortions(1);
    setError(null);
    setOpen(true);
  };

  const step = (by: number) => {
    const next = Math.max(STEP, portions + by);
    setPortions(next);
    AccessibilityInfo.announceForAccessibility(count(next));
  };

  const add = async () => {
    if (!userId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await logFood(userId, {
        eaten_on: todayString(),
        meal,
        name: food.name,
        servings: portions,
        serving_label: food.serving_label,
        ...scale(food, portions),
        source_food_id: food.id,
      });
      request('food logged');
      setAdded(meal);
      setOpen(false);
      AccessibilityInfo.announceForAccessibility(`${food.name} added to ${mealLabel(meal)} today`);
    } catch {
      setError('That could not be added. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const macros = scale(food, portions);
  return (
    <>
      <PressableScale
        onPress={start}
        style={[styles.open, wide && styles.wide, { borderColor: accent.accent }]}
        accessibilityRole="button"
        accessibilityLabel={`Add ${food.name} to a meal${
          added ? `. Added to ${mealLabel(added)}` : ''
        }`}
        testID={testID}
      >
        <Text style={[styles.openText, { color: accent.ink }]}>
          {added ? `✓ ${mealLabel(added)}` : label}
        </Text>
      </PressableScale>

      {open && (
        <Modal supportedOrientations={MODAL_ORIENTATIONS}
          visible
          transparent
          onRequestClose={() => setOpen(false)}
        >
          <View style={styles.scrim}>
            <ScrollView
              style={styles.sheet}
              contentContainerStyle={[
                styles.body,
                {
                  // Clear of the notch or camera in landscape, and the home bar.
                  paddingLeft: 20 + insets.left,
                  paddingRight: 20 + insets.right,
                  paddingBottom: 20 + Math.max(insets.bottom, 16),
                },
              ]}
              accessibilityViewIsModal
              onAccessibilityEscape={() => setOpen(false)}
            >
              <Text style={styles.name} accessibilityRole="header">
                {food.name}
              </Text>

              <View style={styles.portions}>
                <PressableScale
                  onPress={() => step(-STEP)}
                  style={styles.step}
                  accessibilityRole="button"
                  accessibilityLabel="Fewer portions"
                  testID="add-to-meal-less"
                >
                  <Text style={styles.stepText}>−</Text>
                </PressableScale>
                <View style={styles.count}>
                  <Text style={styles.countText}>
                    {count(portions)}
                  </Text>
                  {food.serving_label ? (
                    <Text style={styles.muted}>1 portion = {food.serving_label}</Text>
                  ) : null}
                </View>
                <PressableScale
                  onPress={() => step(STEP)}
                  style={styles.step}
                  accessibilityRole="button"
                  accessibilityLabel="More portions"
                  testID="add-to-meal-more"
                >
                  <Text style={styles.stepText}>+</Text>
                </PressableScale>
              </View>

              <Text style={styles.kcal}>
                {Math.round(macros.kcal)} kcal · {Math.round(macros.protein_g)} g protein ·{' '}
                {Math.round(macros.carb_g)} g carbs · {Math.round(macros.fat_g)} g fat
              </Text>

              <View style={styles.meals}>
                {MEALS.map((m) => {
                  const on = m === meal;
                  return (
                    <PressableScale
                      key={m}
                      onPress={() => setMeal(m)}
                      style={[styles.meal, on && { backgroundColor: accent.accent }]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={mealLabel(m)}
                      testID={`add-to-meal-${m}`}
                    >
                      <Text style={[styles.mealText, on && { color: accent.on }]}>
                        {mealLabel(m)}
                      </Text>
                    </PressableScale>
                  );
                })}
              </View>

              {error ? (
                <Text style={styles.error} accessibilityLiveRegion="polite">
                  {error}
                </Text>
              ) : null}

              <PressableScale
                onPress={() => void add()}
                disabled={busy}
                style={[styles.confirm, { backgroundColor: accent.accent }]}
                accessibilityRole="button"
                accessibilityState={{ disabled: busy }}
                accessibilityLabel={`Add ${count(portions)} to ${mealLabel(meal)} today`}
                testID="add-to-meal-confirm"
              >
                <Text style={[styles.confirmText, { color: accent.on }]}>
                  Add to {mealLabel(meal)} today
                </Text>
              </PressableScale>
              <PressableScale
                onPress={() => setOpen(false)}
                style={styles.cancel}
                accessibilityRole="button"
                testID="add-to-meal-cancel"
              >
                <Text style={styles.muted}>Cancel</Text>
              </PressableScale>
            </ScrollView>
          </View>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  open: {
    minHeight: 36,
    minWidth: 64,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wide: { minHeight: 48, alignSelf: 'stretch' },
  openText: { fontSize: 13, fontWeight: '700' },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: {
    flexGrow: 0,
    maxHeight: '90%',
    backgroundColor: vola.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  body: { padding: 20, gap: 14 },
  name: { fontSize: 18, fontWeight: '700', color: vola.text },
  portions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  step: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: vola.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { fontSize: 22, color: vola.text },
  count: { flex: 1, alignItems: 'center', gap: 2 },
  countText: { fontSize: 17, fontWeight: '700', color: vola.text },
  kcal: { fontSize: 13, color: vola.textMuted, textAlign: 'center' },
  meals: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  meal: {
    flexGrow: 1,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: vola.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mealText: { fontSize: 14, fontWeight: '600', color: vola.text },
  confirm: { minHeight: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  confirmText: { fontSize: 16, fontWeight: '700' },
  cancel: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  muted: { fontSize: 12, color: vola.textMuted },
  error: { fontSize: 13, color: vola.danger },
});
