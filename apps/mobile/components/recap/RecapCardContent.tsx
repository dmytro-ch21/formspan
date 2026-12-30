/**
 * What one recap card shows. The screen and the shared image both draw this, so
 * the two cannot say different things (N594).
 */
import { StyleSheet, View } from 'react-native';

import { Belt } from '@/components/Belt';
import { LiftBlocks } from '@/components/recap/LiftBlocks';
import { BadgeWall } from '@/components/recap/RecapBadge';
import { RidgeArt } from '@/components/recap/RidgeArt';
import { Text } from '@/components/Themed';
import { vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { cardSentence, type StoryCard } from '@/lib/recapStory';
import type { Recap } from '@/lib/recapStore';

/**
 * `exported` is the 9:16 image: shorter art so every word stays inside its safe
 * area, text that ignores the phone's text size, and the foot mountain left to
 * the frame, which draws it below the words.
 */
export function RecapCardContent({
  card,
  recap,
  exported = false,
}: {
  card: StoryCard;
  recap: Recap;
  exported?: boolean;
}) {
  const scaling = !exported;
  return (
    <View
      accessible
      accessibilityLabel={cardSentence(card)}
      style={[styles.content, exported && styles.tight]}
    >
      <Text allowFontScaling={scaling} style={styles.kicker}>
        {card.kicker}
      </Text>
      {card.kind === 'promotion' && (
        <View style={styles.belt}>
          <Belt belt={card.belt} stripes={card.stripes} degree={card.degree} width={260} />
        </View>
      )}
      <Text
        allowFontScaling={scaling}
        numberOfLines={exported ? 2 : undefined}
        adjustsFontSizeToFit={exported}
        style={styles.title}
        testID={exported ? 'recap-export-title' : 'recap-title'}
      >
        {card.title}
      </Text>
      {card.line !== '' && (
        <Text allowFontScaling={scaling} style={styles.line}>
          {card.line}
        </Text>
      )}
      {card.kind === 'badges' && <BadgeWall badges={card.badges} fixedText={exported} />}
      {card.kind === 'iron' && card.lift && (
        <LiftBlocks {...card.lift} height={exported ? 80 : undefined} fixedText={exported} />
      )}
      {card.kind === 'iron' && card.total && (
        <Text allowFontScaling={scaling} style={styles.line}>
          {card.total}
        </Text>
      )}
      {!exported && hasFoot(card) && <RecapFoot card={card} recap={recap} />}
      {(card.kind === 'peak' || card.kind === 'poster' || card.kind === 'opening') && (
        <RidgeArt
          weeks={recap.ridge.weeks}
          markPeak={card.kind === 'peak'}
          months={card.kind === 'peak'}
          // The opening is the mountain's outline alone; the sports come with
          // the next card.
          silhouette={card.kind === 'opening'}
          fixedText={exported}
          {...heroSize(card.kind, recap.edition === 'trailhead', exported)}
        />
      )}
      {card.kind === 'poster' && card.stats.length > 0 && (
        <View style={styles.stats}>
          {card.stats.map((s) => (
            <View key={s.label} style={styles.stat}>
              <Text allowFontScaling={scaling} style={styles.statValue}>
                {s.value}
              </Text>
              <Text allowFontScaling={scaling} style={styles.statLabel}>
                {s.label}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function heroSize(kind: StoryCard['kind'], short: boolean, exported: boolean) {
  const ground = kind === 'poster' ? (exported ? 30 : 56) : undefined;
  // A few weeks drawn full height reads as a wedge, not a foothill.
  const rise = short ? 120 : exported ? (kind === 'poster' ? 130 : 150) : undefined;
  return { rise, ground };
}

export function hasFoot(card: StoryCard): boolean {
  return (
    card.kind === 'mat' ||
    card.kind === 'iron' ||
    card.kind === 'game' ||
    card.kind === 'badges' ||
    card.kind === 'promotion'
  );
}

function fromTheBar(card: StoryCard): boolean {
  if (card.kind === 'badges') {
    return card.badges[0].kind === 'new_peak' || card.badges[0].kind === 'light_week';
  }
  return card.kind === 'iron';
}

/** The small mountain at the foot of a fact card. */
export function RecapFoot({ card, recap }: { card: StoryCard; recap: Recap }) {
  return (
    <RidgeArt
      weeks={recap.ridge.weeks}
      lit={fromTheBar(card) ? 'strength' : 'bjj'}
      markDay={card.kind === 'promotion' ? card.promotedOn : undefined}
      rise={88}
      ground={14}
    />
  );
}

const styles = StyleSheet.create({
  content: { gap: Spacing.md },
  tight: { gap: Spacing.sm },
  belt: { alignItems: 'center', marginVertical: Spacing.md },
  kicker: { ...Typography.meta, color: vola.textMuted, textAlign: 'center' },
  title: { ...Typography.display, color: vola.text, textAlign: 'center' },
  line: { ...Typography.body, color: vola.textMuted, textAlign: 'center' },
  stats: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-around',
    gap: Spacing.md,
    marginTop: Spacing.sm,
  },
  stat: { alignItems: 'center' },
  statValue: { ...Typography.display, color: vola.text },
  statLabel: { ...Typography.emphasis, color: vola.textMuted },
});
