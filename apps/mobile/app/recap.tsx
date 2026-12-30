/**
 * The year recap, told as tap-through cards (N593).
 *
 * No animation: a card replaces the one before it, which is also what Reduce
 * Motion asks for. The sheet's own presentation, and its swipe down to close,
 * are the system's.
 */
import { useAuth } from '@clerk/clerk-expo';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Belt } from '@/components/Belt';
import { LiftBlocks } from '@/components/recap/LiftBlocks';
import { RidgeArt } from '@/components/recap/RidgeArt';
import { Text } from '@/components/Themed';
import { Icon } from '@/components/ui/Icon';
import { vola } from '@/constants/Colors';
import { PRESS_OPACITY } from '@/constants/Motion';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
import { localZone } from '@/lib/history';
import { cardSentence, storyCards, type StoryCard } from '@/lib/recapStory';
import {
  countUnsyncedForRecap,
  readShownRecap,
  recapYear,
  refreshShownRecap,
  type Recap,
} from '@/lib/recapStore';
import { useAuthToken } from '@/lib/useAuthToken';
import { useUnits } from '@/lib/useUnits';

export default function RecapScreen() {
  const { userId } = useAuth();
  const getToken = useAuthToken();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const accent = useAccent();
  const { units, unitsReady } = useUnits();

  // `undefined` until something answers; `null` once the server says there is none.
  const [recap, setRecap] = useState<Recap | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(0);
  const [index, setIndex] = useState(0);
  // The finished year, or this one once it has been opened early.
  const [year, setYear] = useState(() => recapYear());

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    const load = async () => {
      const cached = await readShownRecap(userId);
      if (alive && cached.recap) {
        setYear(cached.year);
        setRecap(cached.recap);
      }
      const result = await refreshShownRecap(userId, localZone(), getToken);
      const now = await readShownRecap(userId);
      const owed = await countUnsyncedForRecap(userId, now.year);
      if (!alive) return;
      setPending(owed);
      // The year and its cards change together, so one never labels the other's.
      if (result !== 'failed' || now.recap) {
        setYear(now.year);
        setRecap(now.recap);
      } else setFailed(true);
    };
    load().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [userId, getToken]);

  // No weight is printed before the athlete's unit is known.
  const cards = recap && unitsReady ? storyCards(recap, units) : [];
  const at = Math.min(index, Math.max(0, cards.length - 1));
  const card = cards[at];
  const last = at === cards.length - 1;
  const back = () => setIndex(Math.max(0, at - 1));
  const next = () => setIndex(Math.min(cards.length - 1, at + 1));

  // VoiceOver stays on the button that was pressed, so say what replaced the card.
  const spoken = card ? `${cardSentence(card)} Card ${at + 1} of ${cards.length}.` : '';
  useEffect(() => {
    if (spoken) AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);

  return (
    <View
      style={[
        styles.screen,
        {
          paddingTop: Platform.OS === 'ios' ? Spacing.lg : insets.top + Spacing.sm,
          paddingBottom: insets.bottom + Spacing.lg,
          paddingLeft: insets.left + Spacing.lg,
          paddingRight: insets.right + Spacing.lg,
        },
      ]}
      testID="recap-screen"
    >
      <View style={styles.header}>
        <View style={styles.lockup}>
          <Image source={require('@/assets/images/vola-mark.png')} style={styles.mark} />
          <Text style={styles.lockupText}>VOLA {year}</Text>
        </View>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Close"
          testID="recap-close"
        >
          <Icon name="close" size={20} color={vola.text} />
        </Pressable>
      </View>

      {card ? (
        <>
          <View style={styles.progress} accessibilityElementsHidden>
            {cards.map((c, i) => (
              <View
                key={c.kind}
                style={[styles.segment, i <= at && { backgroundColor: accent.ink }]}
              />
            ))}
          </View>
          <ScrollView contentContainerStyle={styles.scroll}>
            <View style={styles.card}>
              <Card card={card} recap={recap!} />
              {/* Left third goes back, the rest goes on. Two zones laid over the
                  card, so what was tapped on it makes no difference; VoiceOver
                  uses the buttons below. */}
              <View style={styles.zones}>
                <Pressable
                  accessible={false}
                  onPress={back}
                  style={styles.zoneBack}
                  testID="recap-tap-back"
                />
                <Pressable
                  accessible={false}
                  onPress={next}
                  style={styles.zoneNext}
                  testID="recap-tap-next"
                />
              </View>
            </View>
          </ScrollView>
          {last && pending > 0 && (
            <Text style={styles.pending} testID="recap-pending">
              {pending === 1
                ? `1 session from ${year} on this phone hasn't synced yet.`
                : `${pending} sessions from ${year} on this phone haven't synced yet.`}
            </Text>
          )}
          <View style={styles.footer}>
            {at > 0 ? (
              <Pressable
                onPress={back}
                style={({ pressed }) => [styles.button, pressed && styles.pressed]}
                accessibilityRole="button"
                testID="recap-back"
              >
                <Text style={styles.buttonText}>Back</Text>
              </Pressable>
            ) : (
              <View style={styles.button} />
            )}
            <Pressable
              onPress={last ? () => router.back() : next}
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: accent.accent },
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              testID={last ? 'recap-done' : 'recap-next'}
            >
              <Text style={[styles.buttonText, { color: accent.on }]}>
                {last ? 'Done' : 'Next'}
              </Text>
            </Pressable>
          </View>
        </>
      ) : (
        <View style={styles.empty}>
          <Text style={styles.line}>
            {recap === null
              ? `There is no recap for ${year}.`
              : failed
                ? "Couldn't load your recap. It needs a connection the first time."
                : 'Loading your year…'}
          </Text>
        </View>
      )}
    </View>
  );
}

function Card({ card, recap }: { card: StoryCard; recap: Recap }) {
  return (
    <View accessible accessibilityLabel={cardSentence(card)} style={styles.content}>
      <Text style={styles.kicker}>{card.kicker}</Text>
      {card.kind === 'promotion' && (
        <View style={styles.belt}>
          <Belt belt={card.belt} stripes={card.stripes} degree={card.degree} width={260} />
        </View>
      )}
      <Text style={styles.title} testID="recap-title">
        {card.title}
      </Text>
      <Text style={styles.line}>{card.line}</Text>
      {card.kind === 'iron' && card.lift && <LiftBlocks {...card.lift} />}
      {card.kind === 'iron' && card.total && <Text style={styles.line}>{card.total}</Text>}
      {(card.kind === 'mat' ||
        card.kind === 'iron' ||
        card.kind === 'game' ||
        card.kind === 'promotion') && (
        <RidgeArt
          weeks={recap.ridge.weeks}
          lit={card.kind === 'iron' ? 'strength' : 'bjj'}
          markDay={card.kind === 'promotion' ? card.promotedOn : undefined}
          rise={FOOT.rise}
          ground={FOOT.ground}
        />
      )}
      {(card.kind === 'peak' || card.kind === 'poster' || card.kind === 'opening') && (
        <RidgeArt
          weeks={recap.ridge.weeks}
          markPeak={card.kind === 'peak'}
          months={card.kind === 'peak'}
          // The opening is the mountain's outline alone; the sports come with
          // the next card.
          silhouette={card.kind === 'opening'}
          // A few weeks drawn full height reads as a wedge, not a foothill.
          rise={recap.edition === 'trailhead' ? 120 : undefined}
          ground={card.kind === 'poster' ? 56 : undefined}
        />
      )}
      {card.kind === 'poster' && (
        <View style={styles.stats}>
          {card.stats.map((s) => (
            <View key={s.label} style={styles.stat}>
              <Text style={styles.statValue}>{s.value}</Text>
              <Text style={styles.statLabel}>{s.label}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** The small mountain at the foot of a fact card. */
const FOOT = { rise: 88, ground: 14 };

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: vola.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  lockup: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  mark: { width: 22, height: 22 },
  lockupText: { ...Typography.emphasis, color: vola.text, letterSpacing: 1.5 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  progress: { flexDirection: 'row', gap: Spacing.xs, marginVertical: Spacing.sm },
  segment: { flex: 1, height: 3, borderRadius: 2, backgroundColor: vola.line },
  scroll: { flexGrow: 1 },
  card: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    justifyContent: 'center',
  },
  zones: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, flexDirection: 'row' },
  zoneBack: { flex: 1 },
  zoneNext: { flex: 2 },
  content: { gap: Spacing.md },
  belt: { alignItems: 'center', marginVertical: Spacing.md },
  kicker: { ...Typography.meta, color: vola.textMuted, textAlign: 'center' },
  title: { ...Typography.display, color: vola.text, textAlign: 'center' },
  line: { ...Typography.body, color: vola.textMuted, textAlign: 'center' },
  stats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-around',
    gap: Spacing.md,
    marginTop: Spacing.md,
  },
  stat: { alignItems: 'center' },
  statValue: { ...Typography.display, color: vola.text },
  statLabel: { ...Typography.emphasis, color: vola.textMuted },
  pending: { ...Typography.meta, color: vola.textMuted, textAlign: 'center' },
  footer: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  button: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.md,
  },
  pressed: { opacity: PRESS_OPACITY },
  buttonText: { ...Typography.emphasis, color: vola.text },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
