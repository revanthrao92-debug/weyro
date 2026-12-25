import { StatusTone } from '@/theme';

/**
 * Shared formatting helpers.
 *
 * L1: consolidated from ~12 per-screen copies. Three distinct `labelize`
 * behaviors existed across screens — kept as three explicitly named helpers
 * (behavior is NOT silently unified — diffs stay intentional):
 *
 *   - `labelize`    : alias of titleize (sentence case)
 *   - `humanizeKey` : 'QUOTES_RECEIVED' → 'quotes received' (space, low-key)
 *   - `titleize`    : 'QUOTES_RECEIVED' → 'Quotes received' (first-upper)
 *
 * Plus domain status-tone maps. All behavior is verbatim from originals.
 */

/** 'QUOTES_RECEIVED' → 'Quotes Received' */
/** Alias of titleize: 'PROVIDER_EN_ROUTE' -> 'Provider en route' (sentence case everywhere). */
export const labelize = (value: string): string => titleize(value);

/** 'QUOTES_RECEIVED' → 'quotes received' */
export function humanizeKey(s: string): string {
  return s.replace(/_/g, ' ');
}

/** 'QUOTES_RECEIVED' → 'Quotes received' */
export function titleize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replace(/_/g, ' ');
}

/** 'PETROL' → 'Petrol', but 'CNG' stays as it is. */
export const fuelLabel = (fuel: string): string => (fuel === 'CNG' ? fuel : titleize(fuel));

/** 'SPARE_PART' → 'Spare_part' (original listings variant: case only, keeps underscores) */
export function plainTitleize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

/** '2026-10-31T…' → '31 Oct 2026' */
export function formatDate(iso?: string): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** Booking status tones (booking/[id], bookings list). */
export function bookingStatusTone(status: string): StatusTone {
  switch (status) {
    case 'CONFIRMED':
    case 'PROVIDER_EN_ROUTE':
      return 'info';
    case 'IN_PROGRESS':
      return 'progress';
    case 'COMPLETED':
      return 'success';
    case 'CANCELLED':
    case 'DISPUTED':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** Quotation status tones (my-quotes). */
export function quotationStatusTone(status: string): StatusTone {
  switch (status) {
    case 'PENDING':
      return 'warning';
    case 'ACCEPTED':
      return 'success';
    case 'REJECTED':
    case 'WITHDRAWN':
      return 'danger';
    case 'EXPIRED':
      return 'neutral';
    default:
      return 'neutral';
  }
}

/** Service-request status tones (requests/[id], home). */
export function requestStatusTone(status: string): StatusTone {
  switch (status) {
    case 'OPEN':
    case 'QUOTES_RECEIVED':
      return 'info';
    case 'ACCEPTED':
    case 'COMPLETED':
      return 'success';
    case 'CANCELLED':
      return 'danger';
    default:
      return 'neutral';
  }
}

/**
 * The one rupee format: "₹749" for whole rupees, "₹1,899.50" when there are
 * paise (nine local helpers used to disagree: some rounded paise away).
 */
export function formatRupees(value: number | string | null | undefined): string {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  return `₹${n.toLocaleString('en-IN', Number.isInteger(n) ? undefined : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * A record's Weyro reference number (e.g. J-261127-0042-6). Falls back to a short ID only if the
 * server is older than the app (an over-the-air update can briefly run ahead of the API).
 */
export function refOf(item: { ref?: string | null; id: string }): string {
  return item.ref || `#${item.id.slice(0, 8).toUpperCase()}`;
}

/** Section heading for a day: "Today", "Yesterday" or "22 Nov" (calendar days, local time). */
export function dayHeading(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const days = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86_400_000,
  );
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/** Spare-part order payment status tones. A refund is money correctly returned, so it is neutral. */
export function partOrderStatusTone(status: string): StatusTone {
  switch (status) {
    case 'PENDING':
      return 'warning';
    case 'PAID':
      return 'success';
    case 'CANCELLED':
    case 'FAILED':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** Business verification status tones. */
export function verificationStatusTone(status: string): StatusTone {
  if (status === 'VERIFIED') return 'success';
  if (status === 'PENDING') return 'warning';
  return 'danger';
}

/** "1 job", "3 jobs". Pass `many` for irregular words ("1 person", "2 people"). */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * Show an Indian mobile number the way people write it: +91 98765 43210.
 * Anything else (or a partial number) is shown as given.
 */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return '';
  const digits = phone.replace(/[^\d+]/g, '');
  const m = /^(?:\+91|91|0)?([6-9]\d{4})(\d{5})$/.exec(digits);
  return m ? `+91 ${m[1]} ${m[2]}` : phone;
}
