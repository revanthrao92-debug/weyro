import { refundWaitingText } from './refunds';

/** Header line for the customer's part orders. The list pages, so "+" marks older orders not loaded yet. */
export function partOrdersSummary(awaitingPayment: number, shown: number, hasMore: boolean): string {
  if (shown === 0) return 'No orders yet';
  return `${awaitingPayment} awaiting payment · ${shown}${hasMore ? '+' : ''} total`;
}

/**
 * The buyer can cancel an order in the app only while it is unpaid, a failed payment included (the API
 * refuses any other status).
 * An admin opening the order gets no `viewer` and no button: admin actions are the owner's, elsewhere.
 */
export function canCancelPartOrder(order: { status: string; viewer?: string }): boolean {
  return isUnpaid(order.status) && order.viewer === 'buyer';
}

/** Not paid yet and still payable: a failed payment can be tried again on the same order. */
export function isUnpaid(status: string): boolean {
  return status === 'PENDING' || status === 'FAILED';
}

/** What the order page says when the order isn't paid. */
export function unpaidOrderText(
  status: string,
  order?: { refundWaiting?: boolean; totalAmount: number | string },
): { title: string; body: string } {
  switch (status) {
    case 'FAILED':
      return { title: 'Payment failed', body: "The payment didn't go through. You can pay again or cancel the order." };
    case 'CANCELLED':
      return {
        title: 'Order cancelled',
        body: order?.refundWaiting
          ? refundWaitingText(order.totalAmount)
          : 'This order is closed. If a payment still came through, Weyro refunds it.',
      };
    case 'REFUNDED':
      return { title: 'Order refunded', body: 'This order is closed and your payment was refunded.' };
    default:
      return {
        title: 'Awaiting payment',
        body: 'This order is recorded but not paid yet. The dealer can ship it once payment is confirmed.',
      };
  }
}
