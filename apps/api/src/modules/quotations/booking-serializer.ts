import { HIDDEN_WHILE_SUSPENDED } from '../../common/guards/verified-provider.guard';
import {
  toPaymentSummary,
  toPublicCustomer,
  toPublicProvider,
} from '../../common/serializers/public-provider';
import { resolveRequestVehicle } from '../../common/serializers/request-vehicle';

/**
 * On the way to the customer, or towing their car: the only time a business's position is taken and
 * shown. Keep `isLocationLive` in the app's jobSteps.ts the same.
 */
export const isLocationLive = (status: string, category: string | null | undefined): boolean =>
  status === 'PROVIDER_EN_ROUTE' || (status === 'IN_PROGRESS' && category === 'TOWING');

/** For everyone but admins, who need the last known position in a dispute. */
export const HIDDEN_POSITION = { providerLatitude: null, providerLongitude: null, etaMinutes: null } as const;

/** Queries that list a job under something else never load its position: they don't check `isLocationLive`. */
export const WITHOUT_POSITION = { omit: { providerLatitude: true, providerLongitude: true, etaMinutes: true } } as const;

/**
 * Cross-party booking payloads must never carry the other party's phone,
 * exact address, KYC documents or gateway internals. Admins keep the full
 * record for reconciliation. One exception, added by BookingsService.getBooking: `dropOffAddress`, for the
 * customer of a drop-off booking.
 */
export function serializeBooking(booking: any, role: string) {
  if (role === 'ADMIN') {
    return booking;
  }

  const {
    customer,
    provider,
    payments,
    ...rest
  } = booking;

  const vehicle = resolveRequestVehicle(booking.quotation?.request);
  const safeVehicle = vehicle
    ? {
        make: vehicle.make,
        model: vehicle.model,
        year: vehicle.year,
        fuelType: vehicle.fuelType,
        transmission: vehicle.transmission,
        color: vehicle.color,
      }
    : vehicle ?? null;

  return {
    ...rest,
    ...(isLocationLive(booking.status, booking.quotation?.request?.category) ? {} : HIDDEN_POSITION),
    ...(booking.quotation?.request
      ? {
          quotation: {
            ...booking.quotation,
            request: {
              ...booking.quotation.request,
              vehicle: safeVehicle,
            },
          },
        }
      : {}),
    customer: customer ? toPublicCustomer(customer) : null,
    provider: provider ? toPublicProvider(provider) : null,
    payments: (payments ?? []).map(toPaymentSummary),
    // Audit #18: a review removed by moderation is gone for both sides (admins keep the record).
    ...(rest.review && rest.review.status !== 'ACTIVE' ? { review: null } : {}),
  };
}

/** H2: what a suspended business still sees of a booking: status, money, ref; no customer details. */
export function redactForSuspendedProvider<T extends Record<string, any>>(booking: T): T {
  const request = booking.quotation?.request;
  return {
    ...booking,
    // The delivery address typed at accept is stored here.
    completionNotes: booking.completionNotes ? HIDDEN_WHILE_SUSPENDED : booking.completionNotes,
    customer: booking.customer
      ? { ...booking.customer, firstName: 'Customer', lastName: '', avatarUrl: null }
      : booking.customer,
    ...(request
      ? {
          quotation: {
            ...booking.quotation,
            request: {
              ...request,
              description: HIDDEN_WHILE_SUSPENDED,
              address: HIDDEN_WHILE_SUSPENDED,
              latitude: null,
              longitude: null,
              location: undefined,
              dropoffAddress: request.dropoffAddress ? HIDDEN_WHILE_SUSPENDED : null,
              dropoffLatitude: null,
              dropoffLongitude: null,
              dropoffLocation: undefined,
              media: [],
            },
          },
        }
      : {}),
  };
}
