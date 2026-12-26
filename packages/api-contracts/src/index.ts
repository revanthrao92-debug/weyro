// User & Auth
export type UserRole = 'CUSTOMER' | 'PROVIDER' | 'BOTH' | 'ADMIN';

export interface User {
  id: string;
  /** Null for accounts created by phone OTP that never added an email. */
  email: string | null;
  phone: string;
  role: UserRole;
  emailVerified: boolean;
  phoneVerified: boolean;
  isActive: boolean;
  createdAt: string;
}

export interface SavedAddress {
  id?: string;
  title: string;
  address: string;
  latitude: number;
  longitude: number;
}

export interface CustomerProfile {
  id: string;
  userId: string;
  firstName: string;
  lastName: string;
  avatarUrl?: string;
  savedAddresses?: SavedAddress[];
}

// Vehicles
export type FuelType = 'PETROL' | 'DIESEL' | 'ELECTRIC' | 'HYBRID' | 'CNG';

export interface Vehicle {
  id: string;
  customerId: string;
  make: string;
  model: string;
  year: number;
  registrationNumber: string;
  vinNumber?: string;
  fuelType: FuelType;
  color?: string;
  createdAt: string;
}

// Provider Profile
export type ProviderType =
  | 'MECHANIC'
  | 'GARAGE'
  | 'AUTHORIZED_CENTER'
  | 'PARTS_DEALER'
  | 'TOWING'
  | 'ROADSIDE'
  | 'DRIVER'
  | 'DETAILING_STUDIO';

export type VerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED' | 'SUSPENDED';

export type TowingVehicleType = 'FLATBED' | 'HOOK_AND_CHAIN' | 'MOTORCYCLE' | 'ANY';

/**
 * Platform towing tariff. Providers may override with their own base/per-km
 * fees; this is the fallback used to show customers an upfront estimate.
 */
export const TOWING_TARIFF = {
  baseFee: 500,
  perKmFee: 40,
  minimumFare: 500,
} as const;

/**
 * Flat rates for roadside assist, applied on top of (not instead of) the
 * quotation flow: providers see the estimate and may confirm it as-is.
 */
export const ROADSIDE_TARIFF = {
  BATTERY: 299,
  TYRE: 399,
  FUEL: 249,
} as const;

export function haversineDistanceKm(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): number {
  const R = 6371;
  const dLat = ((to.latitude - from.latitude) * Math.PI) / 180;
  const dLng = ((to.longitude - from.longitude) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((from.latitude * Math.PI) / 180) *
      Math.cos((to.latitude * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return Number((2 * R * Math.asin(Math.sqrt(a))).toFixed(2));
}

export function estimateTowingFare(
  distanceKm: number,
  tariff: { baseFee: number; perKmFee: number; minimumFare: number } = TOWING_TARIFF,
): number {
  const raw = tariff.baseFee + tariff.perKmFee * Math.max(0, distanceKm);
  return Math.max(tariff.minimumFare, Math.round(raw));
}

/**
 * Which request categories a provider type is eligible to see/quote on.
 * Used by the broadcast feed and by client-side filtering.
 */
export const PROVIDER_TYPE_CATEGORIES: Record<ProviderType, ServiceCategory[]> = {
  MECHANIC: ['REPAIR', 'MAINTENANCE', 'INSPECTION'],
  // Garages can take detailing jobs too (more supply from day one); mechanics and service centres can't.
  GARAGE: ['REPAIR', 'MAINTENANCE', 'INSPECTION', 'DETAILING'],
  AUTHORIZED_CENTER: ['REPAIR', 'MAINTENANCE', 'INSPECTION'],
  PARTS_DEALER: ['SPARE_PART'],
  TOWING: ['TOWING'],
  ROADSIDE: ['ROADSIDE'],
  DRIVER: [],
  DETAILING_STUDIO: ['DETAILING'],
};

/**
 * Provider trust tier, derived from existing verification + performance fields.
 * No new database columns required.
 */
export type ProviderBadge = 'PLATINUM' | 'GOLD' | 'SILVER' | null;

/**
 * Compute a provider's trust badge from verification status, rating, and job count.
 * Kept pure so it can be used by both API and mobile without Prisma coupling.
 */
export function computeProviderBadge(provider: {
  verificationStatus: VerificationStatus;
  avgRating: number;
  completedJobs: number;
  isAvailable: boolean;
}): ProviderBadge {
  if (!provider.isAvailable || provider.verificationStatus !== 'VERIFIED') {
    return null;
  }

  if (provider.avgRating >= 4.5 && provider.completedJobs >= 100) {
    return 'PLATINUM';
  }

  if (provider.avgRating >= 4.0 && provider.completedJobs >= 50) {
    return 'GOLD';
  }

  if (provider.avgRating >= 3.5 && provider.completedJobs >= 20) {
    return 'SILVER';
  }

  return null;
}

export interface ProviderProfile {
  id: string;
  userId: string;
  businessName: string;
  providerType: ProviderType;
  description: string;
  phone: string;
  address: string;
  latitude: number;
  longitude: number;
  serviceRadiusKm: number;
  verificationStatus: VerificationStatus;
  verificationDocuments?: Record<string, string>;
  avgRating: number;
  totalReviews: number;
  completedJobs: number;
  isAvailable: boolean;
  badge?: ProviderBadge;
  towingVehicleTypes?: TowingVehicleType[];
  maxVehicleWeightKg?: number;
  towingBaseFee?: number;
  towingPerKmFee?: number;
}

// Service Request
export type ServiceCategory =
  | 'REPAIR'
  | 'MAINTENANCE'
  | 'SPARE_PART'
  | 'TOWING'
  | 'ROADSIDE'
  | 'INSPECTION'
  | 'DETAILING';

export type Urgency = 'NORMAL' | 'URGENT' | 'EMERGENCY';

export type ServiceRequestStatus =
  | 'DRAFT'
  | 'OPEN'
  | 'QUOTES_RECEIVED'
  | 'ACCEPTED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface ServiceRequest {
  id: string;
  customerId: string;
  /** Null when the request used free-form vehicle details instead of a saved vehicle. */
  vehicleId?: string | null;
  vehicle?: Vehicle | null;
  /** Free-form vehicle details for requests without a saved vehicle. */
  vehicleMake?: string | null;
  vehicleModel?: string | null;
  vehicleYear?: number | null;
  category: ServiceCategory;
  title: string;
  description: string;
  address: string;
  latitude: number;
  longitude: number;
  urgency: Urgency;
  status: ServiceRequestStatus;
  mediaUrls: string[];
  damagePhotos: string[];
  isBroadcast: boolean;
  fulfillmentType?: 'ON_SITE' | 'WORKSHOP_VISIT' | 'PARTS_SHIPPING' | 'TOW_TO_GARAGE';
  dropoffAddress?: string;
  dropoffLatitude?: number;
  dropoffLongitude?: number;
  towingVehicleType?: TowingVehicleType;
  vehicleWeightKg?: number;
  towingDistanceKm?: number;
  towingEstimatedFare?: number;
  expiresAt: string;
  createdAt: string;
  quotationsCount?: number;
}

// Quotation
export type PartCondition = 'OEM' | 'AFTERMARKET' | 'USED';

export type QuotationStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'EXPIRED' | 'WITHDRAWN';

export type DeliveryMethod = 'PICKUP' | 'DOORSTEP_DELIVERY' | 'PARTS_COURIER' | 'ON_SITE_FITMENT';

export interface Quotation {
  id: string;
  requestId: string;
  providerId: string;
  provider?: ProviderProfile;
  partsCost: number;
  labourCost: number;
  shippingCost?: number;
  totalCost: number;
  partCondition?: PartCondition;
  warrantyDays: number;
  etaDescription: string;
  deliveryMethod?: DeliveryMethod;
  notes?: string;
  status: QuotationStatus;
  createdAt: string;
}

// Booking
export type BookingStatus =
  | 'CONFIRMED'
  | 'PROVIDER_EN_ROUTE'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DISPUTED';

export interface Booking {
  id: string;
  quotationId: string;
  customerId: string;
  providerId: string;
  status: BookingStatus;
  scheduledAt?: string;
  startedAt?: string;
  completedAt?: string;
  completionNotes?: string;
  createdAt: string;
}

// Spare Part
export interface SparePart {
  id: string;
  providerId: string;
  name: string;
  partNumber: string;
  compatibleMakes: string[];
  compatibleModels: string[];
  condition: PartCondition;
  price: number;
  stockQuantity: number;
  imageUrl?: string;
  isActive: boolean;
  createdAt: string;
}

// Payment
export type PaymentStatus =
  | 'PENDING'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'RELEASED'
  | 'REFUND_PENDING'
  | 'REFUNDED'
  | 'FAILED';
export type PaymentMethod = 'CARD' | 'UPI' | 'NET_BANKING' | 'WALLET';

export interface Payment {
  id: string;
  bookingId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  gatewayPaymentId?: string;
  gatewayOrderId?: string;
  method: PaymentMethod;
  paidAt?: string;
  createdAt: string;
}

// Review
export interface Review {
  id: string;
  bookingId: string;
  customerId: string;
  providerId: string;
  rating: number;
  comment?: string;
  createdAt: string;
}

// Admin & Platform Scale (Tier 3)
export interface AdminOverviewMetrics {
  totalRequests: number;
  openBroadcasts: number;
  totalQuotations: number;
  acceptedQuotations: number;
  totalBookings: number;
  completedBookings: number;
  /** Booking payments held or captured (kept for older app versions; see moneyIn). */
  totalEscrowVolume: number;
  /** All money customers paid through Weyro, by where it came from. */
  moneyIn: { total: number; jobs: number; parts: number; trips: number };
  pendingVerifications: number;
  verifiedProviders: number;
}

export interface ProviderVerificationRecord {
  id: string;
  businessName: string;
  providerType: ProviderType;
  phone: string;
  address: string;
  verificationStatus: VerificationStatus;
  licenseNumber?: string;
  taxId?: string;
  createdAt: string;
  auditorNotes?: string;
}

export interface EscrowLedgerEntry {
  bookingId: string;
  paymentId?: string;
  /** Weyro reference numbers of the payment (P-…) and the job it pays for (J-…). */
  paymentRef?: string;
  bookingRef?: string;
  customerName: string;
  providerName: string;
  amount: number;
  /** AWAITING_PAYMENT: the customer hasn't paid yet, so nothing is held. */
  status: 'AWAITING_PAYMENT' | 'HELD_IN_ESCROW' | 'REFUND_WAITING' | 'REFUND_IN_PROGRESS' | 'RELEASED_TO_PROVIDER' | 'REFUNDED_TO_CUSTOMER';
  bookingStatus?: BookingStatus;
  payoutReference?: string;
  confirmedAt: string;
  completedAt?: string;
  releasedAt?: string;
}

export interface AdminProviderDetail extends ProviderVerificationRecord {
  email: string | null;
  verificationDocuments?: Record<string, string> | null;
  verifiedAt?: string;
  counts: {
    quotations: number;
    bookings: number;
    reviews: number;
    listings: number;
  };
}

export * from './sentry-scrub';
export * from './ref';
export * from './training-scrub';
export * from './price-guide';
