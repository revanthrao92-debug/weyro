import { useRef } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Button, EmptyState, ErrorState, PageHeader, ScreenContainer, Skeleton } from '@/components/ui';
import { useAdminRefundBooking, useAdminRefundOrder, useAdminRefundsWaiting, type WaitingRefund } from '@/hooks/useAdmin';
import { useRefreshControl } from '@/hooks/useRefreshControl';
import { confirmAction, notice } from '@/lib/confirm';
import { palette, spacing, typography } from '@/theme';
import { formatRupees } from '@/utils/format';

/** Admin: refunds waiting for approval, oldest first. Customers are promised theirs within 24 hours. */
export default function AdminRefundsScreen() {
  const router = useRouter();
  const { data, isLoading, isError, refetch } = useAdminRefundsWaiting();
  const refreshControl = useRefreshControl(refetch);
  const refundOrder = useAdminRefundOrder();
  const refundBooking = useAdminRefundBooking();
  const busy = useRef(false);
  const items = data?.items ?? [];
  const sending = refundOrder.isPending ? refundOrder.variables : refundBooking.isPending ? refundBooking.variables : null;

  const refund = async (item: WaitingRefund) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const ok = await confirmAction(
        `Refund ${formatRupees(item.amount)}?`,
        `${item.title}, ${item.ref}. ${item.customerName} gets the money back on their original payment method. This can't be undone.`,
        'Refund',
      );
      if (!ok) return;
      await (item.kind === 'order' ? refundOrder : refundBooking).mutateAsync(item.targetId);
      notice('Refund started', `${formatRupees(item.amount)} is on its way back to the customer.`);
    } catch (e: any) {
      notice('Refund failed', e?.message || 'Check your connection and try again.');
      void refetch();
    } finally {
      busy.current = false;
    }
  };

  return (
    <ScreenContainer chrome="dark" padded={false} safeBottom>
      <ScrollView contentContainerStyle={styles.body} refreshControl={refreshControl}>
        <PageHeader back title="Refunds to approve" subtitle="Customers are promised their money within 24 hours." />
        {isLoading ? (
          <Skeleton width="100%" height={120} />
        ) : isError && !data ? (
          <ErrorState message="Check your connection and try again." onRetry={() => void refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title="Nothing to refund" message="Cancelled jobs and orders that were already paid appear here." />
        ) : (
          items.map((item) => (
            <View key={item.id} style={styles.row}>
              <Text style={styles.amount}>{formatRupees(item.amount)}</Text>
              <Text style={styles.title}>{item.title}</Text>
              <Text style={styles.meta}>
                {item.customerName}. {item.reason}
              </Text>
              <Text style={styles.meta} selectable>
                {item.ref}
              </Text>
              <Text style={item.overdue ? styles.late : styles.meta}>
                {item.overdue ? 'Late: waiting' : 'Waiting'} since{' '}
                {new Date(item.waitingSince).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
              </Text>
              {item.lastTryFailed ? <Text style={styles.late}>The last try failed. Check it in Razorpay if it fails again.</Text> : null}
              <View style={styles.actions}>
                <Button
                  title="Refund"
                  accessibilityLabel={`Refund ${formatRupees(item.amount)} to ${item.customerName}`}
                  loading={sending === item.targetId}
                  onPress={() => void refund(item)}
                  style={styles.action}
                />
                <Button
                  title="Details"
                  accessibilityLabel={`Details of ${item.ref}`}
                  variant="secondary"
                  onPress={() => router.push(`/admin-record/${item.ref}`)}
                  style={styles.action}
                />
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl },
  row: { gap: spacing.xs, paddingVertical: spacing.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  amount: { ...typography.heading, color: palette.textPrimary, fontVariant: ['tabular-nums'] },
  title: { ...typography.bodyMedium, color: palette.textPrimary },
  meta: { ...typography.caption, color: palette.textSecondary },
  late: { ...typography.caption, color: palette.danger },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  action: { flex: 1 },
});
