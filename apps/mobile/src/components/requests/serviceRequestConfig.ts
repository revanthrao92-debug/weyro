import { CAR_SIZE_LABELS, jobTypeForFormValue, type CarSize, type JobTypeId } from '@weyro/api-contracts';
import type { CreateServiceRequest } from '@/hooks/useRequests';
import type { PickedLocation } from '@/maps/types';
import { haversineMeters } from '@/maps/geo';
import type { Vehicle } from '@/hooks/useProfile';

export type ServiceCategory =
  | 'REPAIR'
  | 'MAINTENANCE'
  | 'SPARE_PART'
  | 'TOWING'
  | 'ROADSIDE'
  | 'INSPECTION'
  | 'DETAILING';

export type Urgency = 'NORMAL' | 'URGENT' | 'EMERGENCY';
export type DraftValues = Record<string, string>;
export type SpareFulfillment = 'PICKUP' | 'DELIVERY';

export type ManualVehicle = { make: string; model: string; year: string };

export type FieldOption = { value: string; label: string };

export type FieldConfig = {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'chips' | 'date';
  required?: boolean;
  placeholder?: string;
  help?: string;
  options?: FieldOption[];
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  unit?: string;
  /** Label used in the provider-facing description (defaults to label). */
  descriptionLabel?: string;
  /** Date must not be before today. */
  future?: boolean;
  /** Date must not be after today. */
  past?: boolean;
  /** Chips: more than one can be picked (stored as "A, B"). */
  multiple?: boolean;
  /** Look only: draw the options as a car. Never affects values, checks or what is sent. */
  display?: 'car';
};

export type DraftContext = {
  values: DraftValues;
  urgency: Urgency;
  /** Explicitly chosen points. Saved addresses are applied by the helpers. */
  location: PickedLocation | null;
  dropoff: PickedLocation | null;
  savedLocation: PickedLocation | null;
  selectedVehicle: Vehicle | null;
  manualVehicle: ManualVehicle;
  spareFulfillment: SpareFulfillment;
  photoCount: number;
};

export type PhotoConfig = {
  label: string;
  help: string;
  max: number;
};

export type ServiceConfig = {
  category: ServiceCategory;
  label: string;
  detail: string;
  title: string;
  subtitle: string;
  fields: FieldConfig[];
  photos?: PhotoConfig;
  locationMode: 'optional' | 'required' | 'trip' | 'spare';
  /** Show location: saved addresses do not satisfy these services. */
  requiresExplicitLocation?: boolean;
  locationLabel: string;
  locationHelp: string;
  locationError: string;
  urgencyMode: 'none' | 'select';
  defaults?: DraftValues;
  titleFor: (ctx: DraftContext) => string;
  extraDescription?: (ctx: DraftContext) => string[];
  prefill?: (title: string) => DraftValues;
};

export type RequestErrorMap = Record<string, string>;

const DAMAGE_TYPES = [
  'Dent',
  'Scratch',
  'Crack',
  'Broken part',
  'Paint damage',
  'Other',
];

const AREAS = [
  'Front bumper',
  'Rear bumper',
  'Bonnet',
  'Door',
  'Fender',
  'Roof',
  'Windscreen',
  'Interior',
  'Underside',
  'Other',
];

const yesNo = (yes = 'Yes', no = 'No'): FieldOption[] => [
  { value: yes, label: yes },
  { value: no, label: no },
];

export const ROADSIDE_KIND_MAP: Record<
  string,
  'BATTERY' | 'TYRE' | 'FUEL' | undefined
> = {
  Battery: 'BATTERY',
  'Flat tyre': 'TYRE',
  'Out of fuel': 'FUEL',
  Other: undefined,
};

const SERVICE_LIST: ServiceConfig[] = [
  {
    category: 'REPAIR',
    label: 'Repair',
    detail: 'Bodywork, dents, paint',
    title: 'Report damage',
    subtitle: 'Tell us what happened. Verified garages nearby send quotes.',
    fields: [
      {
        key: 'damageType',
        label: 'Damage type',
        type: 'chips',
        required: true,
        options: DAMAGE_TYPES.map((value) => ({ value, label: value })),
      },
      {
        key: 'affectedArea',
        label: 'Affected area',
        type: 'chips',
        display: 'car',
        required: true,
        options: AREAS.map((value) => ({ value, label: value })),
      },
      {
        key: 'issue',
        label: 'Describe the issue',
        type: 'textarea',
        required: true,
        minLength: 10,
        maxLength: 600,
        placeholder: 'What happened, and what needs fixing?',
      },
      {
        key: 'drivable',
        label: 'Is the vehicle drivable?',
        descriptionLabel: 'Drivable',
        type: 'chips',
        required: true,
        options: yesNo().concat([{ value: 'Not sure', label: 'Not sure' }]),
      },
      {
        key: 'serviceMode',
        label: 'Where should the work happen?',
        descriptionLabel: 'Service mode',
        type: 'chips',
        required: true,
        options: [
          { value: 'WORKSHOP_VISIT', label: 'Drop off at garage' },
          { value: 'ON_SITE', label: 'At my location' },
        ],
      },
    ],
    photos: {
      label: 'Photos of the damage',
      help: 'Up to 4 photos. Clear, well-lit shots get accurate quotes.',
      max: 4,
    },
    locationMode: 'optional',
    locationLabel: 'Vehicle location',
    locationHelp: 'Saved address is used unless you change it.',
    locationError: 'Add the vehicle location so garages can reach you.',
    urgencyMode: 'none',
    defaults: { serviceMode: 'WORKSHOP_VISIT' },
    titleFor: (ctx) => {
      const area = ctx.values.affectedArea;
      const damage = ctx.values.damageType;
      if (!area || !damage) return 'Repair request';
      const subject = area === 'Other' ? 'Vehicle' : area;
      return damage === 'Other'
        ? `${subject} damage`
        : `${subject} ${damage.toLowerCase()}`;
    },
    prefill: (title) => ({ issue: title }),
  },
  {
    category: 'MAINTENANCE',
    label: 'Maintenance',
    detail: 'Oil, filters, scheduled service',
    title: 'Book maintenance',
    subtitle: 'Tell us what the vehicle needs. Garages send service quotes.',
    fields: [
      {
        key: 'serviceType',
        label: 'Service type',
        descriptionLabel: 'Service',
        type: 'chips',
        required: true,
        options: [
          { value: 'Oil & filter', label: 'Oil & filter' },
          { value: 'Full service', label: 'Full service' },
          { value: 'Brakes', label: 'Brakes' },
          { value: 'Tyres', label: 'Tyres' },
          { value: 'AC service', label: 'AC service' },
          { value: 'Suspension', label: 'Suspension' },
          { value: 'Diagnostics', label: 'Diagnostics' },
          { value: 'Other', label: 'Other' },
        ],
      },
      {
        key: 'odometer',
        label: 'Current odometer',
        descriptionLabel: 'Odometer',
        type: 'number',
        required: true,
        min: 0,
        max: 1000000,
        unit: 'km',
        placeholder: 'e.g. 42500',
        help: 'Kilometres on the clock.',
      },
      {
        key: 'serviceMode',
        label: 'How should the service happen?',
        descriptionLabel: 'Service mode',
        type: 'chips',
        required: true,
        options: [
          { value: 'WORKSHOP_VISIT', label: 'Drop off at garage' },
          { value: 'ON_SITE', label: 'At my location' },
        ],
      },
      {
        key: 'preferredDate',
        label: 'Preferred appointment',
        descriptionLabel: 'Preferred date',
        type: 'date',
        required: true,
        future: true,
        help: 'Garages confirm the exact slot.',
      },
      {
        key: 'notes',
        label: 'Additional requirements',
        type: 'textarea',
        maxLength: 600,
        placeholder: 'Anything else the garage should know?',
      },
    ],
    locationMode: 'optional',
    locationLabel: 'Service location',
    locationHelp: 'Garage visit or your address — saved address is used by default.',
    locationError: 'Add the service location so garages can plan the work.',
    urgencyMode: 'none',
    defaults: { serviceMode: 'WORKSHOP_VISIT' },
    titleFor: (ctx) =>
      ctx.values.serviceType && ctx.values.serviceType !== 'Other'
        ? ctx.values.serviceType
        : 'Maintenance service',
    prefill: (title): DraftValues => {
      if (/standard/i.test(title)) return { serviceType: 'Full service' };
      if (/ac/i.test(title)) return { serviceType: 'AC service' };
      return { notes: title };
    },
  },
  {
    category: 'SPARE_PART',
    label: 'Spare parts',
    detail: 'Genuine and aftermarket',
    title: 'Request a part',
    subtitle: 'Describe the part. Dealers reply with price and availability.',
    fields: [
      {
        key: 'partName',
        label: 'Part name',
        descriptionLabel: 'Part',
        type: 'text',
        required: true,
        maxLength: 100,
        placeholder: 'e.g. Front brake pads',
      },
      {
        key: 'partNumber',
        label: 'Part / OEM number',
        descriptionLabel: 'Part number',
        type: 'text',
        maxLength: 60,
        help: 'Optional. Helps dealers quote the exact part.',
        placeholder: 'e.g. 04465-0K290',
      },
      {
        key: 'quantity',
        label: 'Quantity',
        type: 'number',
        required: true,
        min: 1,
        max: 99,
        placeholder: '1',
      },
      {
        key: 'condition',
        label: 'New or used',
        descriptionLabel: 'Condition',
        type: 'chips',
        options: [
          { value: 'New (OEM)', label: 'New (OEM)' },
          { value: 'New (aftermarket)', label: 'New (aftermarket)' },
          { value: 'Used', label: 'Used' },
          { value: 'No preference', label: 'No preference' },
        ],
      },
      {
        key: 'fitment',
        label: 'Vehicle compatibility',
        descriptionLabel: 'Fitment',
        type: 'textarea',
        maxLength: 500,
        placeholder: 'Engine, variant or fitment notes (optional)',
      },
    ],
    photos: {
      label: 'Part photos',
      help: 'Up to 4 photos of the old part or the label.',
      max: 4,
    },
    locationMode: 'spare',
    locationLabel: 'Your location',
    locationHelp: 'Used only to show dealers how far the part must travel.',
    locationError: 'Add a location so dealers can judge the distance.',
    urgencyMode: 'none',
    defaults: { quantity: '1', condition: 'No preference' },
    titleFor: (ctx) => {
      const name = ctx.values.partName?.trim() || 'Spare part';
      const qty = Number(ctx.values.quantity || 1);
      return qty > 1 ? `${name} ×${qty}` : name;
    },
    extraDescription: (ctx) => {
      const lines: string[] = [];
      if (ctx.selectedVehicle) {
        lines.push(
          `Vehicle: ${ctx.selectedVehicle.make} ${ctx.selectedVehicle.model}${
            ctx.selectedVehicle.year ? ` ${ctx.selectedVehicle.year}` : ''
          }${ctx.selectedVehicle.registrationNumber ? ` (${ctx.selectedVehicle.registrationNumber})` : ''}`,
        );
      }
      lines.push(
        `Fulfilment: ${ctx.spareFulfillment === 'DELIVERY' ? 'Delivery' : 'Dealer pickup'}`,
      );
      // No address here: the description is shown to every business, while the address field is
      // masked by the server until a business wins the job.
      return lines;
    },
    prefill: (title) => ({ partName: title }),
  },
  {
    category: 'TOWING',
    label: 'Towing',
    detail: 'Flatbed, wheel-lift',
    title: 'Request a tow',
    subtitle: 'Set the pickup and destination so towers can quote the trip.',
    fields: [
      {
        key: 'vehicleCondition',
        label: 'Vehicle condition',
        type: 'chips',
        required: true,
        options: [
          { value: 'Starts and drives', label: 'Starts and drives' },
          { value: "Starts but won't move", label: "Starts but won't move" },
          { value: "Won't start", label: "Won't start" },
          { value: 'Accident damage', label: 'Accident damage' },
          { value: 'Wheels locked', label: 'Wheels locked' },
        ],
      },
      {
        key: 'towingType',
        label: 'Towing equipment',
        descriptionLabel: 'Equipment',
        type: 'chips',
        required: true,
        options: [
          { value: 'FLATBED', label: 'Flatbed' },
          { value: 'HOOK_AND_CHAIN', label: 'Hook & chain / wheel-lift' },
          { value: 'MOTORCYCLE', label: 'Motorcycle' },
          { value: 'ANY', label: 'Any suitable' },
        ],
      },
      {
        key: 'pickupTime',
        label: 'When do you need the tow?',
        descriptionLabel: 'Pickup time',
        type: 'chips',
        required: true,
        options: [
          { value: 'Now', label: 'Now' },
          { value: 'Within 1 hour', label: 'Within 1 hour' },
          { value: 'Today', label: 'Today' },
          { value: 'Tomorrow', label: 'Tomorrow' },
        ],
      },
      {
        key: 'vehicleWeight',
        label: 'Approximate vehicle weight',
        descriptionLabel: 'Vehicle weight',
        type: 'chips',
        required: true,
        options: [
          { value: '1200', label: 'Up to 1,500 kg' },
          { value: '2000', label: '1,500–2,500 kg' },
          { value: '3000', label: 'Over 2,500 kg' },
        ],
      },
    ],
    locationMode: 'trip',
    requiresExplicitLocation: true,
    locationLabel: 'Pickup point',
    locationHelp: 'Where is the vehicle now? Drag the pin to fine-tune.',
    locationError: 'Confirm the pickup point.',
    urgencyMode: 'none',
    defaults: { pickupTime: 'Today' },
    titleFor: (ctx) =>
      ctx.dropoff ? `Tow to ${shortPlace(ctx.dropoff)}` : 'Towing request',
    prefill: (title): DraftValues => {
      if (/wheel|hook/i.test(title)) return { towingType: 'HOOK_AND_CHAIN' };
      return {};
    },
  },
  {
    category: 'ROADSIDE',
    label: 'Roadside',
    detail: 'Battery, tyre, fuel',
    title: 'Roadside assistance',
    subtitle: 'Confirm where you are so the nearest help can reach you.',
    fields: [
      {
        key: 'assistanceType',
        label: 'What do you need?',
        descriptionLabel: 'Assistance',
        type: 'chips',
        required: true,
        options: [
          { value: 'Battery', label: 'Battery' },
          { value: 'Flat tyre', label: 'Flat tyre' },
          { value: 'Out of fuel', label: 'Out of fuel' },
          { value: 'Other', label: 'Other' },
        ],
      },
      {
        key: 'issue',
        label: 'Describe the problem',
        descriptionLabel: 'Problem',
        type: 'textarea',
        required: true,
        minLength: 10,
        maxLength: 600,
        placeholder: 'e.g. Battery is flat and the car will not start.',
      },
    ],
    locationMode: 'required',
    requiresExplicitLocation: true,
    locationLabel: 'Assistance location',
    locationHelp: 'Use your current location or drop a pin where help is needed.',
    locationError: 'Confirm where you need help.',
    urgencyMode: 'select',
    titleFor: (ctx) =>
      ctx.values.assistanceType
        ? `${ctx.values.assistanceType} assistance`
        : 'Roadside assistance',
    extraDescription: (ctx) => [
      `Urgency: ${urgencyLabel(ctx.urgency)}`,
    ],
    prefill: (title): DraftValues => {
      if (/battery/i.test(title)) return { assistanceType: 'Battery' };
      if (/tyre|tire/i.test(title)) return { assistanceType: 'Flat tyre' };
      if (/fuel/i.test(title)) return { assistanceType: 'Out of fuel' };
      return { issue: title };
    },
  },
  {
    category: 'INSPECTION',
    label: 'Inspection',
    detail: 'Pre-purchase, 200-point',
    title: 'Book an inspection',
    subtitle: 'Choose where and when the vehicle will be inspected.',
    fields: [
      {
        key: 'inspectionType',
        label: 'Inspection type',
        descriptionLabel: 'Inspection',
        type: 'chips',
        required: true,
        options: [
          { value: 'Pre-purchase', label: 'Pre-purchase' },
          { value: 'Insurance', label: 'Insurance' },
          { value: 'Post-repair', label: 'Post-repair' },
          { value: 'Roadworthy', label: 'Roadworthy' },
          { value: 'Diagnostics', label: 'Diagnostics' },
        ],
      },
      {
        key: 'serviceMode',
        label: 'Where should the inspection happen?',
        descriptionLabel: 'Inspection mode',
        type: 'chips',
        required: true,
        options: [
          { value: 'WORKSHOP_VISIT', label: 'At garage' },
          { value: 'ON_SITE', label: 'At my location' },
        ],
      },
      {
        key: 'preferredDate',
        label: 'Preferred date',
        type: 'date',
        required: true,
        future: true,
      },
      {
        key: 'preferredTime',
        label: 'Preferred time',
        type: 'chips',
        required: true,
        options: [
          { value: 'Morning (9–12)', label: 'Morning (9–12)' },
          { value: 'Afternoon (12–4)', label: 'Afternoon (12–4)' },
          { value: 'Evening (4–7)', label: 'Evening (4–7)' },
        ],
      },
      {
        key: 'notes',
        label: 'Additional requirements',
        type: 'textarea',
        maxLength: 600,
        placeholder: 'Anything the inspector should know?',
      },
    ],
    locationMode: 'required',
    requiresExplicitLocation: true,
    // Fits both answers, at a garage and at the customer's place.
    locationLabel: 'Vehicle location',
    locationHelp: 'Garages near here get your request. If you chose your location, the inspector comes here.',
    locationError: 'Confirm where the vehicle is.',
    urgencyMode: 'none',
    defaults: { serviceMode: 'WORKSHOP_VISIT' },
    titleFor: (ctx) =>
      ctx.values.inspectionType
        ? `${ctx.values.inspectionType} inspection`
        : 'Vehicle inspection',
    prefill: (title): DraftValues => {
      if (/pre-purchase/i.test(title)) return { inspectionType: 'Pre-purchase' };
      return { notes: title };
    },
  },
  {
    category: 'DETAILING',
    label: 'Detail Studio',
    detail: 'Wash, polish, ceramic, PPF',
    title: 'Detail Studio',
    subtitle: 'Pick what your car needs. Detailing studios and garages send quotes.',
    fields: [
      {
        key: 'detailingServices',
        label: 'What should be done?',
        descriptionLabel: 'Services',
        type: 'chips',
        multiple: true,
        required: true,
        help: 'Pick one or more.',
        options: [
          'Exterior wash',
          'Foam wash',
          'Interior deep clean',
          'Polishing',
          'Ceramic coating',
          'PPF',
          'Headlight restoration',
          'Engine bay clean',
          'Anti-rust coating',
        ].map((value) => ({ value, label: value })),
      },
      {
        key: 'carSize',
        label: 'Car size',
        type: 'chips',
        required: true,
        help: 'Prices depend on the size of the car.',
        options: ['Hatchback', 'Sedan', 'SUV', 'MUV'].map((value) => ({ value, label: value })),
      },
      {
        key: 'serviceMode',
        label: 'Where should it be done?',
        descriptionLabel: 'Service mode',
        type: 'chips',
        required: true,
        options: [
          { value: 'WORKSHOP_VISIT', label: 'At the studio' },
          { value: 'ON_SITE', label: 'At my home/office' },
        ],
      },
      {
        key: 'preferredDate',
        label: 'Preferred date',
        type: 'date',
        required: true,
        future: true,
        help: 'The studio confirms the exact slot.',
      },
      {
        key: 'notes',
        label: 'Anything else?',
        descriptionLabel: 'Notes',
        type: 'textarea',
        maxLength: 600,
        placeholder: 'e.g. pet hair in the back seat, coffee stain on the roof',
      },
    ],
    photos: {
      label: 'Photos of the car',
      help: 'Optional. Helps the studio quote a fair price.',
      max: 4,
    },
    locationMode: 'optional',
    locationLabel: 'Your location',
    locationHelp: 'Your address for doorstep service, or to find studios near you.',
    locationError: 'Add your location so studios near you can quote.',
    urgencyMode: 'none',
    defaults: { serviceMode: 'WORKSHOP_VISIT' },
    titleFor: (ctx) => {
      const picked = chipValues(ctx.values.detailingServices);
      if (picked.length === 0) return 'Car detailing';
      return picked.length === 1 ? picked[0] : `${picked[0]} + ${picked.length - 1} more`;
    },
    prefill: (title): DraftValues => ({ notes: title }),
  },
];

export const SERVICE_CONFIGS = Object.fromEntries(
  SERVICE_LIST.map((config) => [config.category, config]),
) as Record<ServiceCategory, ServiceConfig>;

export const SERVICE_LIST_ORDER = SERVICE_LIST;

export function isServiceCategory(value: unknown): value is ServiceCategory {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(SERVICE_CONFIGS, value)
  );
}

/** ---------------------------------------------------------------- dates */

const pad = (value: number) => String(value).padStart(2, '0');

export function todayISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDaysISO(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isValidISODate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/** A typed date ("30/12/2026", also with - or .) as YYYY-MM-DD; anything else stays as typed. */
export function dateFromText(text: string): string {
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text.trim());
  if (!match) return text;
  const iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return isValidISODate(iso) ? iso : text;
}

/** What the date box shows: day first, as people write it here. */
export function dateToText(value: string): string {
  return isValidISODate(value) ? value.split('-').reverse().join('/') : value;
}

export function prettyDate(value: string): string {
  if (!isValidISODate(value)) return value;
  const [year, month, day] = value.split('-').map(Number);
  // Fixed locale: this text goes into the request providers read, so it must
  // not depend on the customer's phone settings (matches the app's other en-IN formatting).
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/** ------------------------------------------------------------- display */

/** The picked values of a multi-select chip field ("A, B" → ["A", "B"]). */
export function chipValues(value: string | undefined): string[] {
  return (value ?? '').split(',').map((part) => part.trim()).filter(Boolean);
}

/** Tap on a multi-select chip: add or remove it, keeping the options' order. */
export function toggleChip(field: FieldConfig, value: string | undefined, tapped: string): string {
  const picked = new Set(chipValues(value));
  if (picked.has(tapped)) picked.delete(tapped);
  else picked.add(tapped);
  return (field.options ?? [])
    .filter((option) => picked.has(option.value))
    .map((option) => option.value)
    .join(', ');
}

export function displayFieldValue(
  field: FieldConfig,
  value: string | undefined,
): string {
  const raw = (value ?? '').trim();
  if (!raw) return '';
  if (field.type === 'chips') {
    const labelOf = (part: string) =>
      field.options?.find((option) => option.value === part)?.label ?? part;
    return field.multiple ? chipValues(raw).map(labelOf).join(', ') : labelOf(raw);
  }
  if (field.type === 'date') return prettyDate(raw);
  if (field.type === 'number') {
    const number = Number(raw);
    const formatted = Number.isFinite(number)
      ? number.toLocaleString('en-IN')
      : raw;
    return field.unit ? `${formatted} ${field.unit}` : formatted;
  }
  return raw;
}

export function urgencyLabel(urgency: Urgency): string {
  switch (urgency) {
    case 'EMERGENCY':
      return 'Emergency';
    case 'URGENT':
      return 'Urgent';
    default:
      return 'Normal';
  }
}

function shortPlace(place: PickedLocation): string {
  return place.label?.trim() || place.address.split(',')[0] || 'destination';
}

const clip = (value: string, max: number) =>
  value.length > max ? value.slice(0, max) : value;

/** ------------------------------------------------------------ validation */

export function validateField(
  field: FieldConfig,
  value: string | undefined,
): string | null {
  const raw = (value ?? '').trim();
  if (!raw) {
    if (!field.required) return null;
    return field.label.endsWith('?') ? 'Answer this question.' : `${field.label} is required.`;
  }

  if (field.type === 'chips') {
    const parts = field.multiple ? chipValues(raw) : [raw];
    const valid = parts.every((part) => field.options?.some((option) => option.value === part) ?? true);
    return valid ? null : `Choose ${field.label.toLowerCase()}.`;
  }

  if (field.type === 'number') {
    if (!/^\d+$/.test(raw)) return 'Use whole numbers only.';
    const number = Number(raw);
    if (field.min !== undefined && number < field.min) {
      return `Minimum ${field.min}.`;
    }
    if (field.max !== undefined && number > field.max) {
      return `Maximum ${field.max}.`;
    }
  }

  if (field.type === 'date') {
    if (!isValidISODate(raw)) return 'Enter a real date, like 30/12/2026.';
    if (field.future && raw < todayISO()) return 'Choose today or a later date.';
    if (field.past && raw > todayISO()) return 'Choose today or an earlier date.';
  }

  if (field.minLength && raw.length < field.minLength) {
    return `Add at least ${field.minLength} characters.`;
  }
  if (field.maxLength && raw.length > field.maxLength) {
    return `Keep this under ${field.maxLength} characters.`;
  }
  return null;
}

export function errorStep(key: string): 1 | 2 {
  return ['vehicle', 'manualMake', 'manualModel', 'manualYear', 'location', 'dropoff', 'spareFulfillment'].includes(
    key,
  )
    ? 2
    : 1;
}

export function effectiveLocationFor(
  config: ServiceConfig,
  ctx: DraftContext,
): PickedLocation | null {
  if (config.locationMode === 'spare' && ctx.spareFulfillment === 'PICKUP') {
    return ctx.savedLocation ?? ctx.location;
  }
  if (config.requiresExplicitLocation) return ctx.location;
  return ctx.location ?? ctx.savedLocation;
}

export function validateDraft(
  config: ServiceConfig,
  ctx: DraftContext,
): { errors: RequestErrorMap; firstStep: 1 | 2 } {
  const errors: RequestErrorMap = {};

  config.fields.forEach((field) => {
    const message = validateField(field, ctx.values[field.key]);
    if (message) errors[field.key] = message;
  });

  // Vehicle: a saved vehicle, or complete manual details.
  if (!ctx.selectedVehicle) {
    const { make, model, year } = ctx.manualVehicle;
    const manualMissing = !make.trim() && !model.trim() && !year.trim();
    if (manualMissing) {
      errors.vehicle = 'Choose a saved vehicle or enter its details.';
    } else {
      if (!make.trim()) errors.manualMake = 'Make is required.';
      if (!model.trim()) errors.manualModel = 'Model is required.';
      if (!year.trim()) {
        errors.manualYear = 'Year is required.';
      } else {
        const numericYear = Number(year);
        const maxYear = new Date().getFullYear() + 1;
        if (
          !/^\d{4}$/.test(year) ||
          numericYear < 1980 ||
          numericYear > maxYear
        ) {
          errors.manualYear = `Enter a year between 1980 and ${maxYear}.`;
        }
      }
      if (!errors.manualMake && !errors.manualModel && !errors.manualYear) {
        // Complete manual vehicle — valid.
      }
    }
  }

  const pickup = effectiveLocationFor(config, ctx);
  if (!pickup) errors.location = config.locationError;

  if (config.locationMode === 'trip') {
    if (!ctx.dropoff) {
      errors.dropoff = 'Add the destination.';
    } else if (pickup && haversineMeters(pickup, ctx.dropoff) < 50) {
      errors.dropoff = 'Pickup and destination look like the same place.';
    }
  }

  const description = composeDescription(config, ctx);
  if (description.length > 2000) {
    errors.description = 'Details are too long — shorten the notes.';
  }

  const firstStep = Object.keys(errors).some((key) => errorStep(key) === 1)
    ? 1
    : 2;
  return { errors, firstStep };
}

/** ------------------------------------------------------------- compose */

export function composeDescription(
  config: ServiceConfig,
  ctx: DraftContext,
): string {
  const lines = config.fields
    .map((field) => {
      const value = displayFieldValue(field, ctx.values[field.key]);
      return value ? `${field.descriptionLabel ?? field.label}: ${value}` : null;
    })
    .filter((line): line is string => Boolean(line));

  const extras = config.extraDescription?.(ctx) ?? [];
  return [...lines, ...extras].join('\n').trim();
}

export function composeTitle(config: ServiceConfig, ctx: DraftContext): string {
  return clip(config.titleFor(ctx).trim() || config.label, 150);
}

export function initialValues(
  config: ServiceConfig,
  prefillTitle?: string,
  urgencyParam?: string,
): DraftValues {
  const values: DraftValues = { ...(config.defaults ?? {}) };
  if (prefillTitle) {
    Object.assign(values, config.prefill?.(prefillTitle) ?? {});
  }
  if (config.category === 'TOWING' && urgencyParam === 'EMERGENCY') {
    values.pickupTime = 'Now';
  }
  return values;
}

/**
 * Towing captures timing as the pickup window, so urgency is derived instead of
 * asking the same question twice. Other services use the selected urgency.
 */
export function resolveUrgency(
  config: ServiceConfig,
  values: DraftValues,
  urgency: Urgency,
): Urgency {
  if (config.category === 'TOWING') {
    if (values.pickupTime === 'Now') return 'EMERGENCY';
    if (values.pickupTime === 'Within 1 hour') return 'URGENT';
    return 'NORMAL';
  }
  return urgency;
}

export function initialUrgency(
  config: ServiceConfig,
  urgencyParam?: string,
): Urgency {
  if (urgencyParam === 'NORMAL' || urgencyParam === 'URGENT' || urgencyParam === 'EMERGENCY') {
    return urgencyParam;
  }
  return config.category === 'ROADSIDE' ? 'URGENT' : 'NORMAL';
}


/** -------------------------------------------------------------- submit */

export function buildPayload(
  config: ServiceConfig,
  ctx: DraftContext,
  extras: {
    photos: string[];
  },
): CreateServiceRequest {
  const place = effectiveLocationFor(config, ctx);
  if (!place) throw new Error('Location is required before submitting.');

  const payload: CreateServiceRequest = {
    category: config.category,
    title: composeTitle(config, ctx),
    description: composeDescription(config, ctx),
    address: place.address,
    latitude: place.latitude,
    longitude: place.longitude,
    urgency: resolveUrgency(config, ctx.values, ctx.urgency),
    mediaUrls: extras.photos,
    damagePhotos: extras.photos,
  };

  if (ctx.selectedVehicle) {
    payload.vehicleId = ctx.selectedVehicle.id;
  } else {
    payload.vehicleMake = ctx.manualVehicle.make.trim();
    payload.vehicleModel = ctx.manualVehicle.model.trim();
    payload.vehicleYear = Number(ctx.manualVehicle.year);
  }

  if (config.category === 'TOWING') {
    if (!ctx.dropoff) throw new Error('Destination is required before submitting.');
    payload.fulfillmentType = 'TOW_TO_GARAGE';
    payload.dropoffAddress = ctx.dropoff.address;
    payload.dropoffLatitude = ctx.dropoff.latitude;
    payload.dropoffLongitude = ctx.dropoff.longitude;
    payload.towingVehicleType = ctx.values.towingType as
      | 'FLATBED'
      | 'HOOK_AND_CHAIN'
      | 'MOTORCYCLE'
      | 'ANY';
    const weight = Number(ctx.values.vehicleWeight);
    if (Number.isFinite(weight) && weight > 0) {
      payload.vehicleWeightKg = weight;
    }
  } else if (config.category === 'SPARE_PART') {
    payload.fulfillmentType =
      ctx.spareFulfillment === 'DELIVERY' ? 'PARTS_SHIPPING' : 'WORKSHOP_VISIT';
  } else if (config.category === 'ROADSIDE') {
    payload.fulfillmentType = 'ON_SITE';
    payload.roadsideKind =
      ROADSIDE_KIND_MAP[ctx.values.assistanceType] ?? undefined;
  } else {
    // Repair, maintenance, inspection and detailing all collect an explicit service mode.
    payload.fulfillmentType =
      ctx.values.serviceMode === 'ON_SITE' ? 'ON_SITE' : 'WORKSHOP_VISIT';
  }

  const { jobType, carSize } = priceKeysFor(config.category, ctx.values);
  if (jobType) payload.jobType = jobType;
  if (carSize) payload.carSize = carSize;

  return payload;
}

const BODY_PANELS = ['Front bumper', 'Rear bumper', 'Bonnet', 'Door', 'Fender', 'Roof'];
/** The detailing form's size answers are the shared size labels ("Hatchback", "SUV", ...). */
const CAR_SIZE_BY_ANSWER = Object.fromEntries(
  Object.entries(CAR_SIZE_LABELS).map(([size, label]) => [label, size as CarSize]),
) as Record<string, CarSize>;

/**
 * Price guide keys from answers the form already asks, so customers get no new question
 * (docs/PRICE_SUGGESTIONS_PLAN.md). Null when the answers aren't one standard job ("Other",
 * several detailing services, damage that isn't one body panel or the windscreen).
 */
export function priceKeysFor(
  category: ServiceCategory,
  values: DraftValues,
): { jobType: JobTypeId | null; carSize: CarSize | null } {
  if (category === 'MAINTENANCE') return { jobType: jobTypeForFormValue(category, values.serviceType), carSize: null };
  if (category === 'INSPECTION') return { jobType: jobTypeForFormValue(category, values.inspectionType), carSize: null };
  if (category === 'DETAILING') {
    const picked = chipValues(values.detailingServices);
    return {
      jobType: picked.length === 1 ? jobTypeForFormValue(category, picked[0]) : null,
      carSize: CAR_SIZE_BY_ANSWER[values.carSize] ?? null,
    };
  }
  if (category === 'REPAIR') {
    if (['Dent', 'Scratch', 'Paint damage'].includes(values.damageType) && BODY_PANELS.includes(values.affectedArea)) {
      return { jobType: 'BODY_PANEL_REPAIR', carSize: null };
    }
    if (values.affectedArea === 'Windscreen' && ['Crack', 'Broken part'].includes(values.damageType)) {
      return { jobType: 'WINDSCREEN_REPLACEMENT', carSize: null };
    }
  }
  return { jobType: null, carSize: null };
}
