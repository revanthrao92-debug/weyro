/** Header line for the customer's part orders. The list pages, so "+" marks older orders not loaded yet. */
export function partOrdersSummary(awaitingPayment: number, shown: number, hasMore: boolean): string {
  if (shown === 0) return 'No orders yet';
  return `${awaitingPayment} awaiting payment · ${shown}${hasMore ? '+' : ''} total`;
}
