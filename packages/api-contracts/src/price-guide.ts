/**
 * Price guide for customers (docs/PRICE_SUGGESTIONS_PLAN.md): "what garages usually charge for
 * this job". Only ever built from REAL numbers — never invented, never AI:
 *  1. real quotes on Weyro, once a job type + car size has enough of them; otherwise
 *  2. an estimate from real partner garages' own price lists (at least 3 garages); otherwise
 *  3. nothing.
 * Shown to the customer only (garages would otherwise quote to it instead of competing).
 * Pure functions here; the API reads the rows (apps/api damage-requests price-guide).
 */
import type { ServiceCategory } from './index';

/** Car sizes prices are compared by. Detailing asks it; other jobs derive it from the car model. */
export const CAR_SIZES = ['HATCHBACK', 'SEDAN', 'SUV', 'MUV', 'LUXURY'] as const;
export type CarSize = (typeof CAR_SIZES)[number];

export const CAR_SIZE_LABELS: Record<CarSize, string> = {
  HATCHBACK: 'Hatchback',
  SEDAN: 'Sedan',
  SUV: 'SUV',
  MUV: 'MUV',
  LUXURY: 'Luxury car',
};

/**
 * Specific jobs, so like is compared with like ("REPAIR" alone can be ₹500 or ₹50,000).
 * `formValue` is the answer in the app's request form that means this job, so customers get no
 * new question: maintenance "Service type", inspection "Inspection type", one detailing service.
 */
export const JOB_TYPES = [
  { id: 'OIL_CHANGE', category: 'MAINTENANCE', formValue: 'Oil & filter', label: 'Oil & filter change' },
  { id: 'GENERAL_SERVICE', category: 'MAINTENANCE', formValue: 'Full service', label: 'Full service' },
  { id: 'BRAKE_SERVICE', category: 'MAINTENANCE', formValue: 'Brakes', label: 'Brake service' },
  { id: 'TYRE_SERVICE', category: 'MAINTENANCE', formValue: 'Tyres', label: 'Tyre service' },
  { id: 'AC_SERVICE', category: 'MAINTENANCE', formValue: 'AC service', label: 'AC service' },
  { id: 'SUSPENSION_WORK', category: 'MAINTENANCE', formValue: 'Suspension', label: 'Suspension work' },
  { id: 'DIAGNOSTICS', category: 'MAINTENANCE', formValue: 'Diagnostics', label: 'Diagnostics' },
  { id: 'BODY_PANEL_REPAIR', category: 'REPAIR', formValue: null, label: 'Dent or scratch repair (one panel)' },
  { id: 'WINDSCREEN_REPLACEMENT', category: 'REPAIR', formValue: null, label: 'Windscreen replacement' },
  { id: 'PRE_PURCHASE_INSPECTION', category: 'INSPECTION', formValue: 'Pre-purchase', label: 'Pre-purchase inspection' },
  { id: 'INSURANCE_INSPECTION', category: 'INSPECTION', formValue: 'Insurance', label: 'Insurance inspection' },
  { id: 'POST_REPAIR_INSPECTION', category: 'INSPECTION', formValue: 'Post-repair', label: 'Post-repair inspection' },
  { id: 'ROADWORTHY_INSPECTION', category: 'INSPECTION', formValue: 'Roadworthy', label: 'Roadworthy inspection' },
  { id: 'DIAGNOSTIC_INSPECTION', category: 'INSPECTION', formValue: 'Diagnostics', label: 'Diagnostic inspection' },
  { id: 'EXTERIOR_WASH', category: 'DETAILING', formValue: 'Exterior wash', label: 'Exterior wash' },
  { id: 'FOAM_WASH', category: 'DETAILING', formValue: 'Foam wash', label: 'Foam wash' },
  { id: 'INTERIOR_DEEP_CLEAN', category: 'DETAILING', formValue: 'Interior deep clean', label: 'Interior deep clean' },
  { id: 'POLISHING', category: 'DETAILING', formValue: 'Polishing', label: 'Polishing' },
  { id: 'CERAMIC_COATING', category: 'DETAILING', formValue: 'Ceramic coating', label: 'Ceramic coating' },
  { id: 'PPF', category: 'DETAILING', formValue: 'PPF', label: 'Paint protection film (PPF)' },
  { id: 'HEADLIGHT_RESTORATION', category: 'DETAILING', formValue: 'Headlight restoration', label: 'Headlight restoration' },
  { id: 'ENGINE_BAY_CLEAN', category: 'DETAILING', formValue: 'Engine bay clean', label: 'Engine bay clean' },
  { id: 'ANTI_RUST_COATING', category: 'DETAILING', formValue: 'Anti-rust coating', label: 'Anti-rust coating' },
] as const satisfies readonly { id: string; category: ServiceCategory; formValue: string | null; label: string }[];

export type JobTypeId = (typeof JOB_TYPES)[number]['id'];
export const JOB_TYPE_IDS = JOB_TYPES.map((j) => j.id) as [JobTypeId, ...JobTypeId[]];

export function jobTypeById(id: string | null | undefined) {
  return JOB_TYPES.find((j) => j.id === id) ?? null;
}

/** The job type a form answer stands for in a category, or null ("Other", or not a standard job). */
export function jobTypeForFormValue(category: string, value: string | null | undefined): JobTypeId | null {
  if (!value) return null;
  return JOB_TYPES.find((j) => j.category === category && j.formValue === value)?.id ?? null;
}

const LUXURY_MAKES = ['bmw', 'mercedes', 'mercedesbenz', 'audi', 'volvo', 'jaguar', 'landrover', 'lexus', 'porsche', 'mini'];

/**
 * Popular Indian models by size. Checked in order on the model name with spaces removed, so a
 * more specific name comes first ("dzire" before "swift", "innovahycross" is still "innova").
 * shortcut: covers the common models only; an unknown model gets no size and so no estimate,
 * which is the honest answer. Extend the list as real requests show missing models.
 */
const MODEL_SIZES: [string, CarSize][] = [
  ['dzire', 'SEDAN'], ['ciaz', 'SEDAN'], ['amaze', 'SEDAN'], ['city', 'SEDAN'], ['verna', 'SEDAN'],
  ['aura', 'SEDAN'], ['tigor', 'SEDAN'], ['slavia', 'SEDAN'], ['virtus', 'SEDAN'], ['rapid', 'SEDAN'],
  ['vento', 'SEDAN'], ['corolla', 'SEDAN'], ['elantra', 'SEDAN'], ['octavia', 'SEDAN'], ['xcent', 'SEDAN'],
  ['ertiga', 'MUV'], ['xl6', 'MUV'], ['innova', 'MUV'], ['carens', 'MUV'], ['triber', 'MUV'],
  ['marazzo', 'MUV'], ['rumion', 'MUV'], ['carnival', 'MUV'],
  ['brezza', 'SUV'], ['grandvitara', 'SUV'], ['fronx', 'SUV'], ['jimny', 'SUV'], ['creta', 'SUV'],
  ['venue', 'SUV'], ['alcazar', 'SUV'], ['tucson', 'SUV'], ['exter', 'SUV'], ['seltos', 'SUV'],
  ['sonet', 'SUV'], ['nexon', 'SUV'], ['punch', 'SUV'], ['harrier', 'SUV'], ['safari', 'SUV'],
  ['xuv', 'SUV'], ['scorpio', 'SUV'], ['thar', 'SUV'], ['bolero', 'SUV'], ['fortuner', 'SUV'],
  ['hector', 'SUV'], ['astor', 'SUV'], ['magnite', 'SUV'], ['kiger', 'SUV'], ['kushaq', 'SUV'],
  ['taigun', 'SUV'], ['elevate', 'SUV'], ['urbancruiser', 'SUV'], ['hyryder', 'SUV'], ['compass', 'SUV'],
  ['meridian', 'SUV'], ['ecosport', 'SUV'], ['duster', 'SUV'],
  ['alto', 'HATCHBACK'], ['kwid', 'HATCHBACK'], ['wagonr', 'HATCHBACK'], ['celerio', 'HATCHBACK'],
  ['spresso', 'HATCHBACK'], ['swift', 'HATCHBACK'], ['baleno', 'HATCHBACK'], ['ignis', 'HATCHBACK'],
  ['i10', 'HATCHBACK'], ['i20', 'HATCHBACK'], ['santro', 'HATCHBACK'], ['tiago', 'HATCHBACK'],
  ['altroz', 'HATCHBACK'], ['glanza', 'HATCHBACK'], ['polo', 'HATCHBACK'], ['jazz', 'HATCHBACK'],
  ['redigo', 'HATCHBACK'], ['micra', 'HATCHBACK'], ['beat', 'HATCHBACK'], ['spark', 'HATCHBACK'],
];

const squash = (value: string | null | undefined) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** Size of a car from its make and model, or null when the model isn't known. */
export function carSizeFor(make: string | null | undefined, model: string | null | undefined): CarSize | null {
  const m = squash(make);
  if (m && LUXURY_MAKES.some((lux) => m.startsWith(lux))) return 'LUXURY';
  const name = squash(model);
  if (!name) return null;
  return MODEL_SIZES.find(([key]) => name.includes(key))?.[1] ?? null;
}

/** At least this many different garages' price lists before an estimate is shown. */
export const MIN_GARAGE_PRICE_LISTS = 3;
/** Real quotes replace the estimate once a job type + car size has this many, from this many garages. */
export const MIN_QUOTES = 20;
export const MIN_QUOTE_GARAGES = 5;
/** Only quotes from this many recent days count. */
export const QUOTE_WINDOW_DAYS = 180;

export type PriceGuide = {
  low: number;
  high: number;
  basis:
    | { kind: 'GARAGE_PRICE_LISTS'; garages: number }
    | { kind: 'WEYRO_QUOTES'; quotes: number; garages: number };
};

const roundTo50 = (n: number) => Math.max(50, Math.round(n / 50) * 50);

/** Linear-interpolated percentile (same as Postgres percentile_cont) of sorted numbers. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Estimate from garages' price lists: each garage gives its usual low–high for the job and size.
 * Needs MIN_GARAGE_PRICE_LISTS different garages; the range is the median of their lows to the
 * median of their highs (one garage can't move it much).
 */
export function priceGuideFromPriceLists(rows: { providerId: string; low: number; high: number }[]): PriceGuide | null {
  const byGarage = new Map<string, { low: number; high: number }>();
  for (const r of rows) {
    if (Number.isFinite(r.low) && Number.isFinite(r.high) && r.low > 0 && r.high >= r.low) byGarage.set(r.providerId, r);
  }
  if (byGarage.size < MIN_GARAGE_PRICE_LISTS) return null;
  const lows = [...byGarage.values()].map((r) => r.low).sort((a, b) => a - b);
  const highs = [...byGarage.values()].map((r) => r.high).sort((a, b) => a - b);
  const low = roundTo50(percentile(lows, 0.5));
  const high = Math.max(low, roundTo50(percentile(highs, 0.5)));
  return { low, high, basis: { kind: 'GARAGE_PRICE_LISTS', garages: byGarage.size } };
}

/**
 * Range from real quotes on Weyro: needs MIN_QUOTES quotes from MIN_QUOTE_GARAGES garages. Obvious
 * outliers (above 5x the median) are dropped, then the 25th to 75th percentile is the range.
 */
export function priceGuideFromQuotes(rows: { providerId: string; total: number }[]): PriceGuide | null {
  const valid = rows.filter((r) => Number.isFinite(r.total) && r.total > 0);
  const sortedAll = valid.map((r) => r.total).sort((a, b) => a - b);
  if (sortedAll.length === 0) return null;
  const median = percentile(sortedAll, 0.5);
  const kept = valid.filter((r) => r.total <= median * 5);
  const garages = new Set(kept.map((r) => r.providerId)).size;
  if (kept.length < MIN_QUOTES || garages < MIN_QUOTE_GARAGES) return null;
  const sorted = kept.map((r) => r.total).sort((a, b) => a - b);
  const low = roundTo50(percentile(sorted, 0.25));
  const high = Math.max(low, roundTo50(percentile(sorted, 0.75)));
  return { low, high, basis: { kind: 'WEYRO_QUOTES', quotes: kept.length, garages } };
}

/** Real quotes first, then garages' price lists, else nothing. */
export function choosePriceGuide(
  quotes: { providerId: string; total: number }[],
  priceLists: { providerId: string; low: number; high: number }[],
): PriceGuide | null {
  return priceGuideFromQuotes(quotes) ?? priceGuideFromPriceLists(priceLists);
}
