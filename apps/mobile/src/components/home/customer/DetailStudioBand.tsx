import { StyleSheet, Text, View } from 'react-native';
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
      <Text style={hot.text}>HOT</Text>
      <View style={styles.bandContent}>
        <Text style={styles.bandTitle}>Detail Studio</Text>
        <Text style={styles.bandMeta}>Wash, polish, ceramic, PPF</Text>
      </View>
    </PressableScale>
  );
}

// Shiny red text, no box: a red glow around the letters (user's choice).
const hot = StyleSheet.create({
  text: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.lg,
    ...typography.label,
    fontWeight: '800',
    fontSize: 16,
    letterSpacing: 2,
    color: '#FF2A2A',
    textShadowColor: 'rgba(255, 42, 42, 0.85)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 10,
  },
});
