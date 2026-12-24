/**
 * Where users reach Weyro (App Store 1.2 needs a contact in the app). One place to change it:
 * switch to an @weyro.in address once the domain exists.
 */
export const SUPPORT_EMAIL = 'weyrocare@gmail.com';

/** Weyro's business WhatsApp: country code and number, digits only (wa.me format). */
export const SUPPORT_WHATSAPP = '919069698484';

/** Public policy pages on the website (App Store / Play Store need them linked in the app). */
export const LEGAL_URLS = {
  privacy: 'https://weyro.in/privacy/',
  terms: 'https://weyro.in/terms/',
  refunds: 'https://weyro.in/refunds/',
  deleteAccount: 'https://weyro.in/delete-account/',
} as const;
