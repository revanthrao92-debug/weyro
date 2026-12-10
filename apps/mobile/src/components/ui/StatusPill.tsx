import { StyleSheet, Text, View } from 'react-native';
import { statusColors, StatusTone, typography } from '@/theme';

export interface StatusPillProps {
  /** Human-readable status text — never rely on color alone. */
  label: string;
  tone?: StatusTone;
}

/**
 * Compact status indicator. Color is ALWAYS paired with a text label so status
 * is never conveyed by color alone (WCAG). Tones map to muted theme colors.
 */
export function StatusPill({ label, tone = 'neutral' }: StatusPillProps) {
  const { fg } = statusColors[tone];
  // Coloured text only: no box, no dot (the words carry the meaning, the colour supports it).
  return (
    <View style={styles.pill} accessibilityRole="text" accessibilityLabel={`Status: ${label}`}>
      <Text style={[styles.text, { color: fg }]} maxFontSizeMultiplier={2}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { alignSelf: 'flex-start', paddingVertical: 2 },
  text: { ...typography.label, fontWeight: '600' },
});

export default StatusPill;
