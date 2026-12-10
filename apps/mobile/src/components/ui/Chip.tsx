import { StyleSheet, Text, View } from 'react-native';
import { PressableScale } from './Motion';
import { palette, spacing, typography } from '@/theme';

export interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}

/**
 * Selectable filter/option as plain text (house rule: no pills or boxes around text). Selection is
 * shown by accent colour + a short underline + weight, so not by colour alone. 44pt touch target.
 */
export function Chip({ label, selected = false, onPress, accessibilityLabel }: ChipProps) {
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={accessibilityLabel || label}
      scaleTo={0.95}
      style={[styles.chip, selected && styles.selected]}
    >
      <Text
        style={[styles.label, selected && styles.labelSelected]}
        maxFontSizeMultiplier={2}
      >
        {label}
      </Text>
    </PressableScale>
  );
}

export interface FilterChipsProps {
  options: { label: string; value: string }[];
  value?: string;
  onChange: (value: string) => void;
}

/** Horizontal row of exclusive filter chips. */
export function FilterChips({ options, value, onChange }: FilterChipsProps) {
  return (
    <View style={styles.row}>
      {options.map((opt) => (
        <Chip
          key={opt.value}
          label={opt.label}
          selected={opt.value === value}
          onPress={() => onChange(opt.value)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.lg,
  },
  chip: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderBottomWidth: 2,
    borderBottomColor: palette.transparent,
  },
  selected: {
    borderBottomColor: palette.accent,
  },
  label: {
    ...typography.captionMedium,
    color: palette.textSecondary,
  },
  labelSelected: {
    color: palette.accent,
    fontWeight: '700',
  },
});

export default Chip;
