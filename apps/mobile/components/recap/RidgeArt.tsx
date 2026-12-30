/**
 * The year's mountain, drawn (N593). Geometry comes from `lib/recapRidge.ts`;
 * this only paints it.
 */
import { View } from 'react-native';
import Svg, { Circle, Polygon, Polyline, Rect } from 'react-native-svg';

import { Text } from '@/components/Themed';
import { isMono, ridgeColors, vola } from '@/constants/Colors';
import { Spacing } from '@/constants/Spacing';
import { Typography } from '@/constants/Typography';
import { ridge, RIDGE_LAYERS, svgPoints, type RecapWeek, type RidgeSport } from '@/lib/recapRidge';
import { monthShort } from '@/lib/recapStory';

const LABEL: Record<RidgeSport, string> = { bjj: 'Mat', strength: 'Bar', running: 'Road' };
const SIZE = { width: 360, rise: 260, ground: 40 };

export function RidgeArt({
  weeks,
  markPeak = false,
  months = false,
}: {
  weeks: RecapWeek[];
  markPeak?: boolean;
  months?: boolean;
}) {
  const shape = ridge(weeks, SIZE);
  if (!shape) return null;
  const colors = ridgeColors(isMono);
  const present = RIDGE_LAYERS.filter((s) => weeks.some((w) => w[`${s}_min`] > 0));
  // The first drawn week of each month, thinned so labels never collide.
  const firsts = shape.columns.filter(
    (c, i) => i === 0 || monthShort(c.start) !== monthShort(shape.columns[i - 1].start),
  );
  const every = Math.ceil(firsts.length / 6);

  return (
    // The card's sentence says all of this; the drawing is not read out.
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg
        width="100%"
        viewBox={`0 0 ${shape.width} ${shape.height}`}
        style={{ aspectRatio: shape.width / shape.height }}
      >
        <Rect
          x={0}
          y={shape.groundY}
          width={shape.width}
          height={shape.height - shape.groundY}
          fill={vola.surfaceRaised}
        />
        {shape.layers
          .filter((l) => present.includes(l.sport))
          .map((l) => (
            <Polygon key={l.sport} points={svgPoints(l.points)} fill={colors[l.sport]} />
          ))}
        {shape.layers
          .filter((l) => present.includes(l.sport))
          .map((l) => (
            <Polyline
              key={`${l.sport}-seam`}
              points={svgPoints(l.top)}
              fill="none"
              stroke={vola.bg}
              strokeWidth={1.5}
            />
          ))}
        {shape.shadows.map((face, i) => (
          <Polygon key={i} points={svgPoints(face)} fill={vola.bg} fillOpacity={0.32} />
        ))}
        {markPeak && (
          <Circle cx={shape.peak.x} cy={shape.peak.y} r={6} fill={vola.text} stroke={vola.bg} />
        )}
      </Svg>
      {months && (
        <View style={{ height: 18 }}>
          {firsts
            .filter((_, i) => i % every === 0)
            .map((c) => (
              <Text
                key={c.start}
                style={[
                  Typography.caption,
                  {
                    position: 'absolute',
                    left: `${Math.min(92, (c.x / shape.width) * 100 - 3)}%`,
                    color: vola.textMuted,
                  },
                ]}
              >
                {monthShort(c.start)}
              </Text>
            ))}
        </View>
      )}
      <View
        style={{ flexDirection: 'row', gap: Spacing.lg, justifyContent: 'center', marginTop: 8 }}
      >
        {present.map((s) => (
          <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 10, height: 10, backgroundColor: colors[s] }} />
            <Text style={[Typography.caption, { color: vola.textMuted }]}>{LABEL[s]}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
