/**
 * Log something.
 *
 * ## The two-tap repeat
 *
 * The sheet opens with the KEYBOARD DOWN and NOTHING FOCUSED, showing recents
 * ranked for this slot and read straight from SQLite. Tap a row, it is logged.
 * That is the whole interaction for the common case, and it is why the ranking
 * lives in `rankRecents` rather than being "most recent first" — porridge
 * should top breakfast and not appear at dinner.
 *
 * Auto-focusing the search field would replace two taps with a keyboard, a
 * scroll and a decision, on a screen an athlete opens six times a day.
 *
 * ## The escape row
 *
 * Typing something with no match offers `Add "chicken thigh"` as the last row,
 * prefilled.
 *
 * ## Two sources, kept apart on purpose
 *
 * The box searches the athlete's own saved foods AND the shared catalog N42
 * shipped. Until N51 it searched only the first, so a fresh account got nothing
 * from every query and the screen read as broken — reported from a real phone,
 * which is the only place it could be found, since nobody with a populated
 * saved list ever sees it.
 *
 * They render as two sections rather than one list. A saved food is the
 * athlete's own, carries their serving size, and records provenance when
 * logged; a catalog row is reference data whose id belongs to a different id
 * space and must NOT be written to `source_food_id`. Merging them would hide
 * which of the two a tap is about to log.
 *
 * ## An empty result says which kind of empty it is
 *
 * "Nothing saved by that name" is a claim about the athlete's list. "We do not
 * have that food" is a claim about the catalog, and only the server's
 * `no_match` outcome licenses it — not `query_unusable`, not `catalog_empty`
 * (which is a deploy that never seeded, i.e. our failure), not
 * `market_not_covered`, and emphatically not a failed request. See
 * `emptySearchMessage`.
 */

import { useAuth } from '@clerk/clerk-expo';
import { randomUUID } from 'expo-crypto';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import {
  KeyboardAwareFooter,
  KeyboardAwareScreen,
  KeyboardAwareScrollView,
} from '@/components/KeyboardAwareScroll';
import { NutritionPanel } from '@/components/food/NutritionPanel';
import { Text } from '@/components/Themed';
import { Icon } from '@/components/ui/Icon';
import { SectionHeader } from '@/components/ui/Section';
import { vola } from '@/constants/Colors';
import { useAccent } from '@/lib/AccentProvider';
import {
  emptySearchMessage,
  searchCatalog,
  type CatalogFood,
  type CatalogSearch,
  fetchCatalogFood,
} from '@/lib/catalogApi';
import { FoodQuantity } from '@/components/FoodQuantity';
import { CatalogCard, spokenName } from '@/components/food/CatalogCard';
import { localFoods, logFood, recentsFor, saveFoodLocally, type FoodDraft } from '@/lib/foodLog';
import { macrosForGrams, servingBasisGrams, servingsForGrams } from '@/lib/foodQuantity';
import {
  MEALS,
  atwater,
  kcalLooksOff,
  rankRecents,
  scale,
  slotForClock,
  todayString,
  type Food,
  type Macros,
  type Meal,
} from '@/lib/nutrition';
import { sharedFromLine } from '@/lib/savedFoodsSort';
import { request } from '@/lib/sync';
import { momentumOpenFoodHref } from '@/lib/todayBoard';
import { useAuthToken } from '@/lib/useAuthToken';
import { PressableScale } from '@/components/ui/PressableScale';

/**
 * A catalog answer, tied to the query it answers.
 *
 * The pairing is the point: a response that arrives after the athlete has kept
 * typing is an answer to a question they are no longer asking, and rendering it
 * is how a search appears to change its mind.
 */
type CatalogState = { forQuery: string; result: CatalogSearch | 'unreachable' };

/**
 * The serving line: `182 cals per 100 g`.
 *
 * Reads the food's OWN serving label rather than inventing a unit, so a food
 * measured per bar says "per 1 bar" and one measured per 100 g says so. The
 * calorie figure is the one for that serving, which is what makes the two
 * halves comparable — a number without its unit is the thing that makes a list
 * of foods unscannable.
 */
/**
 * The key two food lists are compared on.
 *
 * Brand AND name, lowercased and trimmed. Name alone is not identifying — a
 * brandless saved "Greek Yogurt" would suppress every branded one in the
 * catalog — and id is useless here because the two lists do not share an id
 * space.
 */
function foodKey(f: { name: string; brand: string }): string {
  return `${f.brand.trim().toLowerCase()}|${f.name.trim().toLowerCase()}`;
}

/**
 * What a catalog row is called — used for the ROW and for the logged entry,
 * from one place.
 *
 * They were computed separately and disagreed: the row showed the bare name
 * while the log recorded brand-plus-name, so an athlete tapped a row saying one
 * thing and found another in their diary. Raised in review.
 */
/** The scopes with data behind them. See the note on `scope`. */
const SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'mine', label: 'My Foods' },
  { key: 'recipes', label: 'Recipes' },
  { key: 'shared', label: 'Shared' },
] as const;

/** How much of each list "All" shows before handing over to a pill. */
const RECENT_SHOWN = 5;
const SHARED_PREVIEW = 3;
/** How many more shared foods each "Show more" adds. */
const SHARED_PAGE = 20;

type Scope = (typeof SCOPES)[number]['key'];

export default function AddFoodScreen() {
  const router = useRouter();
  const accent = useAccent();
  const { userId } = useAuth();
  const getToken = useAuthToken();
  const params = useLocalSearchParams<{ meal?: string; date?: string }>();

  const date = params.date ?? todayString();
  const [meal, setMeal] = useState<Meal>(
    MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : slotForClock(new Date()),
  );
  const [q, setQ] = useState('');
  const [recents, setRecents] = useState<Food[]>([]);
  const [matches, setMatches] = useState<Food[]>([]);
  const [creating, setCreating] = useState(false);

  /**
   * Which sources the list draws from.
   *
   * **`Meals` and `verified-only`, which the design asked for, are refused
   * rather than stubbed.** `Meals` has no backing at all — a food's
   * `kind` is `food | recipe` and nothing models a meal — and the design's
   * `verified-only` filter would filter on a field that does not exist in
   * `food_catalog`, in `nutrition_foods`, or on the wire. A chip that filters
   * nothing is an affordance that lies, which is the failure N39 records: an
   * empty affordance is worse than an absent one, because the athlete cannot
   * tell it from a filter that found nothing.
   *
   * `All` and `My Foods` are the honest home for the distinction N51 already
   * built — the catalog is an additional source, the personal list is theirs —
   * and `Recipes` is real because `kind` is stored and read. `Shared` is real
   * because a food somebody sent carries `shared_at`.
   */
  const [scope, setScope] = useState<Scope>('all');

  /**
   * The catalog half of the search.
   *
   * `null` while nothing has been asked; a `CatalogSearch` once an answer has
   * arrived; `'unreachable'` when the request failed. Three states rather than
   * an array, because an empty array cannot say WHY it is empty and that is the
   * whole question an athlete has when a search finds nothing.
   */
  const [catalog, setCatalog] = useState<CatalogState | null>(null);
  const [searching, setSearching] = useState(false);

  const load = useCallback(() => {
    if (!userId) return;
    let live = true;
    recentsFor(userId, meal)
      .then((rs) => {
        if (live) setRecents(rankRecents(rs, date, RECENT_SHOWN));
      })
      .catch(() => {});
    localFoods(userId, q)
      .then((fs) => {
        if (live) setMatches(fs);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [userId, meal, q, date]);

  useEffect(() => load(), [load]);

  /**
   * The catalog search, debounced and network-bound.
   *
   * Kept in its own effect rather than folded into `load` because the two are
   * not alike: `load` is a local SQLite read that should feel instant on every
   * keystroke, and this is a request. Debounced so typing "chicken breast" is
   * one search rather than fourteen, and `live` guards the response so a slow
   * answer to "chick" cannot land after a fast answer to "chicken" — the
   * out-of-order render that makes a search feel haunted.
   */
  useEffect(() => {
    const query = q.trim();
    let live = true;
    // Nothing downstream renders a catalog answer outside `All`, so asking for
    // one under `My Foods` or `Recipes` spends a round trip on a result that
    // cannot be shown. Switching back to `All` re-runs this effect, so nothing
    // is lost by not prefetching. Raised in review.
    // Returns without touching state: a synchronous setState in an effect body
    // is a cascading render, and this app's ratchet holds that warning at zero
    // headroom. Nothing needs clearing anyway — every render of `searching` is
    // itself gated on `scope === 'all'`, and switching back re-runs this effect
    // and sets it properly.
    if (scope !== 'all') return;
    // Everything happens inside the timer, including the empty-query reset —
    // a synchronous setState in an effect body cascades renders, and the rule
    // that says so is a warning this app's ratchet will not absorb.
    const t = setTimeout(() => {
      if (!query) {
        setCatalog(null);
        setSearching(false);
        return;
      }
      setSearching(true);
      searchCatalog(getToken, { q: query, limit: 20 })
        .then((r) => {
          if (live) setCatalog({ forQuery: query, result: r });
        })
        .catch(() => {
          // A failed request is NOT an empty catalog. Rendering it as one
          // would tell the athlete their food is missing because their signal
          // was bad — the absence-reads-as-answer failure this repo keeps
          // meeting, and the one the barcode screen is shaped around.
          if (live) setCatalog({ forQuery: query, result: 'unreachable' });
        })
        .finally(() => {
          if (live) setSearching(false);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, getToken, scope]);

  const searched = q.trim();
  /**
   * The answer, ONLY if it is an answer to what is currently typed.
   *
   * Without the `forQuery` check a result for "chick" renders under "chicken"
   * for as long as the next request takes — so an athlete who kept typing sees
   * a stale empty state claiming their food is missing, then watches it change
   * its mind. Tying the answer to its own question is cheaper than trying to
   * cancel the request.
   */
  const answer = catalog && catalog.forQuery === searched ? catalog.result : null;
  /**
   * Catalog rows the athlete has not already saved.
   *
   * Deduplicated on BRAND AND NAME rather than id, because the two lists have
   * different id spaces — a saved food's id is client-generated and a catalog
   * id is not, so nothing would ever collide and every saved food would appear
   * twice. Brand is part of the key because name alone is not identifying: a
   * brandless saved "Greek Yogurt" would otherwise suppress every branded
   * Greek yogurt in the catalog.
   */
  const savedNames = useMemo(
    () => new Set(matches.map(foodKey)),
    [matches],
  );
  const catalogOnly = useMemo(() => {
    if (!answer || answer === 'unreachable') return [];
    return answer.foods.filter((f) => !savedNames.has(foodKey(f)));
  }, [answer, savedNames]);

  /**
   * The athlete's own rows, narrowed by scope. `Recipes` reads the stored
   * `kind`; it does not guess from the name.
   */
  // Everything somebody sent, newest first.
  const shared = useMemo(
    () =>
      matches
        .filter((f) => f.shared_at)
        .sort((a, b) => String(b.shared_at).localeCompare(String(a.shared_at))),
    [matches],
  );
  const [sharedShown, setSharedShown] = useState(SHARED_PAGE);

  // "All" stays short: a few recent, then a few shared. The whole lists are one
  // pill away. `matches` with nothing typed is everything saved.
  const ownRows = useMemo(() => {
    if (scope === 'shared') return shared.slice(0, sharedShown);
    if (scope === 'recipes') return matches.filter((f) => f.kind === 'recipe');
    if (searched || scope === 'mine') return matches;
    return recents;
  }, [searched, matches, recents, scope, shared, sharedShown]);

  const sharedPreview = useMemo(() => {
    if (searched || scope !== 'all') return [];
    const listed = new Set(recents.map((f) => f.id));
    return shared.filter((f) => !listed.has(f.id)).slice(0, SHARED_PREVIEW);
  }, [searched, scope, shared, recents]);

  const shown = ownRows;
  const exact = useMemo(
    () => matches.some((f) => f.name.toLowerCase() === q.trim().toLowerCase()),
    [matches, q],
  );

  /**
   * The catalog food whose quantity is being chosen, with its portions loaded.
   *
   * A step between tapping and logging, added by N90: a tap used to log one
   * 100 g serving whatever the athlete ate. Held here rather than routed to a
   * new screen so the search results are still behind it — picking the wrong
   * row is one dismissal away from being fixed.
   */
  const [picking, setPicking] = useState<CatalogFood | null>(null);
  const [pickBusy, setPickBusy] = useState(false);
  /**
   * The quantity currently entered in the picking view, reported up by
   * `FoodQuantity`'s `onQuantityChange` — this is what feeds the nutrition
   * panel and the sticky confirm button, both of which live outside
   * `FoodQuantity` itself now that the confirm action is in a
   * `KeyboardAwareFooter`. Null only for the instant before `FoodQuantity`'s
   * own mount effect first reports in.
   */
  const [quantityState, setQuantityState] = useState<{
    grams: number;
    valid: boolean;
    macros: Macros;
  } | null>(null);

  const openQuantity = useCallback(
    async (food: CatalogFood) => {
      // Shown immediately from the search row, then upgraded with portions when
      // they arrive — the search response deliberately does not carry them, and
      // blocking the sheet on a network call would put a spinner between the
      // tap and the number.
      setPicking(food);
      // Cleared explicitly rather than left to carry over: the previous
      // food's numbers must not flash beside a food they no longer describe,
      // even for the one frame before the new `FoodQuantity` reports in.
      setQuantityState(null);
      try {
        const full = await fetchCatalogFood(getToken, food.id);
        setPicking((cur) => (cur && cur.id === full.id ? full : cur));
      } catch {
        // Offline, or the food vanished. The sheet still works: 100 g is always
        // offered, so the athlete can log by weight regardless.
      }
    },
    [getToken],
  );

  const log = useCallback(
    async (food: Food, servings = 1) => {
      if (!userId) return;
      const m = scale(food, servings);
      await logFood(userId, {
        eaten_on: date,
        meal,
        name: food.name,
        servings,
        serving_label: food.serving_label,
        ...m,
        source_food_id: food.id,
      });
      // Fire-and-forget: the row is already local and the screen behind this
      // one reads it locally. Awaiting a push would put the network back
      // between the tap and the number moving.
      request('food logged');
      // N500/#871 — land on the food log for the day just logged, not
      // wherever this screen happened to be pushed from. `add.tsx` is
      // reached both from the Food tab (where `router.back()` landed here
      // by coincidence) and from Today (where it landed on Today instead) —
      // `dismissTo` pops every screen this flow pushed and lands on the
      // SAME route either way, matching `date` rather than always "today".
      router.dismissTo(momentumOpenFoodHref(date));
    },
    [userId, date, meal, router],
  );

  /**
   * Log a catalog row.
   *
   * Separate from `log` because of the last argument. `source_food_id` is a
   * foreign key into the athlete's OWN saved foods, and a catalog id is not one
   * — pointing it there would be a dangling reference the database would refuse
   * or silently null. Same reasoning as the barcode draft, which is the other
   * place a food arrives from outside the athlete's list.
   *
   * It is also why this does not quietly save the row first: the athlete asked
   * to log a food, not to add one to their list, and a saved-foods list that
   * fills up with everything ever tapped stops being the two-tap shortlist it
   * exists to be.
   */
  const logCatalog = useCallback(
    async (food: CatalogFood, grams: number) => {
      if (!userId) return;
      setPickBusy(true);
      // try/finally, so a throw cannot strand the Log button disabled with
      // nothing said. `logFood` is a local SQLite write and rarely fails, which
      // is exactly why the failure path would never be exercised by hand.
      // Raised in review.
      // GRAMS are what the athlete chose; `servings` is how this food's own
      // reference serving divides into them, and the macros are scaled to
      // match. Nothing here points at a portion row — correcting a catalog
      // portion later must not rewrite a meal already logged.
      await logFood(userId, {
        eaten_on: date,
        meal,
        name: spokenName(food),
        servings: servingsForGrams(food, grams),
        serving_label: food.serving_label,
        ...macrosForGrams(food, grams),
        source_food_id: null,
        // The ONE place today an entry has a category to copy — see
        // `Entry.category`'s own doc comment in `nutrition.ts`. `food.category`
        // is a plain required string on `CatalogFood`, never absent.
        category: food.category,
      });
      try {
        request('catalog food logged');
        // N500/#871 — see the doc comment on `log` above; same fix, same
        // reason, for the catalog path.
        router.dismissTo(momentumOpenFoodHref(date));
      } finally {
        setPickBusy(false);
      }
    },
    [userId, date, meal, router],
  );

  if (picking) {
    // Whatever the athlete has typed so far — 0 while the field is empty or
    // unreadable, which is what `FoodQuantity`'s own inline path also treats
    // as "nothing to log yet".
    const grams = quantityState?.valid ? quantityState.grams : 0;
    const canConfirm = Boolean(quantityState?.valid) && !pickBusy;
    return (
      <KeyboardAwareScreen>
        <View style={styles.pickingScreen}>
          <Stack.Screen options={{ title: 'How much?' }} />
          <KeyboardAwareScrollView contentContainerStyle={styles.scroll}>
            <PressableScale
              onPress={() => setPicking(null)}
              accessibilityRole="button"
              accessibilityLabel="Back to search results"
              testID="food-quantity-cancel"
            >
              <Text style={styles.rowServing}>← Back</Text>
            </PressableScale>
            <FoodQuantity
              food={picking}
              busy={pickBusy}
              onLog={(g) => void logCatalog(picking, g)}
              onQuantityChange={setQuantityState}
              hideBuiltInFooter
            />

            <NutritionPanel
              macros={quantityState?.macros ?? macrosForGrams(picking, 0)}
            />

            {/* LOG DETAILS: Meal only. The reference screenshot also shows
                `Log Time` and `Mark as Planned`, and both are refused rather
                than stubbed — neither has anything behind it. There is no
                editable log time anywhere in this app (`logged_at` is stamped
                by the device clock at write time and never surfaced), and
                nothing in the nutrition or Plan domain models a "planned"
                entry — a food is logged or it does not exist yet. A chip that
                toggles neither is the affordance N39 refused: it would look
                identical whether it did something or nothing. Filed as N204
                for a real decision on both rather than dropped silently.

                An "OPTIONS" group also appears in the reference and is left
                out entirely, on the same principle applied one step earlier:
                the design names no actual options, so there is nothing to
                even file a follow-up about — building a group with nothing
                in it would be the exact affordance this comment already
                refuses, and there is no ticket to write until something
                concrete belongs in it. */}
            <SectionHeader label="Log details" />
            <View style={styles.slots}>
              {MEALS.map((m) => {
                const on = m === meal;
                return (
                  <PressableScale
                    key={m}
                    onPress={() => setMeal(m)}
                    style={[styles.slotPill, on && { backgroundColor: accent.accent }]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={mealLabel(m)}
                    testID={`food-quantity-meal-${m}`}
                  >
                    <Text style={[styles.slotText, on && { color: accent.on }]}>
                      {mealLabel(m)}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>
          </KeyboardAwareScrollView>

          <KeyboardAwareFooter style={styles.pickingFooter}>
            <PressableScale
              onPress={() => canConfirm && void logCatalog(picking, grams)}
              disabled={!canConfirm}
              accessibilityRole="button"
              accessibilityState={{ disabled: !canConfirm }}
              testID="food-quantity-log"
              style={[styles.log, !canConfirm && styles.logOff]}
            >
              <Text style={styles.logText}>
                {quantityState?.valid
                  ? `Log · ${Math.round(quantityState.macros.kcal)} kcal`
                  : 'Log'}
              </Text>
            </PressableScale>
          </KeyboardAwareFooter>
        </View>
      </KeyboardAwareScreen>
    );
  }

  if (creating) {
    return (
      <NewFood
        initialName={q.trim()}
        onCancel={() => setCreating(false)}
        onSave={async (draft) => {
          if (!userId) return;
          const id = await saveFoodLocally(userId, draft);
          // A draft may leave the recipe fields unsaid; a `Food` may not.
          // `NewFood` only ever builds a plain food, so the answer is the
          // same one the store just wrote.
          await log(
            { ...draft, id, yield_servings: draft.yield_servings ?? null, items: draft.items ?? [] },
            1,
          );
        }}
      />
    );
  }

  const savedRow = (f: Food) => (
        <View key={f.id} style={styles.savedRow}>
          <PressableScale
            style={[styles.row, styles.savedTap]}
            onPress={() => void log(f)}
            accessibilityRole="button"
            accessibilityLabel={`Log ${f.name}`}
            testID={`add-food-${f.id}`}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowName} numberOfLines={1}>
                {f.name}
              </Text>
              <Text style={styles.rowServing}>
                {[f.serving_label, sharedFromLine(f)].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <Text style={styles.rowKcal}>{Math.round(f.kcal)}</Text>
          </PressableScale>
          {/* A SEPARATE control, not a long-press or a swipe. Tapping the row
              still logs — that two-tap repeat is the whole point of this list,
              and a screen that sometimes navigates instead of logging would
              break the muscle memory it depends on. N114 makes these rows
              correctable, which is what stops a stored wrong number coming
              back forever, so the affordance has to be visible. */}
          <PressableScale
            onPress={() =>
              // **A recipe must NOT open the saved-food editor (N87).** That
              // screen edits per-serving macros and knows nothing about a yield
              // or an ingredient list, so saving a recipe through it pushed
              // `kind: 'recipe'` with no `yield_servings` — which the server
              // refuses with a 400, which the outbox classifies as a PERMANENT
              // rejection. The row left the queue, the edit lived only on the
              // phone, and nothing anywhere said so.
              f.kind === 'recipe'
                ? router.push({ pathname: '/food/recipe/[id]', params: { id: f.id } })
                : router.push({ pathname: '/food/saved/[id]', params: { id: f.id } })
            }
            accessibilityRole="button"
            accessibilityLabel={`Edit ${f.name}`}
            hitSlop={8}
            testID={`add-food-edit-${f.id}`}
          >
            <Text style={styles.rowEdit}>Edit</Text>
          </PressableScale>
        </View>
  );

  return (
    <KeyboardAwareScrollView
      contentContainerStyle={styles.scroll}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: 'Add food' }} />

      <View style={styles.slots}>
        {MEALS.map((m) => {
          const on = m === meal;
          return (
            <PressableScale
              key={m}
              onPress={() => setMeal(m)}
              style={[styles.slotPill, on && { backgroundColor: accent.accent }]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={mealLabel(m)}
              testID={`add-slot-${m}`}
            >
              <Text style={[styles.slotText, on && { color: accent.on }]}>{mealLabel(m)}</Text>
            </PressableScale>
          );
        })}
      </View>

      <TextInput
        style={styles.search}
        value={q}
        onChangeText={setQ}
        placeholder="Search your foods and the catalog"
        placeholderTextColor={vola.textDim}
        autoCorrect={false}
        accessibilityLabel="Search your foods and the catalog"
        testID="add-search"
      />

      <View style={styles.scopes}>
        {SCOPES.map((sc) => {
          const on = sc.key === scope;
          return (
            <PressableScale
              key={sc.key}
              onPress={() => setScope(sc.key)}
              style={[styles.scopePill, on && { backgroundColor: accent.accent }]}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`Show ${sc.label}`}
              testID={`add-scope-${sc.key}`}
            >
              <Text style={[styles.scopeText, on && { color: accent.on }]}>{sc.label}</Text>
            </PressableScale>
          );
        })}
      </View>

      {/* No empty heading sitting above another list. */}
      {shown.length > 0 || sharedPreview.length === 0 ? (
        <SectionHeader label={heading(scope, searched !== '')} />
      ) : null}

      {shown.map(savedRow)}

      {sharedPreview.length > 0 ? (
        <>
          <SectionHeader
            label="Shared with you"
            action="See all"
            onAction={() => setScope('shared')}
            testID="add-shared-all"
          />
          {sharedPreview.map(savedRow)}
        </>
      ) : null}

      {scope === 'shared' && shared.length > sharedShown ? (
        <PressableScale
          onPress={() => setSharedShown((n) => n + SHARED_PAGE)}
          accessibilityRole="button"
          style={styles.manageLink}
          testID="add-shared-more"
        >
          <Text style={styles.manageLinkText}>
            Show more ({shared.length - sharedShown} left)
          </Text>
        </PressableScale>
      ) : null}

      {scope === 'recipes' ? (
        <PressableScale
          onPress={() =>
            // A client-generated UUID, which is what makes the save idempotent
            // — the same id sent twice is the same row. `fresh` is explicit so
            // the editor never has to infer "new" from "not found", which is
            // how a deleted recipe reopens as a blank form under its own id.
            router.push({
              pathname: '/food/recipe/[id]',
              params: { id: randomUUID(), fresh: '1' },
            })
          }
          accessibilityRole="button"
          accessibilityLabel="Build a recipe"
          style={[styles.newRecipe, { borderColor: accent.accent }]}
          testID="add-new-recipe"
        >
          <Text style={[styles.newRecipeText, { color: accent.ink }]}>
            + Build a recipe
          </Text>
        </PressableScale>
      ) : null}

      {shown.length === 0 && sharedPreview.length === 0 && (
        <Text style={styles.empty}>{emptyLine(scope, searched !== '', matches.length > 0)}</Text>
      )}

      {/* N79 — the findability gap the phone-impossible audit named: this
          screen already reads and edits the athlete's own saved list, but
          nothing let them browse the whole thing or remove one. One link
          rather than a delete control on every row here, deliberately: this
          list's rows exist to be tapped for the two-tap repeat, and a Delete
          button beside each one is exactly the affordance N114's own comment
          warned against turning into a second, riskier way to hit this list. */}
      <PressableScale
        onPress={() => router.push('/food/saved')}
        style={styles.manageLink}
        accessibilityRole="button"
        accessibilityLabel="Manage your saved foods — edit or delete"
        testID="add-manage-saved"
      >
        <Text style={styles.manageLinkText}>Manage your saved foods</Text>
      </PressableScale>

      {/* The catalog, as a SECOND section rather than merged into the first.
          The athlete's own foods are theirs and carry their own serving sizes;
          a catalog row is reference data. Merging them would also hide which
          of the two a tap is about to log, and they behave differently — a
          saved food records provenance and a catalog row cannot. */}
      {scope === 'all' && searched && catalogOnly.length > 0 ? (
        <>
          <SectionHeader label="From the food catalog" />
          {catalogOnly.map((f) => (
            <CatalogCard
              key={f.id}
              food={f}
              testIDPrefix="add-catalog"
              onOpen={() => void openQuantity(f)}
              // N58 renders the card; N90 owns what a tap DOES. The label has
              // to follow the action, not the card — a row that says "Log X"
              // and then opens a quantity sheet is lying to a screen reader.
              openLabel={`Choose how much ${spokenName(f)} to log from the food catalog`}
              // **The split N58 predicted has now happened (N90).** Its note
              // read: "when a detail screen exists the body's press becomes
              // 'open' and the `+` keeps meaning 'log'". It did not have to be
              // re-added. So the body opens the quantity sheet and this stays a
              // ONE-TAP log at the food's own reference serving — the exact
              // behaviour a tap had before N90, kept for the athlete who does
              // not want to be asked. `servingBasisGrams` rather than a literal
              // 100, because a food may state a different basis and a hardcoded
              // 100 would silently mis-log that one.
              onQuickAdd={() => void logCatalog(f, servingBasisGrams(f))}
              quickAddLabel={`Add ${spokenName(f)}`}
              accentBorder={accent.accent}
              accentText={accent.ink}
            />
          ))}
          {/* Honest about the cap. "20 of 63" beats a list that silently
              stops and implies it is everything. */}
          {/* Counts what is ACTUALLY on screen. `answer.foods.length` is the
              pre-dedupe figure, so with two rows suppressed it claimed to be
              showing twenty above eighteen. */}
          {answer && answer !== 'unreachable' && answer.total > catalogOnly.length ? (
            <Text style={styles.empty} testID="add-catalog-more">
              Showing {catalogOnly.length} of {answer.total}. Keep typing to narrow it.
            </Text>
          ) : null}
        </>
      ) : null}

      {/* Says WHICH kind of nothing. Only `no_match` is a statement about the
          food; the rest are about the query, the deploy, the region, or the
          network, and reporting any of them as "we do not have that food"
          sends the athlete off to type it in by hand forever. */}
      {/* Gated on the ANSWER being empty, not on `catalogOnly` being empty.
          Those differ, and the difference was a live bug: when every catalog
          row was deduped away against the athlete's saved foods — the MAINLINE
          case for anyone who has saved a common food — an `ok` answer fell
          through to the failure copy, so "The catalog could not answer that
          one" rendered directly beneath the saved row that had just answered
          it. The catalog answered perfectly. Found in review, reproduced.

          `answer &&` also matters on its own: without it the block renders an
          empty `Text` between the keystroke and the debounce — a stray node
          saying nothing that a test can find and mistake for a message. */}
      {scope === 'all' && searched && answer && !searching && (answer === 'unreachable' || answer.foods.length === 0) ? (
        <Text style={styles.empty} testID="add-catalog-empty">
          {answer === 'unreachable'
            ? 'Could not reach the food catalog. Your own saved foods are still searched.'
            : emptySearchMessage(answer, searched)}
        </Text>
      ) : null}

      {/* N59: photograph, describe and scan used to be two unrelated rows
          scattered below the results — this is the one place all three ways
          to add a food the search box could not find are presented together,
          as equal-weight options rather than as a row you notice and a second
          one you might. Below the recents, because the two-tap repeat still
          beats all three.

          Scan stays FIRST of the three: a packet with a barcode should never
          be described (a scan gives the numbers printed on it; describing it
          hands the same job to an estimator that N40 measured doubling a
          quantity without flagging it), so the option that reads the label
          exactly leads the group. */}
      <SectionHeader label="Can't find it?" />
      <View style={styles.groupedChoice}>
        <PressableScale
          style={styles.choiceOption}
          onPress={() => router.push(`/food/scan?meal=${meal}&date=${date}`)}
          accessibilityRole="button"
          accessibilityLabel="Scan a barcode"
          testID="add-scan"
        >
          <Icon name="plus" size={16} color={accent.ink} />
          <Text style={[styles.choiceText, { color: accent.ink }]}>Scan a barcode</Text>
        </PressableScale>
        <View style={styles.choiceDivider} />
        <PressableScale
          style={styles.choiceOption}
          onPress={() =>
            router.push(
              `/food/describe?photo=1&meal=${meal}&date=${date}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`,
            )
          }
          accessibilityRole="button"
          accessibilityLabel="Photograph a meal"
          testID="add-photograph"
        >
          <Icon name="plus" size={16} color={accent.ink} />
          <Text style={[styles.choiceText, { color: accent.ink }]}>Photograph it</Text>
        </PressableScale>
        <View style={styles.choiceDivider} />
        <PressableScale
          style={styles.choiceOption}
          onPress={() =>
            router.push(
              `/food/describe?meal=${meal}&date=${date}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`,
            )
          }
          accessibilityRole="button"
          accessibilityLabel="Describe a meal in words"
          testID="add-describe"
        >
          <Icon name="plus" size={16} color={accent.ink} />
          <Text style={[styles.choiceText, { color: accent.ink }]}>Describe it</Text>
        </PressableScale>
      </View>

      {q.trim().length > 0 && !exact && (
        <PressableScale
          style={styles.newRow}
          onPress={() => setCreating(true)}
          accessibilityRole="button"
          accessibilityLabel={`Add ${q.trim()}`}
          testID="add-new-food"
        >
          <Icon name="plus" size={14} color={accent.ink} />
          <Text style={[styles.newText, { color: accent.ink }]}>Add “{q.trim()}”</Text>
        </PressableScale>
      )}
    </KeyboardAwareScrollView>
  );
}

/**
 * A new food, in one screen.
 *
 * Draft state is TEXT, never numbers: a half-typed `81.` is not a number, and
 * round-tripping through `Number` on every keystroke deletes the decimal point
 * out from under the cursor — the same reason the check-in form and the session
 * logger keep their fields as strings.
 */
function NewFood({
  initialName,
  onCancel,
  onSave,
}: {
  initialName: string;
  onCancel: () => void;
  onSave: (draft: FoodDraft) => Promise<void>;
}) {
  const accent = useAccent();
  const [name, setName] = useState(initialName);
  const [servingLabel, setServingLabel] = useState('100 g');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [openFibre, setOpenFibre] = useState(false);
  const [saving, setSaving] = useState(false);

  const num = (k: string): number => {
    const raw = draft[k]?.trim().replace(',', '.');
    if (!raw) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };

  const macros = { protein_g: num('protein_g'), carb_g: num('carb_g'), fat_g: num('fat_g') };
  const suggested = atwater(macros);
  const kcal = draft.kcal?.trim() ? num('kcal') : suggested;
  const odd = draft.kcal?.trim() ? kcalLooksOff(num('kcal'), macros) : false;

  return (
    <KeyboardAwareScrollView
      contentContainerStyle={styles.scroll}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title: 'New food' }} />

      <Field label="Name" value={name} onChange={setName} testID="new-name" />
      <Field
        label="One serving is"
        value={servingLabel}
        onChange={setServingLabel}
        hint="How you would say it — “100 g”, “1 scoop (30 g)”, “1 egg”."
        testID="new-serving"
      />

      <View style={styles.macros}>
        {(
          [
            ['kcal', 'Calories'],
            ['protein_g', 'Protein (g)'],
            ['carb_g', 'Carbs (g)'],
            ['fat_g', 'Fat (g)'],
          ] as const
        ).map(([key, fieldLabel]) => (
          <View key={key} style={styles.macroField}>
            <Text style={styles.fieldLabel}>{fieldLabel}</Text>
            <TextInput
              style={styles.input}
              value={draft[key] ?? ''}
              onChangeText={(t) => setDraft((d) => ({ ...d, [key]: t }))}
              keyboardType="decimal-pad"
              inputMode="decimal"
              // The Atwater sum fills the calorie field in when the packet does
              // not state one. A PLACEHOLDER, never a value: a stated kcal
              // always wins, because real labels do not reconcile against
              // 4/4/9.
              placeholder={key === 'kcal' && suggested > 0 ? String(Math.round(suggested)) : '—'}
              placeholderTextColor={vola.textDim}
              accessibilityLabel={fieldLabel}
              testID={`new-${key}`}
            />
          </View>
        ))}
      </View>

      {odd && (
        <Text style={styles.nudge}>
          The macros add to {Math.round(suggested)} kcal — worth checking one of these.
        </Text>
      )}

      <PressableScale
        onPress={() => setOpenFibre((v) => !v)}
        style={styles.disclose}
        accessibilityRole="button"
        accessibilityState={{ expanded: openFibre }}
        accessibilityLabel="Fibre"
      >
        <Text style={styles.fieldLabel}>Fibre</Text>
        <Icon name={openFibre ? 'chevron-down' : 'chevron'} size={16} color={vola.textMuted} />
      </PressableScale>
      {openFibre && (
        <TextInput
          style={styles.input}
          value={draft.fibre_g ?? ''}
          onChangeText={(t) => setDraft((d) => ({ ...d, fibre_g: t }))}
          keyboardType="decimal-pad"
          inputMode="decimal"
          placeholder="—"
          placeholderTextColor={vola.textDim}
          accessibilityLabel="Fibre in grams"
          testID="new-fibre_g"
        />
      )}

      <View style={styles.actions}>
        <PressableScale
          onPress={async () => {
            if (!name.trim() || saving) return;
            setSaving(true);
            try {
              await onSave({
                kind: 'food',
                name: name.trim(),
                brand: '',
                serving_label: servingLabel.trim() || '1 serving',
                serving_grams: null,
                kcal,
                ...macros,
                // Absent, not zero: a food nobody stated fibre for is not
                // claiming there is none.
                fibre_g: draft.fibre_g?.trim() ? num('fibre_g') : null,
                // This form has no fields for the N52 label macros at all — a
                // food typed by hand from a nutrition panel the athlete is
                // reading off a package states what is on that label, and
                // this screen does not ask for it. Null here is honest: the
                // athlete was never asked, not "this food has none".
                saturated_fat_g: null,
                sugar_g: null,
                added_sugar_g: null,
                sodium_mg: null,
                cholesterol_mg: null,
              });
            } finally {
              setSaving(false);
            }
          }}
          style={[styles.primary, { backgroundColor: accent.accent }, saving && styles.off]}
          accessibilityRole="button"
          accessibilityLabel="Save and log"
          testID="new-save"
        >
          <Text style={[styles.primaryText, { color: accent.on }]}>
            {saving ? 'Saving…' : 'Save and log'}
          </Text>
        </PressableScale>
        <PressableScale onPress={onCancel} style={styles.secondary} accessibilityRole="button">
          <Text style={styles.secondaryText}>Back</Text>
        </PressableScale>
      </View>
    </KeyboardAwareScrollView>
  );
}

function Field({
  label,
  value,
  onChange,
  hint,
  testID,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  testID: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        testID={testID}
      />
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

function heading(scope: Scope, searched: boolean): string {
  if (searched) return 'Matches';
  if (scope === 'all') return 'Recent';
  if (scope === 'mine') return 'My foods';
  return scope === 'recipes' ? 'Recipes' : 'Shared with you';
}

function emptyLine(scope: Scope, searched: boolean, anySaved: boolean): string {
  if (searched) return 'Nothing saved by that name.';
  // "on this phone": it may not have finished downloading.
  if (scope === 'shared') return 'No shared food on this phone yet.';
  if (scope === 'all' && anySaved) {
    return 'Nothing logged for this meal yet. Your saved foods are under My Foods.';
  }
  return 'Log something once and it will be here next time.';
}

function mealLabel(m: Meal): string {
  return m === 'snack' ? 'Snacks' : m[0].toUpperCase() + m.slice(1);
}

const styles = StyleSheet.create({
  scroll: { padding: 16, gap: 14, paddingBottom: 48 },
  // N59: the picking view's own screen wrapper, so `KeyboardAwareFooter` sits
  // beside the scroll rather than inside it — the same shape
  // `bjj/reflect/[id].tsx` uses for a sticky bottom bar.
  pickingScreen: { flex: 1 },
  pickingFooter: {
    padding: 16,
    backgroundColor: vola.bg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: vola.line,
  },
  log: { paddingVertical: 16, borderRadius: 12, backgroundColor: vola.accent, alignItems: 'center' },
  logOff: { opacity: 0.4 },
  logText: { color: vola.bg, fontWeight: '700', fontSize: 16 },
  slots: { flexDirection: 'row', gap: 8 },
  slotPill: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: vola.line,
    alignItems: 'center',
  },
  slotText: { fontSize: 12, fontWeight: '600', color: vola.textMuted },
  search: {
    borderWidth: 1,
    borderColor: vola.line,
    borderRadius: 12,
    backgroundColor: vola.surface,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: vola.text,
    fontSize: 15,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: vola.surface,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  rowMain: { flex: 1, gap: 2 },
  rowName: { fontSize: 15, fontWeight: '600' },
  rowServing: { fontSize: 12, color: vola.textDim },
  scopes: { flexWrap: 'wrap', flexDirection: 'row', gap: 8, marginBottom: 4 },
  scopePill: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: vola.line,
  },
  scopeText: { fontSize: 12, fontWeight: '600', color: vola.textMuted },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: vola.lineSoft,
    backgroundColor: vola.surface,
    marginBottom: 8,
  },
  cardGlyph: { fontSize: 26 },
  cardMain: { flex: 1, gap: 2 },
  cardName: { fontSize: 15, fontWeight: '600', lineHeight: 20 },
  cardBrand: { fontSize: 12, color: vola.textMuted },
  cardServing: { fontSize: 12, color: vola.textDim },
  cardAdd: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardAddText: { fontSize: 20, lineHeight: 22, fontWeight: '600' },
  rowKcal: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  savedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  savedTap: { flex: 1 },
  // `paddingVertical` as well as the hitSlop: a 12pt text label is a small
  // target beside a full-width row, and the two together bring it to a
  // comfortable tap area without changing the row's height.
  newRecipe: {
    borderRadius: 12,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
    marginBottom: 8,
  },
  newRecipeText: { fontSize: 15, fontWeight: '600' },
  manageLink: {
    alignItems: 'center',
    paddingVertical: 10,
    marginTop: 2,
    marginBottom: 8,
  },
  manageLinkText: {
    fontSize: 13,
    fontWeight: '600',
    color: vola.textMuted,
    textDecorationLine: 'underline',
  },
  rowEdit: {
    fontSize: 12,
    color: vola.textMuted,
    fontWeight: '600',
    paddingHorizontal: 6,
    paddingVertical: 10,
  },
  empty: { fontSize: 13, color: vola.textMuted, paddingVertical: 8 },
  newRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12 },
  newText: { fontSize: 14, fontWeight: '600' },
  // N59: the one grouped choice — a single bordered row rather than three
  // loose rows, so the three ways to add a food read as one decision.
  groupedChoice: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderWidth: 1,
    borderColor: vola.line,
    borderRadius: 12,
    overflow: 'hidden',
  },
  choiceOption: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 14,
    paddingHorizontal: 4,
  },
  choiceText: { fontSize: 12, fontWeight: '600', textAlign: 'center' },
  choiceDivider: { width: StyleSheet.hairlineWidth, backgroundColor: vola.line },
  field: { gap: 6 },
  fieldLabel: { fontSize: 12, color: vola.textDim, fontWeight: '600' },
  hint: { fontSize: 11, color: vola.textDim },
  input: {
    borderWidth: 1,
    borderColor: vola.line,
    borderRadius: 12,
    backgroundColor: vola.surface,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: vola.text,
    fontSize: 15,
  },
  macros: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  macroField: { flexBasis: '47%', flexGrow: 1, gap: 6 },
  nudge: { fontSize: 12, color: vola.textMuted },
  disclose: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 },
  primary: {
    minHeight: 46,
    paddingHorizontal: 22,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { fontWeight: '700', fontSize: 15 },
  off: { opacity: 0.5 },
  secondary: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: vola.line,
  },
  secondaryText: { fontSize: 13, color: vola.textMuted, fontWeight: '600' },
});
