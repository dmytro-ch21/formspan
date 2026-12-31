/**
 * MealCard's one real branch: a populated section states what it ATE, an
 * empty one states what is still AVAILABLE — never a row of zeroes. This is
 * the UI expression of N124/N113's reversal (`docs/decisions/history.md`,
 * 2026-08-31), and `MealCard.tsx`'s own doc comment names the risk of leaving
 * it untested: "a rule in a component is a rule no test can reach."
 *
 * The arithmetic behind `totals`/`available` is already covered in
 * `lib/__tests__/nutrition.test.ts` — this file only asks whether the
 * component picks the right sentence for what it's handed, plus the one
 * genuinely render-only property `ac-verifier` found missing: the food row's
 * amount is unit-aware (#483), not the raw stored label.
 */
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { MealCard } from '../MealCard';
import type { Entry, Macros } from '@/lib/nutrition';
import { collectNodes } from '@/lib/__tests__/support/tree';

jest.mock('@/lib/useUnits', () => ({ useUnits: () => ({ foodUnit: 'g' }) }));

const zeroMacros: Macros = {
  kcal: 0,
  protein_g: 0,
  carb_g: 0,
  fat_g: 0,
  fibre_g: null,
  saturated_fat_g: null,
  sugar_g: null,
  added_sugar_g: null,
  sodium_mg: null,
  cholesterol_mg: null,
};

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    eaten_on: '2026-08-18',
    meal: 'breakfast',
    name: 'Oats',
    servings: 1.5,
    serving_label: '100 g',
    kcal: 145,
    protein_g: 11,
    carb_g: 0,
    fat_g: 11,
    fibre_g: null,
    saturated_fat_g: null,
    sugar_g: null,
    added_sugar_g: null,
    sodium_mg: null,
    cholesterol_mg: null,
    source_food_id: null,
    category: null,
    notes: '',
    // N553 — a default so a test only states the order when order is the point.
    position: 1024,
    ...over,
  };
}

function renderCard(over: Partial<React.ComponentProps<typeof MealCard>> = {}) {
  return render(
    <MealCard
      meal="breakfast"
      label="Breakfast"
      entries={[]}
      totals={zeroMacros}
      available={null}
      addColor="#d3ec52"
      onAdd={() => {}}
      onEntryPress={() => {}}
      onDelete={() => {}}
      testID="meal-breakfast"
      {...over}
    />,
  );
}

describe('populated vs. empty — a different sentence, never the same one at zero', () => {
  it('a populated section states what was eaten, in the header', async () => {
    await renderCard({
      entries: [entry()],
      totals: { ...zeroMacros, kcal: 145, protein_g: 11, carb_g: 0, fat_g: 11 },
    });
    expect(screen.getByText('Breakfast · 1 item · 145 kcal')).toBeTruthy();
    expect(screen.getByTestId('meal-breakfast-macros')).toBeTruthy();
    expect(screen.queryByTestId('meal-breakfast-available')).toBeNull();
  });

  it('an empty section with a target states what is still AVAILABLE, never a zero row', async () => {
    await renderCard({
      entries: [],
      available: { ...zeroMacros, kcal: 938, protein_g: 41, carb_g: 74, fat_g: 16 },
    });
    expect(screen.getByTestId('meal-breakfast-header').props.children).toBe('Breakfast');
    expect(screen.getByText('938 kcal now available')).toBeTruthy();
    expect(screen.queryByText(/^0 kcal/)).toBeNull();
  });

  it('an empty section with NO target shows neither an eaten line nor an available one', async () => {
    await renderCard({ entries: [], available: null });
    expect(screen.queryByTestId('meal-breakfast-macros')).toBeNull();
    expect(screen.queryByTestId('meal-breakfast-available')).toBeNull();
  });
});

/**
 * N484 — the header's entry count. Found from a user report: a collapsed
 * section (the header is the only thing still visible, see "collapsible
 * sections" below) used to state the kcal total and nothing else, so
 * "was this one big thing or four small ones" required expanding every
 * card to answer. `FoodSummaryCard`'s "N items logged · kcal" phrasing is
 * reused rather than invented fresh, so the day-level card and every
 * per-meal card agree on how they count.
 */
describe('the header counts entries — N484', () => {
  it('pluralises for more than one entry', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      totals: { ...zeroMacros, kcal: 290 },
    });
    expect(screen.getByText('Breakfast · 2 items · 290 kcal')).toBeTruthy();
  });

  it('stays singular for exactly one entry', async () => {
    await renderCard({ entries: [entry()], totals: { ...zeroMacros, kcal: 145 } });
    expect(screen.getByText('Breakfast · 1 item · 145 kcal')).toBeTruthy();
  });

  it('an empty section states no count at all — nothing to count yet', async () => {
    await renderCard({ entries: [], available: null });
    expect(screen.queryByText(/item/)).toBeNull();
    expect(screen.getByTestId('meal-breakfast-header').props.children).toBe('Breakfast');
  });

  it('the count stays visible when the section is collapsed — it is the whole point', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      totals: { ...zeroMacros, kcal: 290 },
    });
    await fireEvent.press(screen.getByTestId('meal-breakfast-toggle'));
    expect(screen.getByText('Breakfast · 2 items · 290 kcal')).toBeTruthy();
  });

  /**
   * `accessibilityLabel` on an accessible `Pressable` REPLACES its visible
   * children's text for VoiceOver rather than supplementing it — so adding
   * the count to the on-screen `Text` alone would have widened the existing
   * gap `accessibilityLabel={label}` already left (the kcal total was never
   * announced either; see the toggle's own doc comment for why the label
   * carries no STATE). Sighted-only progress is exactly what this feature
   * exists to fix, so the label has to carry the same content as the text.
   */
  it('announces the count and total to VoiceOver too, not only sighted athletes', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      totals: { ...zeroMacros, kcal: 290 },
    });
    expect(screen.getByTestId('meal-breakfast-toggle').props.accessibilityLabel).toBe(
      'Breakfast, 2 items, 290 calories',
    );
  });

  it('an empty section\'s label stays the bare name — nothing to announce a count of', async () => {
    await renderCard({ entries: [], available: null });
    expect(screen.getByTestId('meal-breakfast-toggle').props.accessibilityLabel).toBe('Breakfast');
  });
});

describe('collapsible sections — N468/#792', () => {
  it('defaults expanded regardless of whether the slot has entries', async () => {
    await renderCard({ entries: [entry()], totals: { ...zeroMacros, kcal: 145 } });
    expect(screen.getByTestId('meal-breakfast-macros')).toBeTruthy();

    await renderCard({ entries: [], available: { ...zeroMacros, kcal: 938 } });
    expect(screen.getByTestId('meal-breakfast-available')).toBeTruthy();
  });

  it('collapsing hides the macro line and the logged rows, without losing or resetting anything', async () => {
    const e = entry();
    await renderCard({
      entries: [e],
      totals: { ...zeroMacros, kcal: 145, protein_g: 11, carb_g: 0, fat_g: 11 },
    });

    // Expanded: the macro row and the logged item are both visible.
    expect(screen.getByTestId('meal-breakfast-macros')).toBeTruthy();
    expect(screen.getByText('Oats')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('meal-breakfast-toggle'));

    // Collapsed: gone from the tree — but the header (which already states
    // the slot's own total) and the Add button both stay reachable.
    expect(screen.queryByTestId('meal-breakfast-macros')).toBeNull();
    expect(screen.queryByText('Oats')).toBeNull();
    expect(screen.getByText('Breakfast · 1 item · 145 kcal')).toBeTruthy();
    expect(screen.getByTestId('food-add-breakfast')).toBeTruthy();

    // Expanding again shows the SAME entry, unaffected by the toggle —
    // collapsing is purely a display state, never a data mutation.
    await fireEvent.press(screen.getByTestId('meal-breakfast-toggle'));
    expect(screen.getByTestId('meal-breakfast-macros')).toBeTruthy();
    expect(screen.getByText('Oats')).toBeTruthy();
  });

  it('reflects its state in accessibility so a collapsed section reads as collapsed', async () => {
    await renderCard({ entries: [entry()] });
    const toggle = screen.getByTestId('meal-breakfast-toggle');
    expect(toggle.props.accessibilityState).toEqual(expect.objectContaining({ expanded: true }));

    await fireEvent.press(toggle);
    expect(toggle.props.accessibilityState).toEqual(expect.objectContaining({ expanded: false }));
  });
});

describe('food row amounts are unit-aware (#483)', () => {
  it('a gram-basis entry converts through the athlete\'s chosen unit', async () => {
    await renderCard({ entries: [entry({ servings: 1.5, serving_label: '100 g' })] });
    expect(screen.getByText('150g')).toBeTruthy();
  });

  it('a non-gram label is shown as logged, not relabelled as a weight', async () => {
    await renderCard({ entries: [entry({ servings: 2, serving_label: '1 Each' })] });
    expect(screen.getByText('2 × 1 Each')).toBeTruthy();
  });
});

/**
 * N115 — combine-select. `MealCard.tsx`'s own doc comment states the scope
 * rule ("select entries IN A SECTION") and the reason `enabled={!selecting}`
 * replaces unmounting `SwipeToDelete` rather than swapping it out; these tests
 * are about what a caller sees, not how the gesture conflict is avoided.
 */
describe('combine-select mode (N115)', () => {
  it('offers "Combine" once a section has two or more entries', async () => {
    await renderCard({ entries: [entry({ id: 'a' }), entry({ id: 'b' })], onStartCombine: () => {} });
    expect(screen.getByTestId('meal-breakfast-combine-start')).toBeTruthy();
  });

  it('does not offer it for a single entry — nothing to combine with', async () => {
    await renderCard({ entries: [entry({ id: 'a' })], onStartCombine: () => {} });
    expect(screen.queryByTestId('meal-breakfast-combine-start')).toBeNull();
  });

  it('does not offer it when the caller has no combine handler at all', async () => {
    await renderCard({ entries: [entry({ id: 'a' }), entry({ id: 'b' })] });
    expect(screen.queryByTestId('meal-breakfast-combine-start')).toBeNull();
  });

  it('tapping "Combine" tells the caller to start selecting', async () => {
    const onStartCombine = jest.fn();
    await renderCard({ entries: [entry({ id: 'a' }), entry({ id: 'b' })], onStartCombine });
    await fireEvent.press(screen.getByTestId('meal-breakfast-combine-start'));
    expect(onStartCombine).toHaveBeenCalledTimes(1);
  });

  it('while selecting, tapping a row toggles selection instead of opening it', async () => {
    const onToggleSelect = jest.fn();
    const onEntryPress = jest.fn();
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      selecting: true,
      selectedIds: new Set(),
      onToggleSelect,
      onEntryPress,
    });
    await fireEvent.press(screen.getByTestId('food-entry-a-select'));
    expect(onToggleSelect).toHaveBeenCalledWith('a');
    expect(onEntryPress).not.toHaveBeenCalled();
  });

  it('marks a selected row as a checked checkbox for assistive tech', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      selecting: true,
      selectedIds: new Set(['a']),
    });
    expect(screen.getByTestId('food-entry-a-select').props.accessibilityRole).toBe('checkbox');
    expect(screen.getByTestId('food-entry-a-select').props.accessibilityState).toEqual({
      checked: true,
    });
    expect(screen.getByTestId('food-entry-b-select').props.accessibilityState).toEqual({
      checked: false,
    });
  });

  it('the confirm button is disabled with fewer than two selected', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' }), entry({ id: 'c' })],
      selecting: true,
      selectedIds: new Set(['a']),
    });
    expect(
      screen.getByTestId('meal-breakfast-combine-confirm').props.accessibilityState.disabled,
    ).toBe(true);
  });

  it('confirming with two or more selected calls back with nothing else required', async () => {
    const onConfirmCombine = jest.fn();
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' }), entry({ id: 'c' })],
      selecting: true,
      selectedIds: new Set(['a', 'b']),
      onConfirmCombine,
    });
    const confirm = screen.getByTestId('meal-breakfast-combine-confirm');
    expect(confirm.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(confirm);
    expect(onConfirmCombine).toHaveBeenCalledTimes(1);
  });

  it('cancelling tells the caller to leave selecting mode', async () => {
    const onCancelCombine = jest.fn();
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      selecting: true,
      selectedIds: new Set(),
      onCancelCombine,
    });
    await fireEvent.press(screen.getByTestId('meal-breakfast-combine-cancel'));
    expect(onCancelCombine).toHaveBeenCalledTimes(1);
  });

  it('hides "Add Food" while selecting — the combine bar replaces it', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      selecting: true,
      selectedIds: new Set(),
    });
    expect(screen.queryByTestId('food-add-breakfast')).toBeNull();
    expect(screen.getByTestId('meal-breakfast-combine-bar')).toBeTruthy();
  });
});

/**
 * N531/#962 — the 3-dot control on every row, and the long-press that lifts
 * one. `MealCard` is a thin renderer here too: it hands each row the
 * caller's `onEntryMenu` and `drag`, and these tests ask only what a caller
 * sees — the drop decision itself is `useEntryDrag.test.ts`.
 */
describe('the per-row 3-dot menu (N531)', () => {
  it('every row gets a labelled control that calls back with its id', async () => {
    const onEntryMenu = jest.fn();
    await renderCard({
      entries: [entry({ id: 'a', name: 'Oats' }), entry({ id: 'b', name: 'Greek yoghurt' })],
      onEntryMenu,
    });
    const more = screen.getByTestId('food-entry-b-more');
    expect(more.props.accessibilityLabel).toBe('More for Greek yoghurt');
    expect(more.props.accessibilityRole).toBe('button');
    await fireEvent.press(more);
    expect(onEntryMenu).toHaveBeenCalledWith('b');
    expect(screen.getByTestId('food-entry-a-more').props.accessibilityLabel).toBe('More for Oats');
  });

  it('renders no control at all without a handler', async () => {
    await renderCard({ entries: [entry({ id: 'a' })] });
    expect(screen.queryByTestId('food-entry-a-more')).toBeNull();
  });

  it('is hidden while selecting — the row is a checkbox then', async () => {
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      onEntryMenu: () => {},
      selecting: true,
      selectedIds: new Set(),
    });
    expect(screen.queryByTestId('food-entry-a-more')).toBeNull();
    expect(screen.getByTestId('food-entry-a-select')).toBeTruthy();
  });

  it('tapping the row still opens the entry — the control is a sibling, not a nested press', async () => {
    const onEntryPress = jest.fn();
    const onEntryMenu = jest.fn();
    await renderCard({ entries: [entry({ id: 'a' })], onEntryPress, onEntryMenu });
    await fireEvent.press(screen.getByTestId('food-entry-a-open'));
    expect(onEntryPress).toHaveBeenCalledWith('a');
    expect(onEntryMenu).not.toHaveBeenCalled();
  });
});

describe('long-press lifts a row for the drag (N531)', () => {
  function dragHandlers(over: Partial<React.ComponentProps<typeof MealCard>['drag']> = {}) {
    return {
      enabled: true,
      activeId: null,
      onEnterEdit: jest.fn(),
      onNudge: jest.fn(),
      onStart: jest.fn(),
      onMove: jest.fn(),
      onEnd: jest.fn(),
      onCancel: jest.fn(),
      ...over,
    };
  }

  it('a long-press tells the coordinator which entry lifted, and from which meal', async () => {
    const drag = dragHandlers();
    await renderCard({ entries: [entry({ id: 'a', meal: 'breakfast' })], drag });
    await fireEvent(screen.getByTestId('food-entry-a-open'), 'longPress');
    expect(drag.onStart).toHaveBeenCalledWith('a', 'breakfast');
  });

  // N553 — the ONE meaning long-press now has. It picks the row up (above)
  // AND puts the meal into edit mode, which is what survives the finger
  // lifting. Both, from one gesture; see `EntryRow`'s doc comment for why
  // that is one meaning rather than two.
  it('a long-press also puts the meal into edit mode', async () => {
    const drag = dragHandlers();
    await renderCard({ entries: [entry({ id: 'a', meal: 'dinner' })], drag, meal: 'dinner' });
    await fireEvent(screen.getByTestId('food-entry-a-open'), 'longPress');
    expect(drag.onEnterEdit).toHaveBeenCalledWith('dinner');
  });

  it('is inert while selecting, even with drag enabled — a checkbox does not lift', async () => {
    const drag = dragHandlers();
    await renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      drag,
      selecting: true,
      selectedIds: new Set(),
    });
    await fireEvent(screen.getByTestId('food-entry-a-select'), 'longPress');
    expect(drag.onStart).not.toHaveBeenCalled();
  });

  it('is inert when the coordinator says disabled', async () => {
    const drag = dragHandlers({ enabled: false });
    await renderCard({ entries: [entry({ id: 'a' })], drag });
    await fireEvent(screen.getByTestId('food-entry-a-open'), 'longPress');
    expect(drag.onStart).not.toHaveBeenCalled();
  });

  it('does nothing without a coordinator at all', async () => {
    const onEntryPress = jest.fn();
    await renderCard({ entries: [entry({ id: 'a' })], onEntryPress });
    await fireEvent(screen.getByTestId('food-entry-a-open'), 'longPress');
    expect(onEntryPress).not.toHaveBeenCalled();
  });

  it('a lift released without moving is cancelled, so the day view can unlock its scroll', async () => {
    const drag = dragHandlers();
    await renderCard({ entries: [entry({ id: 'a' })], drag });
    const row = screen.getByTestId('food-entry-a-open');
    await fireEvent(row, 'pressIn');
    await fireEvent(row, 'longPress');
    await fireEvent(row, 'pressOut');
    expect(drag.onStart).toHaveBeenCalledTimes(1);
    expect(drag.onCancel).toHaveBeenCalledTimes(1);
    expect(drag.onEnd).not.toHaveBeenCalled();
  });

  it('a plain tap released never cancels — nothing was lifted', async () => {
    const drag = dragHandlers();
    await renderCard({ entries: [entry({ id: 'a' })], drag });
    const row = screen.getByTestId('food-entry-a-open');
    await fireEvent(row, 'pressIn');
    await fireEvent(row, 'pressOut');
    expect(drag.onCancel).not.toHaveBeenCalled();
  });

  it('the section under the finger says so to assistive tech', async () => {
    await renderCard({ entries: [entry({ id: 'a' })], isDropTarget: true });
    expect(screen.getByTestId('meal-breakfast').props.accessibilityState).toEqual({ selected: true });
    await renderCard({ entries: [entry({ id: 'b' })], isDropTarget: false, testID: 'meal-lunch' });
    expect(screen.getByTestId('meal-lunch').props.accessibilityState).toBeUndefined();
  });
});

/**
 * N553/#1019 — the row under the finger STAYS MOUNTED for the whole drag,
 * and this block exists because the first draft of the ticket unmounted it.
 *
 * `drag.activeId` is set SYNCHRONOUSLY by the long-press, before the finger
 * has moved: a card that filtered the active row out of its list therefore
 * destroyed, on the very next render, the `EntryRow` instance holding the
 * `PanResponder` that was supposed to track the rest of the gesture — and in
 * edit mode the grip's responder with it. `frontend-reviewer` caught it;
 * nothing in this file could have, because no test here had ever rendered a
 * card with one of its OWN entries lifted. That absence is the gap, so these
 * tests are written against `activeId` rather than against a gesture.
 */
describe('the row under the finger stays mounted (N553)', () => {
  function dragging(activeId: string) {
    return {
      enabled: true,
      activeId,
      onEnterEdit: jest.fn(),
      onNudge: jest.fn(),
      onStart: jest.fn(),
      onMove: jest.fn(),
      onEnd: jest.fn(),
      onCancel: jest.fn(),
    };
  }

  const three = [
    entry({ id: 'a', name: 'Oats' }),
    entry({ id: 'b', name: 'Greek yoghurt' }),
    entry({ id: 'c', name: 'Banana' }),
  ];

  it('the lifted row is still rendered, with its pan handlers still on it', async () => {
    await renderCard({ entries: three, drag: dragging('b') });
    const row = screen.getByTestId('food-entry-b-row');
    // The handlers `EntryRow` spreads onto this view ARE the drag. A row that
    // has been unmounted cannot hold them — which is the bug — and a row
    // rendered without them would be the same bug wearing a mount.
    expect(typeof row.props.onMoveShouldSetResponder).toBe('function');
    expect(typeof row.props.onResponderMove).toBe('function');
    expect(typeof row.props.onResponderRelease).toBe('function');
  });

  it('leaves the other rows exactly where they were', async () => {
    await renderCard({ entries: three, drag: dragging('b') });
    expect(screen.getByTestId('food-entry-a-row')).toBeTruthy();
    expect(screen.getByTestId('food-entry-c-row')).toBeTruthy();
  });

  it('the lifted row is still the interactive one — a press still reaches it', async () => {
    const onEntryPress = jest.fn();
    await renderCard({ entries: three, drag: dragging('b'), onEntryPress });
    await fireEvent.press(screen.getByTestId('food-entry-b-open'));
    expect(onEntryPress).toHaveBeenCalledWith('b');
  });

  it('keeps the lifted row GRIP mounted in edit mode — it owns the touch-down responder', async () => {
    await renderCard({ entries: three, drag: dragging('b'), editing: true });
    const grip = screen.getByTestId('food-entry-b-grip');
    expect(typeof grip.props.onStartShouldSetResponder).toBe('function');
    expect(typeof grip.props.onResponderMove).toBe('function');
  });
});

/**
 * N553/#1019, acceptance criterion 5 — "reachable one-handed: the reorder
 * target must be draggable without a second hand."
 *
 * This is a test about a NUMBER, which is unusual here and is the point. The
 * grip shipped 30 points across while `EntryRow`'s own comments said "44
 * points of grip", and a comment cannot fail: the missing 14 belonged to the
 * row's `Pressable`, so a thumb landing just left of the icon OPENED the
 * entry instead of picking it up. Asserting the arithmetic against the icon's
 * own size is the only form of this that a future padding tweak cannot
 * quietly walk back.
 */
describe('the drag grip is a real 44 × 44 (N553)', () => {
  /** Must match the `size` `EntryRow` passes its grip/more `Icon`. */
  const ICON = 18;
  const APPLE_MINIMUM = 44;

  function editingCard() {
    return renderCard({
      entries: [entry({ id: 'a' }), entry({ id: 'b' })],
      editing: true,
      onEntryMenu: () => {},
      drag: {
        enabled: true,
        activeId: null,
        onEnterEdit: jest.fn(),
        onNudge: jest.fn(),
        onStart: jest.fn(),
        onMove: jest.fn(),
        onEnd: jest.fn(),
        onCancel: jest.fn(),
      },
    });
  }

  it('measures 44 across and 44 down in padding alone', async () => {
    await editingCard();
    const style = StyleSheet.flatten(screen.getByTestId('food-entry-a-grip').props.style) as {
      paddingLeft: number;
      paddingRight: number;
      paddingVertical: number;
    };
    expect(style.paddingLeft + ICON + style.paddingRight).toBe(APPLE_MINIMUM);
    expect(style.paddingVertical * 2 + ICON).toBe(APPLE_MINIMUM);
  });

  it('the 3-dot it replaces reaches the same 44 across, its last 14 from hitSlop', async () => {
    // Not in this ticket's criteria, but it is the same control in the other
    // mode and it was 42 — near-misses are what this block exists to stop
    // being invisible.
    await renderCard({ entries: [entry({ id: 'a' })], onEntryMenu: () => {} });
    const more = screen.getByTestId('food-entry-a-more');
    const style = StyleSheet.flatten(more.props.style) as {
      paddingLeft: number;
      paddingRight: number;
    };
    const slop = more.props.hitSlop as number;
    expect(style.paddingLeft + ICON + style.paddingRight + slop * 2).toBe(APPLE_MINIMUM);
  });
});

/**
 * The gap is the ONLY thing that says where a within-meal drop will put the
 * row, and `dropSlot` counts against the meal WITHOUT the lifted row — so
 * with every row rendered, the card has to translate. These two ask that the
 * translation exists: one gap, in one place, never two.
 */
describe('the drop gap counts slots without the lifted row (N553)', () => {
  const three = [
    entry({ id: 'a', name: 'Oats' }),
    entry({ id: 'b', name: 'Greek yoghurt' }),
    entry({ id: 'c', name: 'Banana' }),
  ];

  function dragCard(activeId: string, dropSlot: number) {
    return renderCard({
      entries: three,
      drag: {
        enabled: true,
        activeId,
        onEnterEdit: jest.fn(),
        onNudge: jest.fn(),
        onStart: jest.fn(),
        onMove: jest.fn(),
        onEnd: jest.fn(),
        onCancel: jest.fn(),
      },
      isDropTarget: true,
      dropSlot,
    });
  }

  /**
   * Every testID in the tree, in render order — the gap and the rows share no
   * parent testID to scope a `within` to, and WHICH row the seam opens above
   * is the whole point of it. `findAll` walks depth-first, so this is document
   * order. Asserting the walk found the rows at all is the apparatus check: an
   * empty list would satisfy a naive "the gap comes first" in silence.
   */
  function testIdOrder(): string[] {
    const root = screen.root;
    if (!root) return [];
    // `root.findAll(predicate)` was react-test-renderer's; RNTL 14's node has
    // no query API at all, so the walk is explicit now.
    return collectNodes(root).
      filter((n) => typeof n.props.testID === 'string').
      map((n) => n.props.testID as string);
  }

  it('opens exactly one gap, immediately above the row the drop would push down', async () => {
    // Lifting the FIRST row leaves [b, c]; slot 1 is "between b and c", which
    // is the seam above c and nowhere else.
    await dragCard('a', 1);
    expect(screen.getAllByTestId('meal-breakfast-drop-gap')).toHaveLength(1);
    const order = testIdOrder();
    expect(order).toContain('food-entry-b-row');
    expect(order).toContain('food-entry-c-row');
    const gap = order.indexOf('meal-breakfast-drop-gap');
    expect(gap).toBeGreaterThan(order.indexOf('food-entry-b-row'));
    expect(gap).toBeLessThan(order.indexOf('food-entry-c-row'));
  });

  /**
   * The indicator must take no room: anything that does moves the lifted row
   * away from the finger holding it.
   */
  it.each([0, 1, 2])('marks slot %i without moving any row', async (slot) => {
    await dragCard('a', slot);
    const line = screen.getByTestId('meal-breakfast-drop-gap');
    expect(StyleSheet.flatten(line.props.style).position).toBe('absolute');
  });

  it('a drop at the END of the meal opens the seam below the last row', async () => {
    // Lifting `a` leaves [b, c], which has two slots — so slot 2 is the end of
    // the meal, and the seam belongs BELOW c. Asserting the position and not
    // merely the count is what makes this fail on an untranslated index, which
    // would put a single seam above c and look identical to a bare count.
    await dragCard('a', 2);
    expect(screen.getAllByTestId('meal-breakfast-drop-gap')).toHaveLength(1);
    const order = testIdOrder();
    expect(order).toContain('food-entry-c-row');
    expect(order.indexOf('meal-breakfast-drop-gap')).toBeGreaterThan(
      order.indexOf('food-entry-c-row'),
    );
  });
});
