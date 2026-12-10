import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Check } from 'lucide-react-native';
import { Button, Input, PageHeader, PressableScale, ScreenContainer } from '@/components/ui';
import { palette, spacing, typography } from '@/theme';
import { notice } from '@/lib/confirm';
import { REPORT_REASON_LABELS, useReport, type ReportReason, type ReportTarget } from '@/hooks/useSafety';

const WHAT: Record<ReportTarget, string> = {
  MESSAGE: 'this message',
  REVIEW: 'this review',
  THREAD: 'this person',
};

/** Store rule (Apple 1.2): report a message, review or person. The Weyro team reviews within 24 hours. */
export default function ReportScreen() {
  const router = useRouter();
  const { targetType, targetId } = useLocalSearchParams<{ targetType: ReportTarget; targetId: string }>();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const report = useReport();

  const submit = async () => {
    if (!reason || !targetType || !targetId) return;
    try {
      await report.mutateAsync({ targetType, targetId, reason, details: details.trim() || undefined });
      notice('Thanks for telling us', 'The Weyro team will review it within 24 hours.');
      router.back();
    } catch (e: any) {
      notice('Could not send the report', e?.message ?? 'Try again');
    }
  };

  return (
    <ScreenContainer chrome="dark" safeBottom>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <PageHeader back title="Report" subtitle={`Why are you reporting ${WHAT[targetType ?? 'MESSAGE']}?`} />
        <View style={styles.list}>
          {(Object.keys(REPORT_REASON_LABELS) as ReportReason[]).map((key) => {
            const selected = reason === key;
            return (
              <PressableScale
                key={key}
                onPress={() => setReason(key)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={REPORT_REASON_LABELS[key]}
                scaleTo={0.99}
                style={styles.row}
              >
                <Text style={[styles.rowText, selected && styles.rowTextSelected]}>{REPORT_REASON_LABELS[key]}</Text>
                {selected ? <Check size={18} color={palette.accent} strokeWidth={2} /> : null}
              </PressableScale>
            );
          })}
        </View>
        <Input
          label="Anything else we should know? (optional)"
          value={details}
          onChangeText={setDetails}
          multiline
          maxLength={1000}
        />
        <Button title="Send report" onPress={() => void submit()} disabled={!reason} loading={report.isPending} />
        <Text style={styles.note}>
          {"They won't be told who reported them. To stop someone contacting you, block them from the chat."}
        </Text>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.border,
  },
  rowText: { ...typography.body, color: palette.textPrimary },
  rowTextSelected: { color: palette.accent },
  note: { ...typography.caption, color: palette.textMuted },
});
