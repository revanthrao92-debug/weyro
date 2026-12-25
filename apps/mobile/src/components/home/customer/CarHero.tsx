import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  type SharedValue,
} from 'react-native-reanimated';
import { ArrowRight, ChevronRight, MapPin } from 'lucide-react-native';
import type { useRouter } from 'expo-router';
import { PressableScale, Skeleton } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { palette, radii, spacing, typography, displayFamily } from '@/theme';
import type { Vehicle } from '@/hooks/useProfile';
import { HERO_IMAGE, HERO_SIZE } from './shared';

// The top image keeps its own shape on every screen, so nothing is cropped; capped for wide windows.
const HERO_RATIO = HERO_SIZE.height / HERO_SIZE.width;
const HERO_MAX_HEIGHT = 420;

/**
 * "Your car": the customer's own car first, with the one main action. The
 * photo drifts slower than the page and stretches on pull-down.
 */
export function CarHero({ router, vehicle, loading, locationLabel, onLocationPress, scrollY }: {
  router: ReturnType<typeof useRouter>;
  vehicle?: Vehicle;
  /** Cars not known yet: don't ask someone who has one to add it. */
  loading: boolean;
  locationLabel?: string;
  onLocationPress: () => void;
  scrollY: SharedValue<number>;
}) {
  const { width } = useWindowDimensions();
  const hasCar = Boolean(vehicle) || loading;
  const height = Math.min(Math.round(width * HERO_RATIO), HERO_MAX_HEIGHT);
  const image = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(scrollY.value, [-120, 0, height], [-40, 0, height * 0.35], Extrapolation.CLAMP) },
      { scale: interpolate(scrollY.value, [-120, 0], [1.2, 1], Extrapolation.CLAMP) },
    ],
  }));

  return (
    <View style={styles.wrap}>
      <View style={[styles.photo, { height }]}>
        <Animated.View style={[StyleSheet.absoluteFill, image]}>
          {/* contain: the whole picture on every screen, centred on its own studio white. */}
          <Image source={HERO_IMAGE} style={StyleSheet.absoluteFill} contentFit="contain" accessible={false} />
        </Animated.View>
      </View>

      {/* Below the photo, not on it: no shade needed, so the picture shows every detail. */}
      <View>
        <Text style={styles.kicker}>{hasCar ? 'Your car' : 'Add your car to get started'}</Text>
        {loading ? (
          <Skeleton width="65%" height={34} style={{ marginTop: 2 }} />
        ) : (
          <Text style={styles.name} numberOfLines={2}>
            {vehicle ? `${vehicle.make} ${vehicle.model}` : 'Your vehicle'}
          </Text>
        )}
        {vehicle ? <Text style={styles.plate}>{vehicle.registrationNumber}</Text> : null}
      </View>

      <PressableScale
        onPress={onLocationPress}
        accessibilityRole="button"
        accessibilityLabel="Change location"
        scaleTo={0.98}
        style={styles.location}
      >
        <MapPin size={16} color={palette.textMuted} strokeWidth={1.8} />
        <Text style={styles.locationText} numberOfLines={2}>
          {locationLabel || 'Set your location'}
        </Text>
        <ChevronRight size={16} color={palette.textMuted} strokeWidth={1.8} />
      </PressableScale>

      <PressableScale
        onPress={() => {
          haptics.tap();
          router.push(hasCar ? '/requests/create' : '/vehicles');
        }}
        accessibilityRole="button"
        accessibilityLabel={hasCar ? 'Get help with your car' : 'Add your car'}
        scaleTo={0.97}
        style={styles.cta}
      >
        <Text style={styles.ctaText}>{hasCar ? 'Get help with your car' : 'Add your car'}</Text>
        <ArrowRight size={18} color={palette.onPrimaryButton} strokeWidth={2} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: spacing.lg, gap: spacing.md },
  // Edge to edge (cancels the side margin), square corners.
  // Studio white in both themes: the picture's own background, so wide screens show no seams.
  photo: { marginHorizontal: -spacing.lg, overflow: 'hidden', backgroundColor: '#FFFFFF' },
  kicker: { ...typography.captionMedium, color: palette.textMuted },
  name: { fontFamily: displayFamily, fontSize: 28, lineHeight: 34, color: palette.textPrimary, marginTop: 2 },
  plate: { ...typography.caption, color: palette.textMuted, letterSpacing: 1, marginTop: 2 },
  location: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  locationText: { ...typography.caption, color: palette.textSecondary, flex: 1 },
  cta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    minHeight: 52,
    borderRadius: radii.md,
    backgroundColor: palette.primaryButton,
  },
  ctaText: { ...typography.bodyMedium, color: palette.onPrimaryButton },
});
