/**
 * The lift card's two blocks (N597): the earlier weight, and the heaviest with
 * the added part in the bar's colour. Drawn to scale, with no plates: the
 * exercise may not be a barbell, and the unit may not be kilograms.
 */
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/Themed';
import { activeSportColors, vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';

const HEIGHT = 120;
/** A very small rise still has to be visible. */
const MIN_ADDED = 4;

export function LiftBlocks({
  from,
  to,
  ratio,
  height = HEIGHT,
  fixedText = false,
}: {
  from: string;
  to: string;
  ratio: number;
  height?: number;
  fixedText?: boolean;
}) {
  const added = Math.max(MIN_ADDED, Math.round(height * (1 - ratio)));
  const base = height - added;
  return (
    // The card's sentence says both weights; the drawing is not read out.
    <View
      style={styles.row}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.column}>
        <View style={[styles.block, { height: base }]} testID="lift-from" />
        <Text allowFontScaling={!fixedText} style={styles.label}>
          {from}
        </Text>
      </View>
      <View style={styles.column}>
        <View>
          <View style={[styles.added, { height: added }]} testID="lift-added" />
          <View style={[styles.block, { height: base }]} />
        </View>
        <Text allowFontScaling={!fixedText} style={styles.label}>
          {to}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'flex-end',
    gap: Spacing.xl,
  },
  column: { minWidth: 96, gap: Spacing.sm },
  block: { width: 96, alignSelf: 'center', backgroundColor: vola.textDim, borderRadius: 2 },
  added: {
    width: 96,
    alignSelf: 'center',
    backgroundColor: activeSportColors.strength,
    borderRadius: 2,
    marginBottom: Spacing.xxs,
  },
  label: { ...Typography.emphasis, color: vola.text, textAlign: 'center' },
});
