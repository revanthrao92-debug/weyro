import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Image } from 'expo-image';
import type { useRouter } from 'expo-router';

import { PressableScale } from '@/components/ui';
import { spacing, typography } from '@/theme';
import { styles } from './styles';

// Photo: Unsplash pRppMPh4Zho (free licence, commercial use, no credit needed), cropped locally.
export function DetailStudioBand({ router }: { router: ReturnType<typeof useRouter> }) {
  return (
    <PressableScale
      onPress={() => router.push('/requests/create?category=DETAILING')}
      accessibilityRole="button"
      accessibilityLabel="Detail Studio, hot: wash, polish, ceramic coating. Get quotes"
      style={styles.bandFull}
    >
      <Image
        source={require('../../../../assets/images/detail-studio.jpg')}
        style={styles.bandImage}
        contentFit="cover"
        transition={200}
      />
      <View style={styles.bandScrim} />
      <View style={hot.row}>
        <Text style={hot.text}>Hot</Text>
        <BlinkingDot />
      </View>
      <View style={styles.bandContent}>
        <Text style={styles.bandTitle}>Detail Studio</Text>
        <Text style={styles.bandMeta}>Wash, polish, ceramic, PPF</Text>
      </View>
    </PressableScale>
  );
}

/** A red dot that fades on and off (stays on when Reduce Motion is set). */
function BlinkingDot() {
  const reducedMotion = useReducedMotion();
  const on = useSharedValue(1);
  useEffect(() => {
    if (reducedMotion) return;
    on.value = withRepeat(withTiming(0, { duration: 700 }), -1, true);
    return () => cancelAnimation(on);
  }, [reducedMotion, on]);
  const fade = useAnimatedStyle(() => ({ opacity: on.value }));
  return <Animated.View style={[hot.dot, fade]} />;
}

const RED = '#FF2A2A';

// Red text, no box, with a light glow (user's choice).
const hot = StyleSheet.create({
  row: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  text: {
    ...typography.label,
    fontWeight: '800',
    fontSize: 16,
    letterSpacing: 0.5,
    color: RED,
    textShadowColor: 'rgba(255, 42, 42, 0.45)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 4,
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: RED },
});
