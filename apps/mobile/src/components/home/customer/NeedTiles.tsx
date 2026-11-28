import { StyleSheet, Text, View } from 'react-native';
import { Car, ChevronRight, LifeBuoy, Package, Wrench, type LucideIcon } from 'lucide-react-native';
import type { useRouter } from 'expo-router';
import { PressableScale, Pulse, SectionHead } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { palette, radii, spacing, typography } from '@/theme';

type Tile = { label: string; detail: string; Icon: LucideIcon; go: string; urgent?: boolean };

/** "What do you need?": four rows (Repair, Maintenance and Inspection share one request form). */
const TILES: Tile[] = [
  { label: 'Repair & service', detail: 'Dents, servicing', Icon: Wrench, go: '/requests/create' },
  { label: 'Spare parts', detail: 'Genuine and used', Icon: Package, go: '/shop' },
  { label: 'Roadside SOS', detail: 'Tow, battery, tyre, fuel', Icon: LifeBuoy, go: '/sos', urgent: true },
  { label: 'Driver Go', detail: 'A driver for your car', Icon: Car, go: '/driver-go' },
];

export function NeedTiles({ router }: { router: ReturnType<typeof useRouter> }) {
  return (
    <View>
      <SectionHead title="What do you need?" />
      <View style={styles.list}>
        {TILES.map(({ label, detail, Icon, go, urgent }) => {
          const icon = <Icon size={22} color={urgent ? palette.sosIcon : palette.accent} strokeWidth={1.9} />;
          return (
            <PressableScale
              key={label}
              onPress={() => {
                if (urgent) haptics.heavy();
                router.push(go as never);
              }}
              accessibilityRole="button"
              accessibilityLabel={label}
              scaleTo={0.99}
              style={[styles.row, urgent && styles.rowUrgent]}
            >
              <View style={styles.icon}>
                {urgent ? <Pulse color={palette.sos} radius={radii.pill}>{icon}</Pulse> : icon}
              </View>
              <View style={styles.text}>
                <Text style={[styles.label, urgent && styles.labelUrgent]}>{label}</Text>
                <Text style={styles.detail} numberOfLines={1}>
                  {detail}
                </Text>
              </View>
              <ChevronRight size={18} color={palette.textMuted} strokeWidth={1.8} />
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

// Open rows separated by hairlines (no boxes).
const styles = StyleSheet.create({
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 64,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  // SOS keeps its urgency with a thin edge instead of a red box.
  rowUrgent: { borderLeftWidth: 2, borderLeftColor: palette.sos, paddingLeft: spacing.md },
  icon: { width: 28, alignItems: 'center' },
  text: { flex: 1 },
  label: { ...typography.bodyMedium, color: palette.textPrimary },
  labelUrgent: { color: palette.sosIcon },
  detail: { ...typography.label, color: palette.textMuted, marginTop: 2 },
});
