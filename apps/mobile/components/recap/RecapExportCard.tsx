/**
 * The story image a recap card is shared as (N594): a 360 x 640 frame, captured
 * at 1080 x 1920. Words stay between y 96 and 510, clear of what Instagram and
 * the rest draw over the top and bottom. Only the foot mountain goes below.
 */
import { forwardRef } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { hasFoot, RecapCardContent, RecapFoot } from '@/components/recap/RecapCardContent';
import { Text } from '@/components/Themed';
import { vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import type { ViewInstance } from '@/lib/hostRefs';
import type { StoryCard } from '@/lib/recapStory';
import type { Recap } from '@/lib/recapStore';

export const STORY = { width: 360, height: 640, textTop: 96, textBottom: 510 };
const SIDE = 24;

export const RecapExportCard = forwardRef<
  ViewInstance,
  { card: StoryCard; recap: Recap; year: number }
>(function RecapExportCard({ card, recap, year }, ref) {
  return (
    <View ref={ref} style={styles.frame} collapsable={false} testID="recap-export">
      <View style={styles.safe} testID="recap-export-safe">
        <View style={styles.lockup}>
          <Image source={require('@/assets/images/vola-mark.png')} style={styles.mark} />
          <Text allowFontScaling={false} style={styles.lockupText}>
            VOLA {year}
          </Text>
        </View>
        <View style={styles.body}>
          <RecapCardContent card={card} recap={recap} exported />
        </View>
      </View>
      {hasFoot(card) && (
        <View style={styles.foot}>
          <RecapFoot card={card} recap={recap} />
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { width: STORY.width, height: STORY.height, backgroundColor: vola.bg },
  safe: {
    position: 'absolute',
    top: STORY.textTop,
    height: STORY.textBottom - STORY.textTop,
    left: SIDE,
    right: SIDE,
  },
  lockup: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
  },
  mark: { width: 22, height: 22 },
  lockupText: { ...Typography.emphasis, color: vola.text, letterSpacing: 1.5 },
  body: { flex: 1, justifyContent: 'center' },
  foot: { position: 'absolute', top: STORY.textBottom + Spacing.lg, left: SIDE, right: SIDE },
});
