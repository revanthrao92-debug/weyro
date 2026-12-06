/**
 * Feature flags, read at build time from EXPO_PUBLIC_* variables. Missing = off.
 * driverGo: Driver Go (driver hire). Off for launch; the code stays so it can come back
 * (possibly as "pickup & drop for service"). The API has the matching FEATURE_DRIVER_GO.
 */
export const FEATURES = {
  driverGo: process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO === 'true',
} as const;
