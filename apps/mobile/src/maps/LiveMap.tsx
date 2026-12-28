import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MapSurface } from './MapSurface';
import { hasMapAccess } from './config';
import { centerOf, fitZoom, type LatLng } from './geo';
import { palette, spacing, typography } from '@/theme';

const HEIGHT = 220;

/**
 * Customer: where the garage or tow truck is now, and where it is going. Moves when `from` changes.
 * shortcut: two pins, no road line (one paid Mapbox call per position); add useDirections if asked.
 */
export function LiveMap({ from, to, who, place, title, line }: {
  from: LatLng;
  to: LatLng;
  who: string;
  place: string;
  title: string;
  line: string;
}) {
  const [width, setWidth] = useState(0);
  return (
    <View>
      {hasMapAccess ? (
        <View
          style={styles.map}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          accessible
          accessibilityRole="image"
          accessibilityLabel={`Map with ${who} and ${place}`}
        >
          <MapSurface
            center={centerOf([from, to])}
            zoom={fitZoom([from, to], width, HEIGHT, 44)}
            interactive={false}
            markers={[
              { id: 'to', coordinate: to, kind: 'dropoff' },
              { id: 'from', coordinate: from },
            ]}
          />
        </View>
      ) : null}
      <Text style={styles.title} accessibilityLiveRegion="polite">{title}</Text>
      <Text style={styles.line}>{line}</Text>
      {hasMapAccess ? (
        <Text style={styles.line}>
          <Text style={styles.who}>Orange pin: {who}.</Text> Black pin: {place}.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  map: { height: HEIGHT, marginTop: spacing.md, borderWidth: 1, borderColor: palette.border },
  title: { ...typography.bodyMedium, color: palette.textPrimary, marginTop: spacing.sm },
  line: { ...typography.caption, color: palette.textSecondary, marginTop: spacing.xs },
  who: { color: palette.accent },
});
