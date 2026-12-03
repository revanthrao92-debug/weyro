import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { useRouter } from 'expo-router';

import { PressableScale } from '@/components/ui';
import { palette, radii, spacing, typography } from '@/theme';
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
      <View style={hot.tag}>
        <Text style={hot.text}>HOT</Text>
      </View>
      <View style={styles.bandContent}>
        <Text style={styles.bandTitle}>Detail Studio</Text>
        <Text style={styles.bandMeta}>Wash, polish, ceramic, PPF</Text>
      </View>
    </PressableScale>
  );
}

const hot = StyleSheet.create({
  tag: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.lg,
    backgroundColor: palette.accent,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  text: { ...typography.captionMedium, color: palette.onAccent, letterSpacing: 1 },
});
