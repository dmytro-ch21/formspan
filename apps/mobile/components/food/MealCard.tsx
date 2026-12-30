/**
 * One meal section, as a card — N124/N113, rebuilt to the reference
 * (`IMG_5681`) with VOLA's own visual language rather than its orange accent.
 *
 * ## A thin renderer, on purpose
 *
 * Every figure this component prints is passed in already computed.
 * `nutrition.ts`'s own doc comment on the arithmetic it replaces states the
 * rule this follows: "a rule in a component is a rule no test can reach — the
 * first version of it was in `food.tsx` and its 'tests' asserted on
 * hand-written literals instead, so deleting the function left them all
 * green." `totals` comes from {@link bySlot}; `available` from
 * `mealAvailableForDay` — both in `lib/nutrition.ts`, both tested there. This
 * file owns layout and nothing else.
 *
 * ## Populated vs. empty is a DIFFERENT SENTENCE, not the same one at zero
 *
 * A populated section states what was EATEN in it: "145 kcal · 11g protein ·
 * 0g carbs · 11g fat". An empty one states what is still AVAILABLE for it —
 * "938 kcal available · 41g protein · 74g carbs · 16g fat" — never a row of
 * zeroes, which N113's own AC calls out by name: "a zero reads as an
 * achievement, and this project does not present absence as an answer."
 * `available` is null with no target, in which case an empty section shows
 * nothing beneath its header — the same refusal `remaining()` makes one level
 * up, rather than a line built from half an answer.
 *
 * ## The glyph
 *
 * `glyphFor` (N58/#375) — category-derived, never keyword-matched from the
 * name, degrading to a neutral plate for a category this build does not
 * recognise OR an entry with no category to give it. See `Entry.category`'s
 * own doc comment for why null is the ordinary case today.
 *
 * ## The macro dots
 *
 * Small, and deliberately not a bar or a ring per meal — `nutrition-design.md`
 * §5's "dashboard graveyard" objection is to a STACK of those, and four cards
 * each carrying one would be exactly that. `macroColor()` from `macroModel.ts`
 * is the ONE existing site in this app that colours a macro (Goals'
 * `MacroDonut`) — reused here rather than `macroColors` directly, because
 * `macroColor()` is the monochrome-aware wrapper and reaching past it is what
 * breaks that accessibility mode for whichever screen does it.
 *
 * ## Combine-select mode (N115)
 *
 * "Combine" appears in the header once a section has two or more rows — tapping
 * it turns every row in THIS card into a checkbox, via `selecting`. Scoped to
 * one card on purpose: the ticket's own words are "select entries IN A SECTION",
 * and a shake is milk + protein + berries + ice cream from ONE sitting, never a
 * breakfast item merged with a dinner one. `food.tsx` owns which meal is
 * currently selecting (there is only ever one) and passes it down; this
 * component owns nothing about *why* a row is selectable, only how it looks
 * once it is. `enabled={!selecting}` on `SwipeToDelete` is what stops a swipe
 * gesture fighting a tap-to-select gesture on the same row, rather than
 * unmounting it — unmounting would drop its open/closed animation state on
 * every mode change, which is the same "component instance outlives what it is
 * showing" trap `closeOn` already exists to avoid one level up.
 *
 * ## Collapsible — N468/#792
 *
 * **Default is EXPANDED, always, regardless of whether the slot has anything
 * logged.** The tempting default — collapse an empty slot, since there is
 * nothing in it yet — was rejected: the populated-vs-available sentence this
 * component exists to draw (see the section above) is exactly the kind of
 * fact N113 fought to make unconditionally visible, and hiding it behind a
 * default nobody chose would reintroduce "absence reads as an answer" one
 * level up, wearing a collapse instead of a zero. So every section opens the
 * same way every time, and an athlete who wants to declutter collapses it
 * themselves — a state this component owns locally (`useState`, not a prop),
 * which is also why `food.tsx` keys each card on the DAY as well as the
 * slot: switching days remounts the card, so yesterday's manual collapse
 * does not carry over as today's default.
 *
 * Collapsing hides the macro/available line and the logged rows — the two
 * things that actually cost vertical space. The header (which already states
 * the slot's own total once it has entries) and the "Add Food" button both
 * stay visible either way: collapsing is for re-reading a section that is
 * already logged, not for making the one thing an athlete does most (adding
 * food) cost an extra tap first.
 *
 * **Collapsing and combine-select compose, not collide.** The Combine link is
 * only offered while a section is expanded — starting a selection on rows you
 * cannot see makes no sense — and once `selecting` is true this component
 * forces itself open (`effectiveExpanded = selecting || expanded`) and the
 * header's own toggle stops responding, so a section mid-selection cannot be
 * collapsed out from under it by a stray tap on its own header.
 *
 * ## Per-row menu and drag — N531/#962
 *
 * Each row is an `EntryRow` now (its own file, because a draggable row needs
 * hooks of its own and this component maps over entries). `onEntryMenu` puts
 * the 3-dot control on every row; `drag` hands each row the day view's drag
 * coordinator (`useEntryDrag`). This card's part in a drag is small and
 * visual: `containerRef` lets the day view measure where this section is,
 * `isDropTarget` draws the accent border while a lifted row is over it, and
 * a card whose own row is lifted paints over the cards after it (`cardLifted`)
 * so the row is not hidden under the next section as it crosses in.
 *
 * Both are inert while `selecting` — the row is a checkbox then, and neither
 * an overflow menu nor a lift belongs on a checkbox. `EntryRow` enforces it;
 * this card only passes `selecting` down.
 */

import { useState, type Ref } from 'react';
import { StyleSheet, View as RNView, type ViewStyle } from 'react-native';

import { Text } from '@/components/Themed';
import { SwipeToDelete } from '@/components/SwipeToDelete';
import { EntryRow, type EntryDragHandlers } from '@/components/food/EntryRow';
import { Icon } from '@/components/ui/Icon';
import { vola } from '@/constants/Colors';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
import type { ViewInstance } from '@/lib/hostRefs';
import { macroColor } from '@/lib/macroModel';
import { fmtAmount, type Entry, type Macros, type Meal } from '@/lib/nutrition';
import { useUnits } from '@/lib/useUnits';
import { PressableScale } from '@/components/ui/PressableScale';

/**
 * The three-macro-dot line — shared with {@link FoodSummaryCard}, which
 * states the SAME three macros for the whole day rather than one slot. Kept
 * as one function so the two never drift into different wording or colours
 * for the same three macros on the same screen.
 */
export function macroLine(protein: number, carb: number, fat: number): { key: string; colour: string; text: string }[] {
  return [
    { key: 'protein', colour: macroColor('protein'), text: `${fmtAmount(protein)}g protein` },
    { key: 'carbs', colour: macroColor('carbs'), text: `${fmtAmount(carb)}g carbs` },
    { key: 'fat', colour: macroColor('fat'), text: `${fmtAmount(fat)}g fat` },
  ];
}

export function MealCard({
  meal,
  label,
  entries,
  totals,
  available,
  addColor,
  onAdd,
  onEntryPress,
  onDelete,
  selecting = false,
  selectedIds,
  onToggleSelect,
  onStartCombine,
  onCancelCombine,
  onConfirmCombine,
  onEntryMenu,
  drag,
  containerRef,
  isDropTarget = false,
  editing = false,
  onDoneEditing,
  dropSlot = null,
  rowRef,
  testID,
}: {
  meal: Meal;
  /** "Breakfast", "Lunch", … — see `MEAL_LABELS` in `food.tsx`. */
  label: string;
  entries: Entry[];
  /** This slot's OWN totals — from {@link bySlot}, derived from `entries`. */
  totals: Macros;
  /** What is still available for this slot, or null with no target. */
  available: Macros | null;
  /** The athlete's accent colour — matches the "Add" affordance every other
   *  actionable control on this screen already uses (`TargetRow`, the old
   *  per-slot "Add" button this replaces). */
  addColor: string;
  onAdd: () => void;
  onEntryPress: (id: string) => void;
  onDelete: (id: string) => void;
  /**
   * N115 — whether THIS card is the one currently combining. `food.tsx` keeps
   * one `{ meal, selected }` slot for the whole day, so at most one card is
   * ever `selecting` at a time. The five combine props default to
   * undefined/no-op-shaped so every existing caller (and every test written
   * before N115) keeps compiling and rendering exactly as before.
   */
  selecting?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  onStartCombine?: () => void;
  onCancelCombine?: () => void;
  onConfirmCombine?: () => void;
  /** N531 — the 3-dot menu on every row. No control is rendered without it. */
  onEntryMenu?: (id: string) => void;
  /** N531 — the day view's drag coordinator. Rows do not lift without it. */
  drag?: EntryDragHandlers;
  /** N531 — so the day view can `measureInWindow` this section at drag start. */
  containerRef?: Ref<ViewInstance>;
  /** N531 — a lifted row is over this section right now. */
  isDropTarget?: boolean;
  /**
   * N553 — this meal is in edit mode: every row shows a grip, and the header
   * offers Done. Entered by a long-press on any of its rows, so it is a state
   * the athlete put THIS CARD into rather than a mode the screen is in.
   */
  editing?: boolean;
  /** N553 — leave edit mode. Rendered as "Done" where "Combine" sits. */
  onDoneEditing?: () => void;
  /**
   * N553 — the slot a lifted row would land in, or null. Only meaningful
   * while `isDropTarget`; drives the gap that opens under the finger, which is
   * the ONLY thing that says where a within-meal drop will put the row. A card
   * highlight cannot say that, and "the move looked like it did nothing" is
   * precisely the report this ticket came from.
   */
  dropSlot?: number | null;
  /** N553 — one row's window frame, so the day view can find the slot. */
  rowRef?: (id: string, view: ViewInstance | null) => void;
  testID?: string;
}) {
  const hasEntries = entries.length > 0;
  // N484 — the header is the one thing still visible when a section is
  // COLLAPSED (see the "Collapsible" doc section above), and it used to say
  // only the kcal total. An athlete scanning collapsed sections had no way
  // to tell "one big thing" from "several small ones" without expanding
  // every card — the count closes that, in the same "N item(s)" phrasing
  // `FoodSummaryCard` already uses for the day total, so the two never read
  // as two different vocabularies for the same fact at two scopes.
  const itemWord = entries.length === 1 ? 'item' : 'items';
  const { foodUnit } = useUnits();
  const accent = useAccent();
  const selectedCount = selectedIds?.size ?? 0;
  // Local, not derived from props — see the doc comment above for why the
  // default is unconditionally expanded, and why `food.tsx` keys this card on
  // the day so a manual collapse does not survive a day switch.
  const [expanded, setExpanded] = useState(true);
  // Selecting forces the section open — collapsing away rows the athlete is
  // mid-selection on is confusing, and the Combine link itself is only ever
  // offered while expanded (below), so this mainly guards the header's own
  // toggle from closing a section combine-select is already using.
  const effectiveExpanded = selecting || expanded;

  // A card carrying the lifted row paints over its later siblings; zIndex is
  // per-parent, so `EntryRow`'s own `lifted` style alone would still leave
  // the row under the NEXT card once it crossed into it.
  const carriesLifted = !!drag?.activeId && entries.some((e) => e.id === drag.activeId);
  // N553 — EVERY row stays MOUNTED for the whole drag, the dragged one
  // included, and that is load-bearing rather than a preference.
  //
  // A draft of this ticket filtered the dragged row out of the list this card
  // renders, to express "a row being dragged should not also sit in the list
  // it is being dragged through". **frontend-reviewer caught it as blocking,
  // and it was a regression against N531's cross-meal drag as well as a break
  // in this ticket's own reorder.** `drag.activeId` is set SYNCHRONOUSLY by
  // `EntryRow`'s `onLongPress`, before the finger has moved a pixel — so the
  // very next render removed the row under the finger, React unmounted its
  // `SwipeToDelete`/`EntryRow` subtree, and that `EntryRow` instance is the
  // one holding the live `PanResponder` (and, in edit mode, the grip's) that
  // has to track the rest of the gesture. Unmounting a native view that holds
  // an active touch responder terminates or corrupts the gesture: the drag
  // died at the moment it began.
  //
  // The hole in the list that filter was reaching for is already there for
  // free, and always was: `EntryRow` translates the lifted row by the finger's
  // `dy`, and a transform does not occupy layout — so the row's own slot
  // empties visually while the row itself follows the finger, over its
  // siblings (`lifted`) and over the next card (`cardLifted`). That is exactly
  // how N531's drag has read since it shipped, and the accent `dropGap` below
  // is what says where the row will LAND.
  const activeId = drag?.activeId ?? null;
  const draggedAt = activeId === null ? -1 : entries.findIndex((e) => e.id === activeId);
  // `dropSlot` counts against this meal WITHOUT the dragged row — that is what
  // an insertion index means, and what `slotFor` returns and `plan` takes. So
  // rendering every row needs the translation: each row carries the index it
  // holds in THAT list, and the dragged row holds none of them, which is what
  // null says here.
  const rows = entries.map((e, i) => ({
    entry: e,
    slot: i === draggedAt ? null : draggedAt >= 0 && i > draggedAt ? i - 1 : i,
  }));
  const slotCount = draggedAt >= 0 ? entries.length - 1 : entries.length;

  // ABSOLUTE, and that is the point. An indicator that takes layout space moves
  // every row below it, the lifted one included: its `translateY` is measured
  // from where it sits, so it jumped away from the finger each time the
  // indicator appeared above it, and the frames measured at pickup went stale.
  const dropLine = (place: ViewStyle) => (
    <RNView
      pointerEvents="none"
      style={[styles.dropLine, place, { backgroundColor: addColor }]}
      testID={testID ? `${testID}-drop-gap` : undefined}
    />
  );

  return (
    <RNView
      ref={containerRef}
      style={[
        styles.card,
        carriesLifted && styles.cardLifted,
        isDropTarget && { borderColor: addColor },
      ]}
      testID={testID}
      accessibilityState={isDropTarget ? { selected: true } : undefined}
    >
      <RNView style={styles.headerRow}>
        <PressableScale
          style={styles.headerToggle}
          onPress={() => {
            if (!selecting) setExpanded((e) => !e);
          }}
          accessibilityRole="button"
          // The STATE is carried by `accessibilityState` alone, below — not
          // duplicated in the label too. **frontend-reviewer, N468 review**:
          // a label reading "Breakfast, expanded" next to
          // `accessibilityState={{ expanded }}` had VoiceOver announcing the
          // same fact twice on one control (this app's own `TrackerCard`
          // states the identical rule for its glyph's `checked` state — "the
          // LABEL is what carries the state" was true there because iOS
          // ignores `checked` on a plain button role; a toggle role like this
          // one, which iOS DOES read `expanded` from, is the one case where
          // the state prop is the single source and the label must not repeat
          // it).
          //
          // The CONTENT, unlike the state, is not free — `accessibilityLabel`
          // on an accessible Pressable REPLACES its children's visible text
          // for VoiceOver rather than supplementing it, so the on-screen
          // header `Text` below is invisible to a screen reader unless the
          // label restates it. **frontend-reviewer, N484**: this already cost
          // the kcal total before this ticket; adding the entry count to the
          // visible text without also adding it here would have widened that
          // gap rather than closed it, on the exact feature this ticket
          // exists to make reachable without expanding a card.
          accessibilityLabel={
            hasEntries
              ? `${label}, ${entries.length} ${itemWord}, ${fmtAmount(totals.kcal)} calories`
              : label
          }
          accessibilityHint="Toggles whether this meal's items are shown"
          accessibilityState={{ expanded: effectiveExpanded }}
          testID={testID ? `${testID}-toggle` : undefined}
        >
          <Text style={styles.header} testID={testID ? `${testID}-header` : undefined}>
            {hasEntries
              ? `${label} · ${entries.length} ${itemWord} · ${fmtAmount(totals.kcal)} kcal`
              : label}
          </Text>
          <Icon name={effectiveExpanded ? 'chevron-down' : 'chevron'} size={13} color={vola.textDim} />
        </PressableScale>
        {/* N553 — the way OUT of edit mode, in the slot Combine occupies, and
            never both at once: a card in edit mode is not a card you start a
            selection from. A visible exit is not optional — edit mode is
            entered by a gesture, and a mode with no stated way out is one the
            athlete escapes by leaving the screen. */}
        {editing && onDoneEditing ? (
          <PressableScale
            onPress={onDoneEditing}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={`Done reordering ${label}`}
            testID={testID ? `${testID}-reorder-done` : undefined}
          >
            <Text style={[styles.combineLink, { color: addColor }]}>Done</Text>
          </PressableScale>
        ) : null}
        {/* Two or more rows only — combining one thing with nothing is not a
            meal, it is the entry that is already there. Offered only while
            expanded: starting a selection on rows the section is currently
            hiding makes no sense. */}
        {effectiveExpanded && !selecting && !editing && entries.length >= 2 && onStartCombine ? (
          <PressableScale
            onPress={onStartCombine}
            accessibilityRole="button"
            accessibilityLabel={`Combine entries in ${label}`}
            testID={testID ? `${testID}-combine-start` : undefined}
          >
            <Text style={[styles.combineLink, { color: addColor }]}>Combine</Text>
          </PressableScale>
        ) : null}
      </RNView>

      {effectiveExpanded && (
        <>
          {hasEntries ? (
            <RNView style={styles.macroRow} testID={testID ? `${testID}-macros` : undefined}>
              {macroLine(totals.protein_g, totals.carb_g, totals.fat_g).map((m) => (
                <RNView key={m.key} style={styles.macroCell}>
                  <RNView style={[styles.dot, { backgroundColor: m.colour }]} />
                  <Text style={styles.macroText}>{m.text}</Text>
                </RNView>
              ))}
            </RNView>
          ) : (
            available && (
              <RNView style={styles.availableBlock} testID={testID ? `${testID}-available` : undefined}>
                <Text style={styles.availableKcal}>{fmtAmount(available.kcal)} kcal now available</Text>
                <RNView style={[styles.macroRow, styles.availableMacroRow]}>
                  {macroLine(available.protein_g, available.carb_g, available.fat_g).map((m) => (
                    <RNView key={m.key} style={styles.macroCell}>
                      <RNView style={[styles.dot, { backgroundColor: m.colour }]} />
                      <Text style={styles.macroText}>{m.text}</Text>
                    </RNView>
                  ))}
                </RNView>
              </RNView>
            )
          )}

          {/* N553 — the rows, with a line at the slot a lifted row would land
              in. Every row is drawn, the lifted one included (see the `rows`
              comment above — unmounting it kills the gesture it is holding);
              `slot` is that row's index in the list WITHOUT the lifted row,
              which is the coordinate `dropSlot` speaks in. */}
          {rows.map(({ entry: e, slot }) => (
            // The lifted row's wrapper is raised too: `zIndex` orders siblings,
            // and these wrappers are the siblings.
            <RNView key={e.id} style={e.id === activeId ? styles.liftedSlot : undefined}>
              {isDropTarget && slot !== null && dropSlot === slot ? dropLine(styles.lineAbove) : null}
              {/* `collapsable={false}` or this wrapper is optimised away on
                  Android and the ref measures nothing — the same reason the
                  card's own container keeps one. */}
              <RNView ref={rowRef ? (v) => rowRef(e.id, v) : undefined} collapsable={false}>
                <SwipeToDelete
                  onDelete={() => onDelete(e.id)}
                  accessibilityLabel={e.name}
                  // Off in edit mode, exactly as it is off while selecting and
                  // for the identical reason: a gesture that is not offered
                  // cannot fight the one that is, and a horizontal swipe on a
                  // row the athlete is dragging vertically is a delete they
                  // did not ask for.
                  enabled={!selecting && !editing}
                  closeOn={entries.length}
                  testID={`food-entry-${e.id}`}
                >
                  <EntryRow
                    entry={e}
                    selecting={selecting}
                    editing={editing}
                    isSelected={selecting && !!selectedIds?.has(e.id)}
                    addColor={addColor}
                    checkColor={accent.on}
                    foodUnit={foodUnit}
                    onPress={() => (selecting ? onToggleSelect?.(e.id) : onEntryPress(e.id))}
                    onMenu={onEntryMenu ? () => onEntryMenu(e.id) : undefined}
                    drag={drag}
                  />
                </SwipeToDelete>
              </RNView>
              {/* One past the last row: the end of the meal. */}
              {isDropTarget && dropSlot !== null && dropSlot >= slotCount && slot === slotCount - 1
                ? dropLine(styles.lineBelow)
                : null}
            </RNView>
          ))}
          {/* A meal with no other row to hang the line on. */}
          {isDropTarget && dropSlot !== null && slotCount === 0 ? dropLine(styles.lineInCard) : null}
        </>
      )}

      {selecting ? (
        <RNView style={styles.combineBar} testID={testID ? `${testID}-combine-bar` : undefined}>
          <PressableScale
            onPress={onCancelCombine}
            style={styles.combineCancel}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Cancel combining"
            testID={testID ? `${testID}-combine-cancel` : undefined}
          >
            <Text style={styles.combineCancelText}>Cancel</Text>
          </PressableScale>
          <PressableScale
            onPress={onConfirmCombine}
            disabled={selectedCount < 2}
            accessibilityRole="button"
            accessibilityState={{ disabled: selectedCount < 2 }}
            accessibilityLabel={
              selectedCount < 2
                ? 'Combine into a meal — select at least two entries first'
                : `Combine ${selectedCount} entries into a meal`
            }
            style={[
              styles.combineConfirm,
              { backgroundColor: addColor },
              selectedCount < 2 && styles.combineConfirmOff,
            ]}
            testID={testID ? `${testID}-combine-confirm` : undefined}
          >
            <Text style={[styles.combineConfirmText, { color: accent.on }]}>
              {selectedCount < 2 ? 'Combine into a meal' : `Combine ${selectedCount} into a meal`}
            </Text>
          </PressableScale>
        </RNView>
      ) : (
        <PressableScale
          style={styles.add}
          onPress={onAdd}
          accessibilityRole="button"
          accessibilityLabel={`Add food to ${label}`}
          testID={`food-add-${meal}`}
        >
          <Icon name="plus" size={13} color={addColor} />
          <Text style={[styles.addText, { color: addColor }]}>Add Food</Text>
        </PressableScale>
      )}
    </RNView>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderColor: vola.line,
    borderRadius: Radius.card,
    backgroundColor: vola.surface,
    padding: Spacing.cardPadding,
    gap: Spacing.smPlus,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  headerToggle: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, flex: 1 },
  header: { ...Typography.emphasis, fontWeight: '700' },
  combineLink: { ...Typography.meta, fontWeight: '600' },
  // N484 — the empty (`available`) branch's `availableKcal` + `macroRow`
  // used to fight `card`'s own `gap: 10` with negative margins tuned to
  // pull them close under the header, but the RNView wrapping the two of
  // them had no gap of its own — so the negatives landed on top of a
  // default-zero gap between THEM, not just the header, and the kcal line
  // and macro dots visibly crowded each other rather than reading as one
  // grouped unit. `availableBlock`'s own small positive gap replaces both:
  // still tighter than `card`'s outer rhythm (they belong together), but
  // never overlapping.
  availableBlock: { gap: Spacing.xs },
  availableKcal: { ...Typography.meta, color: vola.textMuted, fontWeight: '600' },
  // Used both by the populated branch directly (where its own `marginTop`
  // nudges it slightly closer to the header above) and, via
  // `availableMacroRow`, by the empty branch inside `availableBlock` —
  // where that same nudge would double up on `availableBlock`'s own gap.
  macroRow: { flexDirection: 'row', gap: Spacing.cardPadding, marginTop: -2 },
  availableMacroRow: { marginTop: 0 },
  macroCell: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  macroText: { ...Typography.caption, color: vola.textMuted, fontWeight: '400' },

  // The row's own styles moved to `EntryRow.tsx` with the row (N531).
  cardLifted: { zIndex: 10, elevation: 10 },
  // N553 — where the lifted row will land. A 2pt rule in the athlete's accent,
  // the colour every "this is the action" affordance on this screen already
  // uses, sized so it reads as a seam opening rather than as a row of its own.
  dropLine: { position: 'absolute', left: 0, right: 0, height: 4, borderRadius: 2, zIndex: 1 },
  // Centred in the card's own gap between rows.
  lineAbove: { top: -(Spacing.smPlus / 2 + 2) },
  lineBelow: { bottom: -(Spacing.smPlus / 2 + 2) },
  lineInCard: { left: Spacing.cardPadding, right: Spacing.cardPadding, bottom: Spacing.xxs },
  liftedSlot: { zIndex: 10, elevation: 10 },

  add: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: Spacing.xsPlus,
    paddingVertical: Spacing.xsPlus,
  },
  addText: { ...Typography.meta, color: vola.textMuted, fontWeight: '600' },

  combineBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.smPlus,
    paddingTop: Spacing.xxs,
  },
  combineCancel: { paddingVertical: Spacing.smPlus, paddingHorizontal: Spacing.xs },
  combineCancelText: { ...Typography.meta, color: vola.textMuted, fontWeight: '600' },
  combineConfirm: { flex: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  combineConfirmOff: { opacity: 0.4 },
  combineConfirmText: { ...Typography.meta, fontWeight: '700' },
});
