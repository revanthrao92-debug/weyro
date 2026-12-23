/** Header line for the customer's part orders. The list pages, so "+" marks older orders not loaded yet. */
export function partOrdersSummary(awaitingPayment: number, shown: number, hasMore: boolean): string {
  if (shown === 0) return 'No orders yet';
  return `${awaitingPayment} awaiting payment · ${shown}${hasMore ? '+' : ''} total`;
}

/**
 * The buyer can cancel an order in the app only while it is unpaid (the API refuses any other status).
 * An admin opening the order gets no `viewer` and no button: admin actions are the owner's, elsewhere.
 */
export function canCancelPartOrder(order: { status: string; viewer?: string }): boolean {
  return order.status === 'PENDING' && order.viewer === 'buyer';
}
