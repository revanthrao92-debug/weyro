import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { palette, spacing, typography } from '@/theme';

/** Damage photos as a row of thumbnails; tapping one opens it full screen. */
export function PhotoStrip({ photos }: { photos: string[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!photos.length) return null;

  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {photos.map((url, index) => (
          <Pressable
            key={`${url}-${index}`}
            onPress={() => setOpen(index)}
            accessibilityRole="imagebutton"
            accessibilityLabel={`Damage photo ${index + 1}, tap to view`}
          >
            <Image source={{ uri: url }} style={styles.thumb} contentFit="cover" />
          </Pressable>
        ))}
      </ScrollView>

      <Modal visible={open !== null} transparent animationType="fade" onRequestClose={() => setOpen(null)}>
        <View style={styles.viewer}>
          {open !== null ? (
            <Image
              source={{ uri: photos[open] }}
              style={styles.full}
              contentFit="contain"
              accessibilityLabel={`Damage photo ${open + 1} of ${photos.length}`}
            />
          ) : null}
          <Pressable
            onPress={() => setOpen(null)}
            style={styles.close}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Close photo"
          >
            <X size={24} color={palette.onPhoto} strokeWidth={2} />
          </Pressable>
          {photos.length > 1 && open !== null ? (
            <Text style={styles.count}>
              {open + 1} of {photos.length}
            </Text>
          ) : null}
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  row: { gap: spacing.sm, paddingTop: spacing.lg },
  thumb: { width: 96, height: 96, backgroundColor: palette.surfaceAlt },
  // Always dark behind a photo, in both themes.
  viewer: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.95)', justifyContent: 'center' },
  full: { width: '100%', height: '80%' },
  close: {
    position: 'absolute',
    top: 48,
    right: spacing.lg,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  count: {
    ...typography.label,
    color: palette.onPhoto,
    position: 'absolute',
    bottom: 48,
    alignSelf: 'center',
  },
});
