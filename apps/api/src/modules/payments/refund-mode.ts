import { env } from '../../config/env.config';

/**
 * Who sends refunds (owner's choice, 26 Dec 2026): by default every refund waits until an admin presses
 * Refund. REFUNDS_AUTOMATIC=true sends the clear ones (cancelled before work, sold out) by itself again.
 */
export const refundPromise = (): string =>
  env.REFUNDS_AUTOMATIC ? 'Your money is being refunded.' : 'Weyro will refund you within 24 hours.';

/** Money we hold for a job that was cancelled: owed back to the customer. */
export const OWED_BOOKING_REFUND = { status: 'CAPTURED', deletedAt: null, booking: { status: 'CANCELLED' } } as const;

/** Same for parts: a cancelled order keeps a gateway payment id only when money was really taken. */
export const OWED_PARTS_REFUND = { status: 'CANCELLED', gatewayPaymentId: { not: null }, deletedAt: null } as const;
