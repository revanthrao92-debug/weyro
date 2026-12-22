import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { EmptyState, ErrorState, PageHeader, PressableScale, ScreenContainer, Skeleton } from '@/components/ui';
import { palette, spacing, typography } from '@/theme';
import { confirmAction, notice } from '@/lib/confirm';
import { REPORT_REASON_LABELS, reportQueueNote, useAdminReports, useResolveReport, type OpenReport } from '@/hooks/useSafety';

const KIND: Record<OpenReport['targetType'], string> = { MESSAGE: 'Chat message', REVIEW: 'Review', USER: 'Person' };

/** Admin: reported content, oldest first. Store rule: handle within 24 hours. */
export default function AdminReportsScreen() {
  const { data, isLoading, isError, refetch } = useAdminReports();
  const resolve = useResolveReport();
  const items = data?.items ?? [];
  const queueNote = reportQueueNote(items.length, data?.total);

  const act = async (r: OpenReport, action: 'REMOVE_CONTENT' | 'DISMISS') => {
    const ok = await confirmAction(
      action === 'REMOVE_CONTENT' ? 'Remove this content?' : 'Dismiss this report?',
      action === 'REMOVE_CONTENT'
        ? r.targetType === 'MESSAGE'
          ? 'The message text is replaced with "Removed by Weyro".'
          : 'The review is hidden and the rating recalculated.'
        : 'Nothing changes; the report is closed.',
      action === 'REMOVE_CONTENT' ? 'Remove' : 'Dismiss',
    );
    if (!ok) return;
    try {
      await resolve.mutateAsync({ id: r.id, action });
    } catch (e: any) {
      notice('Could not update the report', e?.message ?? 'Try again');
    }
  };

  return (
    <ScreenContainer chrome="dark" safeBottom>
      <ScrollView contentContainerStyle={styles.body}>
        <PageHeader back title="Reports" subtitle="Handle each within 24 hours. For a person, suspend the account instead." />
        {isLoading ? (
          <Skeleton height={64} />
        ) : isError && !data ? (
          <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title="No open reports" message="Reports from users appear here." />
        ) : (
          <View style={styles.list}>
            {queueNote ? <Text style={styles.queueNote}>{queueNote}</Text> : null}
            {items.map((r) => (
              <View key={r.id} style={styles.row}>
                <Text style={styles.meta}>
                  {KIND[r.targetType]} · {REPORT_REASON_LABELS[r.reason]} · {new Date(r.createdAt).toLocaleString()}
                </Text>
                <Text style={styles.preview} numberOfLines={4}>{r.preview}</Text>
                {r.details ? <Text style={styles.details}>“{r.details}”</Text> : null}
                <View style={styles.actions}>
                  {r.targetType !== 'USER' ? (
                    <PressableScale onPress={() => void act(r, 'REMOVE_CONTENT')} accessibilityRole="button" accessibilityLabel="Remove content" hitSlop={8}>
                      <Text style={styles.remove}>Remove</Text>
                    </PressableScale>
                  ) : null}
                  <PressableScale onPress={() => void act(r, 'DISMISS')} accessibilityRole="button" accessibilityLabel="Dismiss report" hitSlop={8}>
                    <Text style={styles.dismiss}>Dismiss</Text>
                  </PressableScale>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  row: { gap: spacing.xs, paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.border },
  meta: { ...typography.caption, color: palette.textMuted },
  queueNote: { ...typography.caption, color: palette.textSecondary, paddingVertical: spacing.sm },
  preview: { ...typography.body, color: palette.textPrimary },
  details: { ...typography.caption, color: palette.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.lg, marginTop: spacing.xs },
  remove: { ...typography.label, color: palette.danger },
  dismiss: { ...typography.label, color: palette.textSecondary },
});
