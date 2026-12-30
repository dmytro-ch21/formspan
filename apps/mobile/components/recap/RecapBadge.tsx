/**
 * The earned badges (N597): survey-marker discs from `assets/brand/badges`,
 * coloured here from the tokens. One is shown large, two one above the other,
 * more in a grid. Nothing is drawn for a badge that was not earned.
 */
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Text } from '@/components/Themed';
import { BADGE_ART, type BadgeKind, type BadgePath } from '@/components/ui/badges.generated';
import { isMono, ridgeColors, vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import type { EarnedBadge } from '@/lib/recapStory';

const SPORT: Record<BadgeKind, 'bjj' | 'strength' | 'running'> = {
  first_landing: 'bjj',
  drilled_landed: 'bjj',
  new_peak: 'strength',
  light_week: 'running',
};

export function RecapBadge({ kind, size }: { kind: BadgeKind; size: number }) {
  const face = ridgeColors(isMono)[SPORT[kind]];
  const art: readonly BadgePath[] = BADGE_ART[kind];
  return (
    <Svg width={size} height={size} viewBox="0 0 120 120" testID={`badge-${kind}`}>
      {art.map((p, i) =>
        p.role === 'ink-line' ? (
          <Path
            key={i}
            d={p.d}
            fill="none"
            stroke={vola.bg}
            strokeWidth={p.width}
            strokeLinecap="round"
          />
        ) : (
          <Path
            key={i}
            d={p.d}
            fill={p.role === 'face' ? face : vola.bg}
            fillOpacity={p.role === 'facet' ? 0.24 : 1}
          />
        ),
      )}
    </Svg>
  );
}

const SIZE = [168, 92, 88, 88];
// Past this text size a half-width column splits names mid-word.
const GRID_UP_TO_SCALE = 1.35;

export function BadgeWall({ badges, fixedText }: { badges: EarnedBadge[]; fixedText: boolean }) {
  const size = SIZE[badges.length - 1] ?? SIZE[SIZE.length - 1];
  // A lone badge's name and date are the card's title and line.
  const named = badges.length > 1;
  const { fontScale } = useWindowDimensions();
  const grid = badges.length > 2 && (fixedText || fontScale <= GRID_UP_TO_SCALE);
  return (
    // The card's sentence names each one; the drawing is not read out.
    <View
      style={styles.wall}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {badges.map((b) => (
        <View key={b.kind} style={[styles.one, grid && styles.half]} testID={`cell-of-badge-${b.kind}`}>
          <RecapBadge kind={b.kind} size={size} />
          {named && (
            <>
              <Text allowFontScaling={!fixedText} style={styles.name}>
                {b.name}
              </Text>
              <Text allowFontScaling={!fixedText} style={styles.date}>
                {b.date}
              </Text>
            </>
          )}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wall: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    rowGap: Spacing.md,
    marginTop: Spacing.sm,
  },
  one: { width: '100%', alignItems: 'center', gap: Spacing.xxs },
  half: { width: '50%', paddingHorizontal: Spacing.xs },
  name: { ...Typography.emphasis, color: vola.text, textAlign: 'center' },
  date: { ...Typography.meta, color: vola.textMuted, textAlign: 'center' },
});
