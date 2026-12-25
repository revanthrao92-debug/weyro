import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Android 11 keeps white Back/Home icons whatever we ask for, so they get a dark strip to show on. */
export function NavStrip() {
  const insets = useSafeAreaInsets();
  if (Platform.OS !== 'android' || Platform.Version !== 30) return null;
  return <View pointerEvents="none" style={[styles.strip, { height: insets.bottom }]} />;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)' },
});
