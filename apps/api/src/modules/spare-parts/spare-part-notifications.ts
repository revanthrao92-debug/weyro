import type { NotificationsService } from '../notifications/notifications.service';
import type { OutboxPayload } from '../notifications/outbox.service';
import { formatRupees } from '../../common/utils/money';

type Notifier = Pick<NotificationsService, 'sendPushNotification'>;

interface OrderNotificationBase {
  orderId: string;
  /** The order's Weyro reference number, added at the end of each message. */
  ref?: string | null;
  partName: string;
  totalAmount: number;
  quantity: number;
  customerUserId?: string | null;
  providerUserId?: string | null;
}

const withRef = (body: string, order: { ref?: string | null }) => (order.ref ? `${body} Ref ${order.ref}.` : body);

/**
 * Shop notification loop. All dispatch is fire-and-forget: a notification
 * failure (no token, DB hiccup) must never fail an order transition.
 */
function notify(notifier: Notifier, params: Parameters<Notifier['sendPushNotification']>[0]) {
  try {
    notifier.sendPushNotification(params).catch(() => {});
  } catch {
    // Non-blocking: notifications are best-effort
  }
}

export function notifyOrderPlaced(
  notifier: Notifier,
  order: OrderNotificationBase,
) {
  if (!order.providerUserId) return;

  notify(notifier, {
    userId: order.providerUserId,
    title: 'New order',
    body: withRef(`${order.partName}, quantity ${order.quantity}, ${formatRupees(order.totalAmount)}. Waiting for the customer to pay.`, order),
    data: {
      type: 'SPARE_PART_ORDER_PLACED',
      orderId: order.orderId,
    },
  });
}

/** What the customer and the dealer are told once an order is paid. Saved by the settlement itself. */
export function orderPaidAlerts(order: OrderNotificationBase): OutboxPayload[] {
  const data = { type: 'SPARE_PART_ORDER_PAID', orderId: order.orderId };
  return [
    {
      userId: order.customerUserId ?? undefined,
      title: 'Order confirmed',
      body: withRef(`Your order for ${order.partName} (quantity ${order.quantity}, ${formatRupees(order.totalAmount)}) is confirmed.`, order),
      data,
    },
    {
      userId: order.providerUserId ?? undefined,
      title: 'New paid order',
      body: withRef(`${order.partName}, quantity ${order.quantity}, ${formatRupees(order.totalAmount)}. Please pack and send it.`, order),
      data,
    },
  ].filter((alert) => alert.userId);
}

export function notifyOrderCancelled(
  notifier: Notifier,
  order: OrderNotificationBase,
) {
  if (!order.providerUserId) return;

  notify(notifier, {
    userId: order.providerUserId,
    title: 'Order cancelled',
    body: withRef(`The customer cancelled the order for ${order.partName}.`, order),
    data: {
      type: 'SPARE_PART_ORDER_CANCELLED',
      orderId: order.orderId,
    },
  });
}

export function notifyOrderRefunded(
  notifier: Notifier,
  order: OrderNotificationBase,
) {
  if (!order.customerUserId) return;

  notify(notifier, {
    userId: order.customerUserId,
    title: 'Refund processed',
    body: withRef(`${formatRupees(order.totalAmount)} for ${order.partName} has been refunded to your original payment method.`, order),
    data: {
      type: 'SPARE_PART_ORDER_REFUNDED',
      orderId: order.orderId,
    },
  });
}
