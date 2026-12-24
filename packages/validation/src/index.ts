import { CAR_SIZES, JOB_TYPE_IDS, jobTypeById } from '@weyro/api-contracts';
import { z } from 'zod';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * H3: parse any user-typed phone (default region IN) and return E.164
 * (e.g. +919876543210), or null when it is not a valid number.
 * `9876543210`, `09876543210` and `+91 98765 43210` all map to the same value.
 */
export function normalizePhone(input: string): string | null {
  const parsed = parsePhoneNumberFromString(input.trim(), 'IN');
  if (!parsed || !parsed.isValid()) return null;
  // H8: India-only launch. Indian mobiles are +91 then 10 digits starting 6-9; anything else
  // (foreign numbers, landlines) would only ever cost SMS money, the usual "SMS pumping" target.
  if (!/^\+91[6-9]\d{9}$/.test(parsed.number)) return null;
  return parsed.number; // E.164
}

/**
 * C4: canonical form of a vehicle registration number — uppercase with all
 * whitespace removed ("ka 01 ab 1234" → "KA01AB1234"). Stored values are always
 * normalized; uniqueness is per customer.
 */
export function normalizeRegistrationNumber(input: string): string {
  return input.toUpperCase().replace(/\s+/g, '');
}

/** Shared phone field: validates with libphonenumber and outputs E.164. */
/**
 * Rules for a partial update (PATCH) built from the create rules, WITHOUT the
 * create defaults. Zod 4 still fills `.default()` values inside `.partial()`,
 * so `{ isActive: false }` used to come out as `{ isActive: false,
 * stockQuantity: 1, condition: 'AFTERMARKET', ... }` and overwrite real data.
 */
export function partialUpdate<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      field instanceof z.ZodDefault ? field.unwrap() : field,
    ]),
  );
  return z.object(shape).strict().partial() as unknown as ReturnType<z.ZodObject<T>['partial']>;
}

export const phoneSchema = z
  .string()
  .trim()
  .min(7)
  .max(20)
  .transform((value, ctx) => {
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid Indian mobile number' });
      return z.NEVER;
    }
    return normalized;
  });

// Auth validation
export const RegisterSchema = z
  .object({
    email: z.string().email(),
    phone: phoneSchema,
    /** H1: OTP (purpose=register) proving the caller owns this phone. */
    otpCode: z.string().length(6),
    password: z
      .string()
      .min(8)
      .max(128)
      .regex(/[A-Za-z]/, 'Password must contain a letter')
      .regex(/\d/, 'Password must contain a number'),
    role: z.enum(['CUSTOMER', 'PROVIDER', 'BOTH']).default('CUSTOMER'),
    firstName: z.string().min(1).default('Customer'),
    lastName: z.string().min(1).default('User'),
    businessName: z.string().optional(),
    providerType: z
      .enum([
        'MECHANIC',
        'GARAGE',
        'AUTHORIZED_CENTER',
        'PARTS_DEALER',
        'TOWING',
        'ROADSIDE',
        'DRIVER',
        'DETAILING_STUDIO',
      ])
      .optional(),
    description: z.string().optional(),
    address: z.string().optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    towingVehicleTypes: z
      .array(z.enum(['FLATBED', 'HOOK_AND_CHAIN', 'MOTORCYCLE', 'ANY']))
      .max(4)
      .optional(),
    maxVehicleWeightKg: z.number().int().min(50).max(50000).optional(),
    towingBaseFee: z.number().min(0).max(100000).optional(),
    towingPerKmFee: z.number().min(0).max(10000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const isProvider = data.role === 'PROVIDER' || data.role === 'BOTH';
    if (!isProvider) return;

    if (data.latitude === undefined || data.longitude === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ['latitude'],
        message: 'Provider registration requires latitude and longitude',
      });
    }
    if (!data.providerType) {
      ctx.addIssue({
        code: "custom",
        path: ['providerType'],
        message: 'Select a provider type',
      });
    }
    if (!data.businessName || data.businessName.trim().length < 2) {
      ctx.addIssue({
        code: "custom",
        path: ['businessName'],
        message: 'Business name is required',
      });
    }
    if (!data.address || data.address.trim().length < 5) {
      ctx.addIssue({
        code: "custom",
        path: ['address'],
        message: 'Business address is required',
      });
    }
    if (
      data.providerType === 'TOWING' &&
      (!data.towingVehicleTypes || data.towingVehicleTypes.length === 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ['towingVehicleTypes'],
        message: 'Select at least one towing vehicle type',
      });
    }
  });

export const LoginSchema = z
  .object({
    emailOrPhone: z.string().min(3),
    password: z.string().min(1),
    email: z.string().optional(),
    // Admin accounts only: 6-digit code from the authenticator app (H1).
    totpCode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict();

export const RefreshTokenSchema = z
  .object({
    refreshToken: z.string().min(1),
  })
  .strict();

// Vehicle validation
// Service Request validation
export const CreateServiceRequestSchema = z
  .object({
    vehicleId: z.string().optional(),
    vehicleMake: z.string().optional(),
    vehicleModel: z.string().optional(),
    vehicleYear: z.number().int().optional(),
    category: z
      .enum([
        'REPAIR',
        'MAINTENANCE',
        'SPARE_PART',
        'TOWING',
        'ROADSIDE',
        'INSPECTION',
        'DETAILING',
        'MECHANICAL',
        'BODYWORK',
      ])
      .default('REPAIR'),
    title: z.string().min(3).max(150),
    description: z.string().min(5).max(2000),
    address: z.string().min(3),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    urgency: z.enum(['NORMAL', 'URGENT', 'EMERGENCY']).default('NORMAL'),
    mediaUrls: z.array(z.string()).default([]),
    damagePhotos: z.array(z.string()).default([]),
    fulfillmentType: z
      .enum(['ON_SITE', 'WORKSHOP_VISIT', 'PARTS_SHIPPING', 'TOW_TO_GARAGE'])
      .optional(),
    // Towing details (required when category === 'TOWING')
    dropoffAddress: z.string().min(3).max(500).optional(),
    dropoffLatitude: z.number().min(-90).max(90).optional(),
    dropoffLongitude: z.number().min(-180).max(180).optional(),
    towingVehicleType: z
      .enum(['FLATBED', 'HOOK_AND_CHAIN', 'MOTORCYCLE', 'ANY'])
      .optional(),
    // Roadside assist kind (required when category === 'ROADSIDE')
    roadsideKind: z.enum(['BATTERY', 'TYRE', 'FUEL']).optional(),
    vehicleWeightKg: z.number().int().min(50).max(50000).optional(),
    expiresInDays: z.number().int().min(1).max(30).optional(),
    // Price guide: the specific job (from the form's answers) and, for detailing, the car size the
    // customer picked. Other jobs get their size from the car model on the server.
    jobType: z.enum(JOB_TYPE_IDS).optional(),
    carSize: z.enum(CAR_SIZES).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    // MECHANICAL / BODYWORK are stored as REPAIR (damage-requests create), so compare the same way.
    const category = data.category === 'MECHANICAL' || data.category === 'BODYWORK' ? 'REPAIR' : data.category;
    if (data.jobType && jobTypeById(data.jobType)?.category !== category) {
      ctx.addIssue({ code: 'custom', path: ['jobType'], message: 'This job type does not belong to the chosen service' });
    }
    if (data.category !== 'TOWING') return;

    if (data.dropoffAddress === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ['dropoffAddress'],
        message: 'Towing requests require a dropoff address',
      });
    }
    if (
      data.dropoffLatitude === undefined ||
      data.dropoffLongitude === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ['dropoffLatitude'],
        message: 'Towing requests require dropoff coordinates',
      });
    }
    if (data.towingVehicleType === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ['towingVehicleType'],
        message: 'Select the towing equipment required',
      });
    }
  });

// Quotation validation (Note: totalCost is computed server-side, providerId is derived from JWT)
export const QuotationFieldsSchema = z
  .object({
    partsCost: z.number().min(0),
    labourCost: z.number().min(0).default(0),
    shippingCost: z.number().min(0).optional(),
    partCondition: z.enum(['OEM', 'AFTERMARKET', 'USED']).optional(),
    // Left out = none given. Never a default promise the business didn't make.
    warrantyDays: z.number().int().min(0).default(0),
    // Old app versions send free text; new ones send startsAt + durationHours and the server writes the text.
    etaDescription: z.string().min(2).optional(),
    startsAt: z.string().datetime({ offset: true }).optional(),
    durationHours: z.number().int().min(1).max(30 * 24).optional(),
    deliveryMethod: z
      .enum(['PICKUP', 'DOORSTEP_DELIVERY', 'PARTS_COURIER', 'ON_SITE_FITMENT'])
      .optional(),
    notes: z.string().max(1000).optional(),
  })
  .strict();

export const CreateQuotationSchema = QuotationFieldsSchema
  .refine((q) => (q.startsAt === undefined) === (q.durationHours === undefined), {
    message: 'Send both startsAt and durationHours, or neither',
    path: ['durationHours'],
  })
  .refine((q) => q.etaDescription !== undefined || q.startsAt !== undefined, {
    message: 'Say when you can start and how long it takes',
    path: ['startsAt'],
  });

// Live provider tracking
export const UpdateBookingLocationSchema = z
  .object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    etaMinutes: z.number().int().min(0).max(24 * 60).optional(),
  })
  .strict();

export const AcceptQuotationSchema = z
  .object({
    scheduledDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Scheduled date must use YYYY-MM-DD')
      .refine(
        (value) =>
          new Date(`${value}T23:59:59.999Z`).getTime() >=
          Date.now() - 24 * 60 * 60 * 1000,
        'Scheduled date cannot be in the past',
      )
      .optional(),
    deliveryAddress: z.string().min(5).max(500).optional(),
    notes: z.string().max(1000).optional(),
  })
  .strict();

export const UpdateBookingStatusSchema = z
  .object({
    status: z.enum([
      'CONFIRMED',
      'PROVIDER_EN_ROUTE',
      'IN_PROGRESS',
      'COMPLETED',
      'CANCELLED',
      'DISPUTED',
    ]),
    trackingNumber: z.string().optional(),
    carrierName: z.string().optional(),
    completionNotes: z.string().max(1000).optional(),
    /**
     * Admin-only: lets a booking move forward without a captured payment. The
     * reason is stored in the audit log. Ignored for non-admins (they are
     * refused instead).
     */
    overrideReason: z.string().trim().min(5).max(500).optional(),
  })
  .strict();

export const VerifyProviderSchema = z
  .object({
    status: z.enum(['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED']),
    auditorNotes: z.string().max(1000).optional(),
    // Fingerprint of the documents and status the admin reviewed (from GET /admin/providers/:id); required to
    // approve, so an approval can't apply to documents swapped in after the review (lifecycle #4).
    documentsVersion: z.string().max(64).optional(),
  })
  .strict();

// Price guide: one partner garage's usual price for a job and car size (admin enters it).
export const GaragePriceSchema = z
  .object({
    jobType: z.enum(JOB_TYPE_IDS),
    carSize: z.enum(CAR_SIZES),
    lowPrice: z.number().positive().max(10_000_000),
    highPrice: z.number().positive().max(10_000_000),
  })
  .strict()
  .refine((d) => d.highPrice >= d.lowPrice, { path: ['highPrice'], message: 'The high price cannot be below the low price' });
export type GaragePriceInput = z.infer<typeof GaragePriceSchema>;

// Review validation
export const CreateReviewSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
    comment: z.string().max(1000).optional(),
  })
  .strict();

// Escrow release / payout validation
export const ReleasePaymentSchema = z
  .object({
    bookingId: z.string().uuid(),
    // M10: a real bank transfer reference: UTR / IMPS / UPI ref (12-22 letters and digits), or a
    // Razorpay payout id (pout_...). Free text like "done" or "paid" is refused.
    payoutReference: z
      .string()
      .trim()
      .regex(/^(?:[A-Za-z0-9]{12,22}|pout_[A-Za-z0-9]{10,20})$/, 'Enter the bank UTR / UPI reference or Razorpay payout id'),
    notes: z.string().max(1000).optional(),
  })
  .strict();

// Phone OTP validation
export const SendOtpSchema = z
  .object({
    phone: phoneSchema,
    purpose: z.enum(['login', 'register', 'reset_password']).default('login'),
  })
  .strict();

export const VerifyOtpSchema = z
  .object({
    phone: phoneSchema,
    code: z.string().length(6),
    purpose: z.enum(['login', 'register', 'reset_password']).default('login'),
  })
  .strict();

// Password reset validation
export const ResetPasswordSchema = z
  .object({
    phone: phoneSchema,
    code: z.string().length(6),
    newPassword: z.string().min(8),
  })
  .strict();

export type CreateReviewInput = z.infer<typeof CreateReviewSchema>;
export type ReleasePaymentInput = z.infer<typeof ReleasePaymentSchema>;
export type SendOtpInput = z.infer<typeof SendOtpSchema>;
export type VerifyOtpInput = z.infer<typeof VerifyOtpSchema>;
export type ResetPasswordInput = z.infer<typeof ResetPasswordSchema>;

// Export inferred types
export type RegisterInput = z.infer<typeof RegisterSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;
export type CreateServiceRequestInput = z.infer<typeof CreateServiceRequestSchema>;
export type CreateQuotationInput = z.infer<typeof CreateQuotationSchema>;
export type AcceptQuotationInput = z.infer<typeof AcceptQuotationSchema>;
export type UpdateBookingStatusInput = z.infer<typeof UpdateBookingStatusSchema>;
export type UpdateBookingLocationInput = z.infer<typeof UpdateBookingLocationSchema>;
export type VerifyProviderInput = z.infer<typeof VerifyProviderSchema>;
