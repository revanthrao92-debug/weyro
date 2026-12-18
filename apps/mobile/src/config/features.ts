/**
 * Feature flags, read at build time from EXPO_PUBLIC_* variables. Missing = off.
 * ads: sponsored slots (AdSlot, AdBanner). Off for launch.
 * driverGo: Driver Go (driver hire). Off for launch; the code stays so it can come back
 * (possibly as "pickup & drop for service"). The API has the matching FEATURE_DRIVER_GO.
 */
export const FEATURES = {
  driverGo: process.env.EXPO_PUBLIC_FEATURE_DRIVER_GO === 'true',
  // Ad slots. Off until real ads exist: placeholder or invented offers ("Flat 20% off") get apps
  // rejected (App Store 2.1 placeholder content, misleading claims) and mislead users.
  ads: process.env.EXPO_PUBLIC_FEATURE_ADS === 'true',
} as const;
