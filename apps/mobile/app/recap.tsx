/**
 * The year recap, told as tap-through cards (N593).
 *
 * No animation: a card replaces the one before it, which is also what Reduce
 * Motion asks for. The sheet's own presentation, and its swipe down to close,
 * are the system's.
 */
import { useAuth } from '@clerk/clerk-expo';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import type { ViewInstance } from '@/lib/hostRefs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { RecapCardContent } from '@/components/recap/RecapCardContent';
import { RecapExportCard } from '@/components/recap/RecapExportCard';
import { Text } from '@/components/Themed';
import { Icon } from '@/components/ui/Icon';
import { vola } from '@/constants/Colors';
import { PRESS_OPACITY } from '@/constants/Motion';
import { Radius, Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { useAccent } from '@/lib/AccentProvider';
import { localZone } from '@/lib/history';
import { PREF_RECAP_NUMBERS, readPref, writePref } from '@/lib/prefs';
import { cardSentence, storyCards } from '@/lib/recapStory';
import {
  countUnsyncedForRecap,
  readShownRecap,
  recapYear,
  refreshShownRecap,
  type Recap,
} from '@/lib/recapStore';
import { shareCard } from '@/lib/shareCard';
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

  // The poster's numbers, on unless this athlete turned them off. `null` until
  // that is known, so a share cannot include numbers they hid.
  const [numbers, setNumbers] = useState<boolean | null>(null);
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    readPref(userId, PREF_RECAP_NUMBERS)
      .then((v) => alive && setNumbers(v !== '0'))
      // Unreadable counts as off: an image must never carry numbers they hid.
      .catch(() => alive && setNumbers(false));
    return () => {
      alive = false;
    };
  }, [userId]);
  const toggleNumbers = () => {
    const next = numbers === false;
    setNumbers(next);
    if (userId) writePref(userId, PREF_RECAP_NUMBERS, next ? '1' : '0').catch(() => {});
  };

  const exportRef = useRef<ViewInstance>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<{ at: number; message: string } | null>(null);
  const share = async () => {
    if (sharing) return;
    setSharing(true);
    setShareError(null);
    const result = await shareCard(exportRef, {
      height: STORY_HEIGHT_PX,
      dialogTitle: 'Share your year',
    });
    // A dismissed share sheet stays quiet.
    if (!result.ok && result.reason !== 'failed') {
      setShareError({ at, message: result.message });
      // The alert role alone does not make VoiceOver speak it.
      AccessibilityInfo.announceForAccessibility(result.message);
    }
    setSharing(false);
  };

  // No weight is printed before the athlete's unit is known.
  const cards = recap && unitsReady ? storyCards(recap, units) : [];
  const at = Math.min(index, Math.max(0, cards.length - 1));
  // What is shown is what is shared and what is read out.
  const chosen = cards[at];
  const card = chosen?.kind === 'poster' && numbers === false ? { ...chosen, stats: [] } : chosen;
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
            <View style={styles.card} testID="recap-card">
              <RecapCardContent card={card} recap={recap!} />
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
          {shareError?.at === at && (
            <Text style={styles.pending} testID="recap-share-error" accessibilityRole="alert">
              {shareError.message}
            </Text>
          )}
          <View style={styles.shareRow}>
            {card.kind === 'poster' && (
              <Pressable
                onPress={toggleNumbers}
                disabled={numbers === null}
                style={({ pressed }) => [styles.numbers, pressed && styles.pressed]}
                accessibilityRole="switch"
                accessibilityState={{ checked: numbers !== false }}
                accessibilityLabel="Numbers"
                testID="recap-numbers"
              >
                <Text style={styles.buttonText}>Numbers</Text>
                {/* The row takes the touch and speaks for the switch. */}
                <View
                  pointerEvents="none"
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  <Switch
                    value={numbers !== false}
                    trackColor={{ true: accent.accent, false: vola.line }}
                    thumbColor={vola.text}
                  />
                </View>
              </Pressable>
            )}
            <Pressable
              onPress={share}
              disabled={sharing || (card.kind === 'poster' && numbers === null)}
              style={({ pressed }) => [styles.button, styles.share, pressed && styles.pressed]}
              accessibilityRole="button"
              testID="recap-share"
            >
              <Text style={styles.buttonText}>{sharing ? 'Preparing…' : 'Share'}</Text>
            </Pressable>
          </View>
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

      {/* The image that gets shared: laid out off-screen, not hidden, because a
          hidden view captures blank. */}
      {card && (
        <View
          style={styles.offscreen}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <RecapExportCard ref={exportRef} card={card} recap={recap!} year={year} />
        </View>
      )}
    </View>
  );
}

const STORY_HEIGHT_PX = 1920;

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
  line: { ...Typography.body, color: vola.textMuted, textAlign: 'center' },
  pending: { ...Typography.meta, color: vola.textMuted, textAlign: 'center' },
  offscreen: { position: 'absolute', left: -10000, top: 0 },
  shareRow: { flexDirection: 'row', gap: Spacing.md, marginTop: Spacing.sm },
  share: { borderWidth: 1, borderColor: vola.line },
  numbers: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    minHeight: 48,
  },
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
