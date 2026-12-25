import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { fontFamilyMedium, palette, spacing } from '@/theme';
import type { FieldOption } from '../serviceRequestConfig';

const MAX_SCALE = 1.4;

/** Answers as rounded boxes in rows. What is chosen is orange; `value` is a list when several can be. */
export function OptionBoxes({ options, value, onChange, perRow, wrong = false }: {
  options: FieldOption[];
  value: string | string[];
  onChange: (value: string) => void;
  perRow: 2 | 3;
  /** The answer is missing: red boxes. */
  wrong?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  // Fewer per row when a word would break in the middle. The space beside the words (page sides, gaps, box
  // sides) doesn't grow with the text: 96 for three boxes, 80 for two. Widest words: "Roadworthy" 86 in
  // three, "(aftermarket)" 97 in two.
  const columns =
    (width - 80) / Math.min(fontScale, MAX_SCALE) < 193 ? 1 : (width - 96) / fontScale < 260 ? 2 : perRow;
  const rows = Array.from({ length: Math.ceil(options.length / columns) }, (_, row) =>
    options.slice(row * columns, (row + 1) * columns),
  );
  const isChosen = (option: FieldOption) =>
    Array.isArray(value) ? value.includes(option.value) : option.value === value;
  return (
    <View style={styles.rows}>
      {rows.map((row) => (
        <View key={row[0].value} style={styles.row}>
          {row.map((option) => (
            <Pressable
              key={option.value}
              accessibilityRole="button"
              accessibilityState={{ selected: isChosen(option) }}
              accessibilityLabel={option.label}
              onPress={() => onChange(option.value)}
              className="active:opacity-80"
              style={[styles.box, wrong && styles.wrong, isChosen(option) && styles.chosen]}
            >
              <Text style={styles.text} maxFontSizeMultiplier={MAX_SCALE}>
                {/* U+2060 around the dash: "Evening (4–7)" stays on one line. U+200B after a hyphen:
                    "Pre-purchase" breaks there when it doesn't fit, not inside the word. */}
                {option.label.replace(/–/g, '\u2060–\u2060').replace(/-/g, '-\u200B')}
              </Text>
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
  wrong: { borderColor: palette.danger },
  text: {
    fontFamily: fontFamilyMedium,
    fontSize: 15,
    lineHeight: 19,
    fontWeight: '600',
    textAlign: 'center',
    color: palette.textPrimary,
  },
});
