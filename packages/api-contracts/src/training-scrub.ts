import { scrubString } from './sentry-scrub';

/**
 * Clean text people typed (request descriptions, quote notes, completion notes, reviews)
 * before it goes into the AI-training event history. Removes what identifies a person;
 * keeps the problem and the fix in their own words. Names inside free text can't be
 * removed reliably, which docs/DATA.md says plainly.
 */
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** UPI IDs: "ravi.k@okaxis", "9876543210@ybl" (run after emails, which have a dot after the @). */
const UPI = /\b[\w.-]{2,}@[a-z]{2,}\b/gi;
/** Indian state and UT codes: the first two letters of every number plate. */
const STATE = '(?:AN|AP|AR|AS|BR|CG|CH|DD|DL|DN|GA|GJ|HP|HR|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP|MZ|NL|OD|OR|PB|PY|RJ|SK|TN|TR|TS|UK|UP|WB)';
/**
 * Indian vehicle numbers: KA01MJ4021, KA 01 MJ 4021, KA-01-AB-1234, MH12A1234, DL 01 1234 (no series),
 * and BH series 22BH1234AA. Real state codes only, so "service at 10000 km" is left alone.
 */
const VEHICLE = new RegExp(
  `\\b(?:${STATE}[\\s-]?\\d{1,2}[\\s-]?[A-Z]{1,3}[\\s-]?\\d{4}|${STATE}[\\s-]?\\d{2}[\\s-]?\\d{4}|\\d{2}[\\s-]?BH[\\s-]?\\d{4}[\\s-]?[A-Z]{1,2})\\b`,
  'gi',
);
/**
 * Address lines the app writes into request descriptions ("Pickup: …", "Destination: …",
 * "Delivery address: …", see serviceRequestConfig.ts), plus the same labels typed by people.
 * Everything after the label up to the end of that line is an address.
 */
const LABELLED_ADDRESS = /\b(delivery address|pickup(?: point| location)?|destination|drop-?off|address|deliver to)\s*:[^\n]*/gi;
/**
 * Addresses typed WITHOUT a label (audit #45): door/flat/plot numbers, "<n>th floor",
 * numbered streets, and capitalised building names. Only token shapes are matched, so
 * "flat tyre", "a flat 2 times" or "the road 2 days now" survive.
 * shortcut: bare locality names ("Madhapur") and lone pincodes still slip through;
 * extend the token lists if docs/DATA.md's promise tightens.
 */
/** A door number as written in Hyderabad: "302", "12A", "8-2-293/82/A". */
const DOOR = String.raw`\d+[a-z]?(?:[-/][0-9a-z]+)*`;
/** Labelled numbers: "H.No 8-2-293/82/A", "D.No: 4-1", "Flat No. 302", "plot # 17". */
const HOUSE_NUMBER = new RegExp(String.raw`\b(?:h\.?\s?no|d\.?\s?no|(?:house|door|plot|flat)\s*(?:no\.?|number|#))\s*[:#.-]?\s*${DOOR}`, 'gi');
/**
 * Bare "Flat 302" / "Flat 4B" / "Plot 8-2-293": a number with 3+ digits, a letter or a dash/slash, so repair text
 * like "got a flat 2 times" is left alone.
 */
const BARE_UNIT = /\b(?:flat|plot)\s+(?:\d{3,}[a-z]?(?:[-/][0-9a-z]+)*|\d+[a-z]?(?:[-/][0-9a-z]+)+|\d{1,2}[a-z])\b/gi;
const FLOOR_LINE = /\b\d{1,2}(?:st|nd|rd|th)\s+floor\b/gi;
/**
 * "12th Main Road", "2nd Cross", "Road No. 36" always; a bare "Road 12" only when the number ends
 * the address part (comma or line end), so "on the road 2 days now" survives.
 */
const STREET_NUMBER = /\b(?:\d{1,3}(?:st|nd|rd|th)\s+(?:main\s+)?(?:cross|road|street|lane)|(?:road|street|lane|cross)\s*(?:no\.?|number|#)\s*\d+|(?:road|street|lane|cross)\s+\d+(?=\s*(?:,|$)))/gim;
const BUILDING_NAME = /\b[A-Z][A-Za-z&']*(?:\s+[A-Z][A-Za-z&']*){0,3}\s+(?:Apartments?|Residency|Towers?|Colony|Layout|Enclave|Heights|Complex|Plaza)\b/g;
/** Landline numbers ("040-23456789", "011 2345 6789"); scrubString only catches mobiles. */
const LANDLINE = /\b0\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g;
/** Aadhaar: 12 digits, often 4-4-4. */
const AADHAAR = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
/** PAN: ABCDE1234F. */
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/gi;

/**
 * Bump whenever the cleaning rules change. The nightly dataset task then re-cleans all stored
 * text, replaces older copies and rewrites the affected day files (apps/api tasks/dataset.service.ts).
 */
export const TRAINING_TEXT_CLEANER_VERSION = 4;

/**
 * `names`: the people and businesses on this record (customer first/last name, business name). We
 * know them, so they are removed exactly; names typed for anyone else can't be detected reliably.
 */
export function scrubTrainingText(text: string | null | undefined, names: (string | null | undefined)[] = []): string | null {
  if (text === null || text === undefined) return null;
  // Order matters: emails, then UPI IDs (which can contain a phone number), then phone numbers
  // (scrubString), and only then 12-digit Aadhaar, PAN and vehicle numbers, so "+919876543210"
  // is removed as a phone number rather than half-matched as an Aadhaar number.
  let cleaned = scrubString(
    text
      .replace(LABELLED_ADDRESS, (_m, label: string) => `${label}: [address]`)
      .replace(HOUSE_NUMBER, '[address]')
      .replace(BARE_UNIT, '[address]')
      .replace(FLOOR_LINE, '[address]')
      .replace(STREET_NUMBER, '[address]')
      .replace(BUILDING_NAME, '[address]')
      .replace(EMAIL, '[email]')
      .replace(UPI, '[upi]'),
  )
    .replace(LANDLINE, '[phone]')
    .replace(AADHAAR, '[id-number]')
    .replace(PAN, '[id-number]')
    .replace(VEHICLE, '[vehicle-number]')
    .replace(/\s+/g, ' ')
    .trim();
  // Names last, so emails/UPI IDs that contain a name are already removed whole.
  for (const name of names) {
    const n = name?.trim();
    if (!n || n.length < 3) continue; // "Al" etc. would hit ordinary words
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    cleaned = cleaned.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
  }
  return cleaned || null;
}
