import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { fontFamilyMedium, palette, spacing } from '@/theme';
import type { FieldOption } from '../serviceRequestConfig';

/** Answers as rounded boxes in rows. The chosen one is orange. */
export function OptionBoxes({ options, value, onChange, perRow }: {
  options: FieldOption[];
  value: string;
  onChange: (value: string) => void;
  perRow: 2 | 3;
}) {
  const { width, fontScale } = useWindowDimensions();
  // Three don't fit a very small phone or large text: "Emergency" would break in the middle.
  const columns = width / fontScale < 330 ? 2 : perRow;
  const rows = Array.from({ length: Math.ceil(options.length / columns) }, (_, row) =>
    options.slice(row * columns, (row + 1) * columns),
  );
  return (
    <View style={styles.rows}>
      {rows.map((row) => (
        <View key={row[0].value} style={styles.row}>
          {row.map((option) => (
            <Pressable
              key={option.value}
              accessibilityRole="button"
              accessibilityState={{ selected: option.value === value }}
              accessibilityLabel={option.label}
              onPress={() => onChange(option.value)}
              className="active:opacity-80"
              style={[styles.box, option.value === value && styles.chosen]}
            >
              <Text style={styles.text} maxFontSizeMultiplier={1.4}>{option.label}</Text>
            </Pressable>
          ))}
          {/* Keeps a short last row the same width as the rows above. */}
          {Array.from({ length: columns - row.length }, (_, index) => <View key={index} style={styles.gap} />)}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  // Same side padding plus border as a box, or the real boxes come out wider.
  gap: { flex: 1, paddingHorizontal: 4 },
  box: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
    paddingVertical: spacing.xs,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: palette.borderStrong,
    backgroundColor: palette.surface,
  },
  chosen: { borderColor: palette.primaryButton, backgroundColor: palette.accentSoftBg },
  text: {
    fontFamily: fontFamilyMedium,
    fontSize: 15,
    lineHeight: 19,
    fontWeight: '600',
    textAlign: 'center',
    color: palette.textPrimary,
  },
});
