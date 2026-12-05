import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import type { useRouter } from 'expo-router';
import { PressableScale, SectionHead } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { palette, spacing, typography } from '@/theme';
import { DriverIllustration } from './DriverIllustration';
import { SERVICES } from './shared';

const GAP = spacing.md;
/** The part fills this share of its tile, so it sits inside the solid middle of the soft light. */
const PART_SCALE = 0.78;
/** Pictures are 480 px: past this size they'd look soft, so wide screens get more columns instead. */
const MAX_TILE = 180;

/**
 * "What do you need?": six tiles (five while Driver Go is switched off), three across; a short last
 * row is centred, so no empty slot shows. No frames or squares: each photo floats on a soft
 * studio light that fades into the page (invisible on the light theme, a spotlight on the dark one),
 * like the parts in the hero picture, with the name underneath.
 */
export function NeedTiles({ router }: { router: ReturnType<typeof useRouter> }) {
  const [width, setWidth] = useState(0);
  // Three across on phones; all six in one row on wide screens (tablet, web).
  const columns = width >= 640 ? 6 : 3;
  const tile = width ? Math.min(MAX_TILE, Math.floor((width - GAP * (columns - 1)) / columns)) : 0;
  // Small phones: slightly smaller text, so "Roadside SOS" still fits on one line.
  const compact = tile > 0 && tile < 100;

  return (
    <View>
      <SectionHead title="What do you need?" />
      <View style={styles.grid} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {tile > 0 &&
          SERVICES.map((service) => (
            <PressableScale
              key={service.label}
              onPress={() => {
                if (service.urgent) haptics.heavy();
                else haptics.tap();
                router.push(service.go as never);
              }}
              accessibilityRole="button"
              accessibilityLabel={service.label}
              accessibilityHint={service.detail}
              scaleTo={0.96}
              style={{ width: tile }}
            >
              <View style={[styles.square, { width: tile, height: tile }]}>
                <StudioLight size={tile} id={`studio-light-${service.label.replace(/\W+/g, '-')}`} />
                {/* Own layer above the light: on the web an absolutely placed layer otherwise covers it. */}
                <View style={styles.subject}>
                  {service.illustration ? (
                    <DriverIllustration size={Math.round(tile * 0.88)} />
                  ) : (
                    <Image
                      source={service.image}
                      style={{ width: tile * PART_SCALE, height: tile * PART_SCALE }}
                      contentFit="contain"
                      accessible={false}
                    />
                  )}
                </View>
              </View>
              <Text style={[styles.label, compact && styles.labelCompact]} numberOfLines={1}>
                {service.label}
              </Text>
              <Text style={[styles.detail, compact && styles.detailCompact]} numberOfLines={2}>
                {service.detail}
              </Text>
            </PressableScale>
          ))}
      </View>
    </View>
  );
}

/** Solid white in the middle, fading smoothly to nothing at the edge: no hard edge on any background. */
function StudioLight({ size, id }: { size: number; id: string }) {
  return (
    <Svg width={size} height={size} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <RadialGradient id={id} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#FFFFFF" stopOpacity={1} />
          <Stop offset="0.62" stopColor="#FFFFFF" stopOpacity={1} />
          <Stop offset="0.81" stopColor="#FFFFFF" stopOpacity={0.5} />
          <Stop offset="1" stopColor="#FFFFFF" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width={size} height={size} fill={`url(#${id})`} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: GAP, rowGap: spacing.lg },
  square: { alignItems: 'center', justifyContent: 'center' },
  subject: { position: 'relative', zIndex: 1 },
  label: {
    ...typography.bodyMedium,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: '600',
    color: palette.textPrimary,
    textAlign: 'center',
    marginTop: spacing.sm,
  },
  labelCompact: { fontSize: 12.5, lineHeight: 16 },
  detail: { ...typography.label, fontSize: 12, lineHeight: 16, color: palette.textMuted, textAlign: 'center', marginTop: 2 },
  detailCompact: { fontSize: 11, lineHeight: 14 },
});
