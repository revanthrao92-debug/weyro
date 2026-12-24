import { type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { PressableScale } from '@/components/ui';
import { palette, spacing, typography } from '@/theme';

/** Icon, label, detail and arrow: one shortcut on a dashboard. Screen readers hear the detail too. */
export function ActionRow({ icon, label, detail, onPress }: { icon: ReactNode; label: string; detail: string; onPress: () => void }) {
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${detail}`} scaleTo={0.99} style={styles.row}>
      <View style={styles.icon}>{icon}</View>
      <View style={styles.text}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.detail}>{detail}</Text>
      </View>
      <ChevronRight size={16} color={palette.textMuted} strokeWidth={1.8} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 60,
    paddingVertical: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  icon: { width: 24, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  label: { ...typography.bodyMedium, color: palette.textPrimary },
  detail: { ...typography.caption, color: palette.textMuted, marginTop: 2 },
});
