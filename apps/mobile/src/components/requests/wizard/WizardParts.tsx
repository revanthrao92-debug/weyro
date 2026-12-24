import { Text, View } from 'react-native';
import { AlertTriangle, MapPin } from 'lucide-react-native';
import { type PickedLocation } from '@/maps';
import { palette } from '@/theme';

import { styles } from './wizardStyles';

export function SavedPlace({
  place,
  detail,
}: {
  place: PickedLocation;
  detail: string;
}) {
  return (
    <View style={styles.savedPlace}>
      <View style={styles.savedIcon}>
        <MapPin size={15} color={palette.accent} strokeWidth={2} />
      </View>
      <View style={styles.savedText}>
        <Text style={styles.savedTitle}>
          {place.label ? `Pickup near ${place.label}` : 'Pickup location'}
        </Text>
        <Text style={styles.savedAddress}>{place.address}</Text>
        <Text style={styles.savedDetail}>{detail}</Text>
      </View>
    </View>
  );
}

export function Banner({ message }: { message: string }) {
  return (
    <View style={styles.banner}>
      <AlertTriangle size={15} color={palette.danger} strokeWidth={2} />
      <Text style={styles.bannerText}>{message}</Text>
    </View>
  );
}
