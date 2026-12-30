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
import {
  columnOn,
  ridge,
  RIDGE_LAYERS,
  svgPoints,
  type RecapWeek,
  type RidgeSport,
} from '@/lib/recapRidge';
import { monthShort } from '@/lib/recapStory';

const LABEL: Record<RidgeSport, string> = { bjj: 'Mat', strength: 'Bar', running: 'Road' };
const SIZE = { width: 360, rise: 260, ground: 40 };
const MARK_RADIUS = 6;
// Its radius and a little for the outline.
const MARK_ROOM = MARK_RADIUS + 2;
/** Closer than this, two month names run into each other. */
const LABEL_GAP = 40;

export function RidgeArt({
  weeks,
  markPeak = false,
  months = false,
  silhouette = false,
  lit,
  markDay,
  rise = SIZE.rise,
  ground = SIZE.ground,
  fixedText = false,
}: {
  weeks: RecapWeek[];
  markPeak?: boolean;
  months?: boolean;
  /** One flat off-white shape, with no sports and no key. */
  silhouette?: boolean;
  /** One sport in its colour and the rest greyed, with no key: the card names it. */
  lit?: RidgeSport;
  /** A `YYYY-MM-DD` day whose week gets a dot, if the mountain has that week. */
  markDay?: string;
  rise?: number;
  ground?: number;
  /** For an exported image, which must not grow with the phone's text size. */
  fixedText?: boolean;
}) {
  const shape = ridge(weeks, { width: SIZE.width, rise, ground });
  if (!shape) return null;
  const colors = ridgeColors(isMono);
  const marked = markPeak ? shape.peak : markDay ? columnOn(shape.columns, markDay) : undefined;
  // The biggest week reaches the top of the drawing, so a dot on it needs room
  // above or its upper half is cut off.
  const headroom = marked ? MARK_ROOM : 0;
  const present = RIDGE_LAYERS.filter((s) => weeks.some((w) => w[`${s}_min`] > 0));
  // With none of the lit sport to draw, greying the rest would leave nothing
  // to see.
  const greys = (s: RidgeSport) => lit !== undefined && present.includes(lit) && s !== lit;
  // The first drawn week of each month, thinned so labels never collide.
  const firsts = shape.columns.filter(
    (c, i) => i === 0 || monthShort(c.start) !== monthShort(shape.columns[i - 1].start),
  );
  const labels: typeof firsts = [];
  for (const c of firsts) {
    const before = labels[labels.length - 1];
    if (!before || c.x - before.x >= LABEL_GAP) labels.push(c);
  }

  return (
    // The card's sentence says all of this; the drawing is not read out.
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg
        testID="ridge-svg"
        width="100%"
        // The sides too: in a long year the first and last weeks are closer to
        // the edge than the dot is wide.
        viewBox={`${-headroom} ${-headroom} ${shape.width + 2 * headroom} ${shape.height + headroom}`}
        style={{ aspectRatio: (shape.width + 2 * headroom) / (shape.height + headroom) }}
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
            <Polygon
              key={l.sport}
              testID={`ridge-${l.sport}`}
              points={svgPoints(l.points)}
              fill={silhouette ? vola.text : greys(l.sport) ? vola.line : colors[l.sport]}
            />
          ))}
        {!silhouette &&
          shape.layers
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
        {marked && (
          <Circle
            testID="ridge-mark"
            cx={marked.x}
            cy={marked.y}
            r={MARK_RADIUS}
            fill={vola.text}
            stroke={vola.bg}
          />
        )}
      </Svg>
      {months && (
        <View style={{ height: 18 }}>
          {labels.map((c) => (
            <Text
              key={c.start}
              maxFontSizeMultiplier={1.3}
              allowFontScaling={!fixedText}
              style={[
                Typography.meta,
                {
                  position: 'absolute',
                  left: `${Math.min(92, ((c.x + headroom) / (shape.width + 2 * headroom)) * 100 - 3)}%`,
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
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: Spacing.lg,
          justifyContent: 'center',
          marginTop: 8,
        }}
      >
        {(silhouette || lit ? [] : present).map((s) => (
          <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View style={{ width: 10, height: 10, backgroundColor: colors[s] }} />
            <Text allowFontScaling={!fixedText} style={[Typography.meta, { color: vola.textMuted }]}>
              {LABEL[s]}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
