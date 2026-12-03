import { Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { useRouter } from 'expo-router';

import { PressableScale } from '@/components/ui';
import { styles } from './styles';

// Photo: Unsplash pRppMPh4Zho (free licence, commercial use, no credit needed), cropped locally.
export function DetailStudioBand({ router }: { router: ReturnType<typeof useRouter> }) {
  return (
    <PressableScale
      onPress={() => router.push('/requests/create?category=DETAILING')}
      accessibilityRole="button"
      accessibilityLabel="Detail Studio: wash, polish, ceramic coating. Get quotes"
      style={styles.bandFull}
    >
      <Image
        source={require('../../../../assets/images/detail-studio.jpg')}
        style={styles.bandImage}
        contentFit="cover"
        transition={200}
      />
      <View style={styles.bandScrim} />
      <View style={styles.bandContent}>
        <Text style={styles.bandTitle}>Detail Studio</Text>
        <Text style={styles.bandMeta}>Wash, polish, ceramic, PPF · at the studio or your door</Text>
      </View>
    </PressableScale>
  );
}
