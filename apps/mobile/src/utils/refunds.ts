import { formatRupees } from './format';

/** The customer's side of a refund Weyro still has to send (the owner approves each one). */
export const refundWaitingText = (amount: number | string): string =>
  `Weyro will refund ${formatRupees(amount)} within 24 hours of the cancellation. Your bank may then take 5 to 7 working days.`;

/** Dashboard line for the admin's refund list. No items while it loads, or when it could not load. */
export function refundsWaitingSummary(items: { overdue: boolean }[] | undefined, failed = false): string {
  if (!items) return failed ? 'Could not load. Pull down to try again.' : 'Jobs and orders to pay back';
  if (items.length === 0) return 'Nothing waiting';
  const late = items.filter((item) => item.overdue).length;
  return `${items.length} waiting${late ? `, ${late} over 24 hours` : ''}`;
}
