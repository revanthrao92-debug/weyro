import { useEffect, useState } from 'react';
import { haptics } from '@/lib/haptics';
import {
  Linking,
  View,
  Text,
  ScrollView,
  StyleSheet,
} from 'react-native';
import { titleize as labelize, bookingStatusTone as statusTone, formatRupees, refOf, plural } from '@/utils/format';
import { reachedStatus } from '@/utils/jobSteps';
import { refundWaitingText } from '@/utils/refunds';
import { palette, spacing, typography } from '@/theme';
import { useLocalSearchParams, useIsFocused, useRouter } from 'expo-router';
import { useBooking, useUpdateBookingStatus } from '@/hooks/useBookings';
import { useOpenChat } from '@/hooks/useChatThreads';
import { usePay } from '@/hooks/usePayment';
import { useAuth } from '@/hooks/useAuth';
import {
  ScreenContainer,
  Button,
  StatusPill,
  Skeleton,
  EmptyState,
  BackButton,
  ButtonRow,
  DrawCheck,
  PopIn,
  FadeSlideIn,
  SectionHead,
  PageHeader,
} from '@/components/ui';
import { notice } from '@/lib/confirm';

/** Reference-screen step order; chained from booking mutation timestamps. */
const TIMELINE: { key: string; label: string }[] = [
  { key: 'CONFIRMED', label: 'Confirmed' },
  { key: 'PROVIDER_EN_ROUTE', label: 'Provider en route' },
  { key: 'IN_PROGRESS', label: 'In progress' },
  { key: 'COMPLETED', label: 'Completed' },
];

type BookingDetailParams = { id: string; confirmed?: string };




export default function BookingDetailScreen() {
  const { id, confirmed } = useLocalSearchParams<BookingDetailParams>();
  const router = useRouter();
  // One-time banner: remember it for this visit, then drop the param so coming
  // back later (or a re-render) doesn't announce "just confirmed" again.
  const [justConfirmed] = useState(confirmed === '1');
  useEffect(() => {
    if (confirmed === '1') router.setParams({ confirmed: undefined });
  }, [confirmed, router]);
  const { data: booking, isLoading, isError } = useBooking(id || '', useIsFocused());
  const updateStatus = useUpdateBookingStatus();
  const openChat = useOpenChat();
  const { role, customerProfile } = useAuth();
  const [confirmingCancel, setConfirmingCancel] = useState(false);


  if (isLoading) {
    return (
      <ScreenContainer chrome="dark" safeBottom>
        <BackButton />
        <Skeleton width="55%" height={26} style={{ marginTop: spacing.md }} />
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} width="100%" height={12} style={{ marginTop: spacing.md }} />
        ))}
      </ScreenContainer>
    );
  }

  if (isError || !booking) {
    return (
      <ScreenContainer chrome="dark" safeBottom>
        <BackButton />
        <EmptyState
          title="Booking not found"
          message="This booking may have been removed."
        />
      </ScreenContainer>
    );
  }

  // Status moves are provider actions (the API rejects them from customers).
  const isProvider = role === 'PROVIDER' || role === 'BOTH';
  const isDropOff = booking.quotation?.deliveryMethod === 'PICKUP';
  const canUpdate =
    isProvider &&
    (booking.status === 'CONFIRMED' ||
    booking.status === 'PROVIDER_EN_ROUTE' ||
    booking.status === 'IN_PROGRESS');

  const nextStatus = (() => {
    switch (booking.status) {
      case 'CONFIRMED': return isDropOff ? 'IN_PROGRESS' : 'PROVIDER_EN_ROUTE';
      case 'PROVIDER_EN_ROUTE': return 'IN_PROGRESS';
      case 'IN_PROGRESS': return 'COMPLETED';
      default: return null;
    }
  })();

  // The API lets the customer cancel until work starts (CONFIRMED / PROVIDER_EN_ROUTE).
  const canCustomerCancel =
    !isProvider && (booking.status === 'CONFIRMED' || booking.status === 'PROVIDER_EN_ROUTE');

  const handleMessage = async () => {
    try {
      const thread = await openChat.mutateAsync({
        providerId: booking.providerId,
        requestId: booking.quotation?.request?.id,
      });
      router.push(`/messages/${thread.id}`);
    } catch (e: any) {
      notice('Could not open the chat', e?.message || 'Please try again.');
    }
  };

  const handleCancel = async () => {
    try {
      await updateStatus.mutateAsync({
        id: booking.id,
        status: 'CANCELLED',
        trackingNumber: undefined,
        carrierName: undefined,
      });
      haptics.warning();
      setConfirmingCancel(false);
    } catch (e: any) {
      notice('Failed', e.message || 'Unable to cancel booking');
    }
  };

  const handleUpdateStatus = async () => {
    if (!nextStatus) return;
    try {
      await updateStatus.mutateAsync({
        id: booking.id,
        status: nextStatus,
        trackingNumber: undefined,
        carrierName: undefined,
      });
    } catch (e: any) {
      notice('Failed', e.message || 'Unable to update status');
    }
  };

  return (
    <ScreenContainer chrome="dark" safeBottom padded={false}>
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <PageHeader back title={booking.quotation?.request?.title ?? 'Booking'}>
          <View style={styles.metaRow}>
            <StatusPill label={labelize(booking.status)} tone={statusTone(booking.status)} />
            <Text style={styles.date}>
              Booking {refOf(booking)}, {new Date(booking.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
            </Text>
          </View>
        </PageHeader>

        {justConfirmed && booking.status === 'CONFIRMED' ? (
          <View style={styles.confirmedBanner} accessibilityRole="alert">
            <DrawCheck size={28} color={palette.statusDone} />
            <Text style={styles.confirmedText}>
              Booking confirmed with {booking.provider?.businessName ?? 'your provider'}
            </Text>
          </View>
        ) : null}

        {!isProvider ? <PaymentSection booking={booking} /> : null}

        {booking.dropOffAddress ? (
          <>
            <SectionHead title={booking.quotation?.request?.category === 'SPARE_PART' ? 'Collect the part from' : 'Take your car to'} />
            <Text style={styles.dropOff} selectable>
              {booking.dropOffAddress}
            </Text>
            <Button
              title="Open in maps"
              variant="secondary"
              onPress={() =>
                void Linking.openURL(
                  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(booking.dropOffAddress ?? '')}`,
                )
              }
              style={styles.message}
            />
          </>
        ) : null}

        <SectionHead title="Progress" />
        <BookingTimeline booking={booking} />
        {!isDropOff && booking.status !== 'COMPLETED' && booking.status !== 'CANCELLED' ? (
          <>
            <RouteMapCard />
            <Text style={styles.note}>
              Live provider location is not available yet. The timeline updates as the
              status changes.
            </Text>
          </>
        ) : null}

        {booking.provider ? (
          <>
            <SectionHead title="Provider" />
            <View style={styles.spec}>
              <View style={styles.specRow}>
                <Text style={styles.specLabel}>Provider</Text>
                <View style={styles.providerValue}>
                  {booking.provider.verificationStatus === 'VERIFIED' ? (
                    <StatusPill label="Verified" tone="success" />
                  ) : null}
                  <Text style={styles.specValue}>{booking.provider.businessName}</Text>
                </View>
              </View>
              <View style={[styles.specRow, styles.divider]}>
                <Text style={styles.specLabel}>Rating</Text>
                <Text style={styles.specValue}>
                  ★ {Number(booking.provider.avgRating ?? 0).toFixed(1)}{' '}
                  <Text style={styles.specMuted}>({plural(booking.provider.totalReviews, 'review')})</Text>
                </Text>
              </View>
              <View style={[styles.specRow, styles.divider]}>
                <Text style={styles.specLabel}>Completed jobs</Text>
                <Text style={styles.specValue}>{booking.provider.completedJobs}</Text>
              </View>
            </View>
            {customerProfile?.id === booking.customerId ? (
              <Button
                title={`Message ${booking.provider.businessName}`}
                variant="secondary"
                loading={openChat.isPending}
                onPress={() => void handleMessage()}
                style={styles.message}
              />
            ) : null}
          </>
        ) : null}

        <SectionHead title="Details" />
        <View style={styles.spec}>
          {booking.customer ? (
            <View style={styles.specRow}>
              <Text style={styles.specLabel}>Customer</Text>
              <Text style={styles.specValue}>
                {booking.customer.firstName} {booking.customer.lastName}
              </Text>
            </View>
          ) : null}
          <View style={[styles.specRow, booking.customer ? styles.divider : undefined]}>
            <Text style={styles.specLabel}>Scheduled</Text>
            <Text style={styles.specValue}>
              {booking.scheduledAt
                ? new Date(booking.scheduledAt).toLocaleString()
                : 'Not scheduled'}
            </Text>
          </View>
          {booking.payments?.[0] ? (
            <View style={[styles.specRow, styles.divider]}>
              <Text style={styles.specLabel}>Payment</Text>
              <Text style={styles.specValue}>
                {formatRupees(booking.payments[0].amount)} ·{' '}
                {labelize(booking.payments[0].status)}
              </Text>
            </View>
          ) : null}
        </View>

        {canUpdate && nextStatus ? (
          <View style={styles.actions}>
            <Button
              title={
                booking.status === 'CONFIRMED'
                  ? isDropOff
                    ? 'Mark in progress'
                    : 'Mark en route'
                  : booking.status === 'PROVIDER_EN_ROUTE'
                    ? 'Mark in progress'
                    : 'Mark completed'
              }
              onPress={handleUpdateStatus}
              variant="primary"
            />
          </View>
        ) : null}

        {canCustomerCancel ? (
          <View style={styles.actions}>
            {confirmingCancel ? (
              <>
                <Text style={styles.note}>Cancel this booking? This can&apos;t be undone.</Text>
                <ButtonRow>
                  <Button
                    title="Keep booking"
                    variant="secondary"
                    onPress={() => setConfirmingCancel(false)}
                    style={styles.flex}
                  />
                  <Button
                    title="Cancel booking"
                    variant="destructive"
                    loading={updateStatus.isPending}
                    onPress={() => void handleCancel()}
                    style={styles.flex}
                  />
                </ButtonRow>
              </>
            ) : (
              <Button
                title="Cancel booking"
                variant="destructive"
                onPress={() => setConfirmingCancel(true)}
              />
            )}
          </View>
        ) : null}
      </ScrollView>
    </ScreenContainer>
  );
}


const BookingTimeline = ({ booking }: { booking: any }) => {
  // Status seen on open; only a later change (polled) animates the active dot.
  const [firstStatus] = useState<string>(booking.status);
  // Drop-off repairs have no en-route leg (see app/job/[id].tsx).
  const enRoute = booking.quotation?.deliveryMethod !== 'PICKUP';
  // "done" = everything before the current status index in the flow order
  const flowOrder = ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS', 'COMPLETED'];
  const currentIndex = flowOrder.indexOf(reachedStatus(booking));
  const doneMap = flowOrder.reduce<Record<string, boolean>>((acc, key, i) => {
    acc[key] = currentIndex >= i && currentIndex >= 0;
    return acc;
  }, {});
  const steps = TIMELINE.filter((t) => enRoute || t.key !== 'PROVIDER_EN_ROUTE');
  // Cancelled: only what really happened, then that it was cancelled. Nothing more is coming.
  const shown =
    booking.status === 'CANCELLED'
      ? [...steps.filter((t) => doneMap[t.key]), { key: 'CANCELLED', label: 'Cancelled' }]
      : steps;
  const timestamps: Record<string, string | undefined> = {
    CONFIRMED: booking.createdAt,
    IN_PROGRESS: booking.startedAt,
    PROVIDER_EN_ROUTE: booking.providerLocationUpdatedAt,
    COMPLETED: booking.completedAt ?? (booking.status === 'COMPLETED' ? booking.updatedAt : undefined),
  };

  return (
    <View style={tlm.container}>
      {shown.map((step, i) => {
        const done = doneMap[step.key] ?? false;
        const isLast = i === shown.length - 1;
        const active = step.key === booking.status && booking.status !== 'COMPLETED';
        const time = timestamps[step.key];
        return (
          <FadeSlideIn key={step.key} delay={i * 70}>
            <View style={tlm.row}>
              <View style={{ alignItems: 'center' }}>
                {active ? (
                  <PopIn key={booking.status} play={booking.status !== firstStatus}>
                    <View style={[tlm.dot, done && tlm.dotDone, tlm.dotActive]} />
                  </PopIn>
                ) : (
                  <View style={[tlm.dot, done && tlm.dotDone]} />
                )}
                {!isLast && (
                  <View style={[tlm.line, done && tlm.lineDone]} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[tlm.label, done && tlm.labelDone, active && tlm.labelActive]}>
                  {step.label}
                </Text>
                {time ? (
                  <Text style={tlm.time}>
                    {new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </Text>
                ) : null}
              </View>
            </View>
          </FadeSlideIn>
        );
      })}
    </View>
  );
};

const tlm = StyleSheet.create({
  container: { marginTop: spacing.md, paddingHorizontal: spacing.xs },
  row: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.lg,
    minHeight: 44,
  },
  dot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: palette.textMuted,
    backgroundColor: palette.surface,
  },
  dotDone: { borderColor: palette.accent, backgroundColor: palette.accent },
  dotActive: { borderColor: palette.accent },
  line: { position: 'absolute', top: 22, bottom: -24, width: 2, backgroundColor: palette.border },
  lineDone: { backgroundColor: palette.accent },
  label: { ...typography.caption, color: palette.textMuted },
  labelDone: { color: palette.textPrimary },
  labelActive: { ...typography.captionMedium, color: palette.accent },
  time: { ...typography.label, color: palette.textSecondary },
});


const RouteMapCard = () => (
  <View style={mapCard.wrap}>
    {/* stylised route-path graphic panel (live maps dependency not present) */}
    <View style={mapCard.inner}>
      <View style={mapCard.bgLine} />
      <View style={mapCard.bgLine2} />
      <View style={mapCard.route} />
      <View style={[mapCard.pinStart]} />
      <View style={[mapCard.pinEnd]} />
    </View>
  </View>
);

const mapCard = StyleSheet.create({
  wrap: {
    marginTop: spacing.md,
    overflow: 'hidden',
    height: 150,
    borderWidth: 1,
    borderColor: palette.border,
  },
  inner: {
    ...{ width: '100%', height: '100%' },
    backgroundColor: palette.surfaceAlt,
    position: 'relative',
  },
  bgLine: { width: '100%', height: 1, backgroundColor: palette.border, position: 'absolute', top: 40 },
  bgLine2: { height: '100%', width: 1, backgroundColor: palette.border, position: 'absolute', left: 96 },
  route: {
    position: 'absolute',
    top: 70,
    left: 40,
    width: 180,
    height: 2,
    backgroundColor: palette.accent,
    transform: [{ rotate: '-12deg' }],
  },
  pinStart: {
    position: 'absolute',
    top: 66,
    left: 46,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: palette.textPrimary,
  },
  pinEnd: {
    position: 'absolute',
    right: 24,
    top: 34,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: palette.accent,
  },
});


/** Payment for this booking: pay now, or where the money is. Customer only. */
function PaymentSection({ booking }: { booking: NonNullable<ReturnType<typeof useBooking>['data']> }) {
  const pay = usePay();
  const payment = booking.payments?.[0];
  const amount = formatRupees(payment?.amount ?? booking.quotation?.totalCost ?? 0);
  const status = payment?.status ?? 'PENDING';
  const open = ['CONFIRMED', 'PROVIDER_EN_ROUTE', 'IN_PROGRESS'].includes(booking.status);

  const startPayment = async () => {
    try {
      const outcome = await pay.mutateAsync({ bookingId: booking.id });
      if (outcome === 'paid') {
        haptics.success();
        notice('Payment received', `${amount} is held safely by Weyro until the job is complete.`);
      } else if (outcome === 'failed') {
        notice("Payment didn't go through", 'If your bank took any money, it will show on the booking or be refunded.');
      }
    } catch (e: any) {
      notice('Could not start payment', e?.message || 'Please try again.');
    }
  };

  let line: string | null = null;
  if (status === 'CAPTURED' && booking.status === 'CANCELLED') line = refundWaitingText(payment?.amount ?? 0);
  else if (status === 'CAPTURED') line = `Paid ${amount}. Held by Weyro until the job is complete.`;
  else if (status === 'RELEASED') line = `Paid ${amount}. Released to the provider.`;
  else if (status === 'REFUND_PENDING') line = `Refund of ${amount} is on its way.`;
  else if (status === 'REFUNDED') line = `${amount} was refunded.`;

  if (!line && !open) return null;
  return (
    <>
      <SectionHead title="Payment" />
      {line ? (
        <Text style={styles.paymentLine}>{line}</Text>
      ) : (
        <>
          <Button
            title={pay.isPending ? 'Opening secure payment…' : `Pay ${amount} securely`}
            onPress={() => void startPayment()}
            disabled={pay.isPending}
          />
          <Text style={styles.note}>
            {"The provider starts work once you've paid. Weyro holds the money until the job is complete."}
          </Text>
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  paymentLine: { ...typography.body, color: palette.textPrimary },
  flex: { flex: 1 },
  confirmedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    padding: spacing.md,
    backgroundColor: palette.statusDoneSoftBg,
  },
  confirmedText: { ...typography.bodyMedium, color: palette.textPrimary, flexShrink: 1 },
  providerValue: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flex: 1 },
  specMuted: { color: palette.textSecondary, fontWeight: '400' },
  body: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    marginTop: spacing.sm,
  },
  date: { flexShrink: 1, fontSize: 12, color: palette.textMuted },
  dropOff: { ...typography.body, color: palette.textPrimary },
  message: { marginTop: spacing.md },
  note: {
    ...typography.label,
    color: palette.textMuted,
    marginTop: spacing.sm,
  },
  spec: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  specRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  divider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: palette.border,
  },
  specLabel: { ...typography.caption, color: palette.textSecondary },
  specValue: {
    ...typography.captionMedium,
    color: palette.textPrimary,
    flex: 1,
    textAlign: 'right',
  },
  actions: { marginTop: spacing.xl },
});
