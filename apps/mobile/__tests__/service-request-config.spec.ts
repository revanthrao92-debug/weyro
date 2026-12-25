/* global describe, it, expect */
/**
 * Service-specific request flows — field sets, validation and the mapping into
 * the existing CreateServiceRequest contract.
 */
import {
  SERVICE_CONFIGS,
  addDaysISO,
  buildPayload,
  composeDescription,
  priceKeysFor,
  composeTitle,
  displayFieldValue,
  initialValues,
  toggleChip,
  validateField,
  dateFromText,
  dateToText,
  initialUrgency,
  resolveUrgency,
  validateDraft,
  type DraftContext,
  type DraftValues,
  type ServiceCategory,
} from '../src/components/requests/serviceRequestConfig';
import type { Vehicle } from '../src/hooks/useProfile';
import type { PickedLocation } from '../src/maps';

const HOME: PickedLocation = {
  address: '12th Main Road, Indiranagar, Bengaluru',
  latitude: 12.9784,
  longitude: 77.6408,
  label: 'Home',
};

const KORAMANGALA: PickedLocation = {
  address: 'Koramangala 5th Block, Bengaluru',
  latitude: 12.9352,
  longitude: 77.6245,
  label: 'Office',
};

const VEHICLE: Vehicle = {
  id: 'vehicle-1',
  customerId: 'customer-1',
  make: 'Hyundai',
  model: 'Creta',
  year: 2022,
  registrationNumber: 'KA01AB1234',
  fuelType: 'PETROL',
  createdAt: '2026-01-01T00:00:00Z',
};

function context(
  values: DraftValues,
  overrides: Partial<DraftContext> = {},
): DraftContext {
  return {
    values,
    urgency: 'NORMAL',
    location: null,
    dropoff: null,
    savedLocation: HOME,
    selectedVehicle: VEHICLE,
    manualVehicle: { make: '', model: '', year: '' },
    spareFulfillment: 'PICKUP',
    photoCount: 0,
    ...overrides,
  };
}

const validValues: Record<ServiceCategory, DraftValues> = {
  REPAIR: {
    damageType: 'Dent',
    affectedArea: 'Front bumper',
    issue: 'Deep dent on the front bumper after a parking knock.',
    drivable: 'No',
    serviceMode: 'WORKSHOP_VISIT',
  },
  MAINTENANCE: {
    serviceType: 'Full service',
    odometer: '42500',
    serviceMode: 'WORKSHOP_VISIT',
    preferredDate: addDaysISO(2),
  },
  SPARE_PART: {
    partName: 'Front brake pads',
    partNumber: '04465-0K290',
    quantity: '2',
    condition: 'New (OEM)',
    fitment: '1.5 diesel, 2022 facelift',
  },
  TOWING: {
    vehicleCondition: "Won't start",
    towingType: 'FLATBED',
    pickupTime: 'Now',
    vehicleWeight: '2000',
  },
  ROADSIDE: {
    assistanceType: 'Battery',
    issue: 'Battery is flat and the car will not start.',
  },
  INSPECTION: {
    inspectionType: 'Pre-purchase',
    serviceMode: 'WORKSHOP_VISIT',
    preferredDate: addDaysISO(3),
    preferredTime: 'Morning (9–12)',
  },
  DETAILING: {
    detailingServices: 'Foam wash, Ceramic coating',
    carSize: 'SUV',
    serviceMode: 'ON_SITE',
    preferredDate: addDaysISO(1),
  },
};

const explicitLocation: Partial<Record<ServiceCategory, Partial<DraftContext>>> = {
  TOWING: { location: HOME, dropoff: KORAMANGALA },
  ROADSIDE: { location: HOME },
  INSPECTION: { location: HOME },
};

describe('service field configuration', () => {
  it('gives each service only its own fields', () => {
    expect(SERVICE_CONFIGS.REPAIR.fields.map((f) => f.key)).toEqual([
      'damageType',
      'affectedArea',
      'issue',
      'drivable',
      'serviceMode',
    ]);
    expect(SERVICE_CONFIGS.MAINTENANCE.fields.map((f) => f.key)).toEqual([
      'serviceType',
      'odometer',
      'serviceMode',
      'preferredDate',
      'notes',
    ]);
    expect(SERVICE_CONFIGS.SPARE_PART.fields.map((f) => f.key)).toEqual([
      'partName',
      'partNumber',
      'quantity',
      'condition',
      'fitment',
    ]);
    expect(SERVICE_CONFIGS.TOWING.fields.map((f) => f.key)).toEqual([
      'vehicleCondition',
      'towingType',
      'pickupTime',
      'vehicleWeight',
    ]);
    expect(SERVICE_CONFIGS.ROADSIDE.fields.map((f) => f.key)).toEqual([
      'assistanceType',
      'issue',
    ]);
    expect(SERVICE_CONFIGS.INSPECTION.fields.map((f) => f.key)).toEqual([
      'inspectionType',
      'serviceMode',
      'preferredDate',
      'preferredTime',
      'notes',
    ]);
  });

  it('only offers photos where the service needs them', () => {
    expect(SERVICE_CONFIGS.REPAIR.photos?.max).toBe(4);
    expect(SERVICE_CONFIGS.SPARE_PART.photos?.max).toBe(4);
    expect(SERVICE_CONFIGS.MAINTENANCE.photos).toBeUndefined();
    expect(SERVICE_CONFIGS.TOWING.photos).toBeUndefined();
    expect(SERVICE_CONFIGS.ROADSIDE.photos).toBeUndefined();
    expect(SERVICE_CONFIGS.INSPECTION.photos).toBeUndefined();
  });

  it('uses the right location modes', () => {
    expect(SERVICE_CONFIGS.REPAIR.locationMode).toBe('optional');
    expect(SERVICE_CONFIGS.MAINTENANCE.locationMode).toBe('optional');
    expect(SERVICE_CONFIGS.SPARE_PART.locationMode).toBe('spare');
    expect(SERVICE_CONFIGS.TOWING.locationMode).toBe('trip');
    expect(SERVICE_CONFIGS.ROADSIDE.requiresExplicitLocation).toBe(true);
    expect(SERVICE_CONFIGS.INSPECTION.requiresExplicitLocation).toBe(true);
  });
});

describe('validation', () => {
  it.each(Object.keys(SERVICE_CONFIGS) as ServiceCategory[])(
    'accepts a complete %s request',
    (category) => {
      const config = SERVICE_CONFIGS[category];
      const ctx = context(validValues[category], explicitLocation[category]);
      expect(validateDraft(config, ctx).errors).toEqual({});
    },
  );

  it('rejects missing service-specific fields', () => {
    const config = SERVICE_CONFIGS.REPAIR;
    const ctx = context({});
    const { errors } = validateDraft(config, ctx);
    expect(errors.damageType).toBeDefined();
    expect(errors.affectedArea).toBeDefined();
    expect(errors.issue).toBeDefined();
    expect(errors.drivable).toBeDefined();
  });

  it('keeps towing and roadside location confirmation mandatory', () => {
    const towing = validateDraft(
      SERVICE_CONFIGS.TOWING,
      context(validValues.TOWING, { savedLocation: HOME }),
    );
    expect(towing.errors.location).toBeDefined();

    const roadside = validateDraft(
      SERVICE_CONFIGS.ROADSIDE,
      context(validValues.ROADSIDE, { savedLocation: HOME }),
    );
    expect(roadside.errors.location).toBeDefined();
  });

  it('requires a distinct towing destination', () => {
    const same = validateDraft(
      SERVICE_CONFIGS.TOWING,
      context(validValues.TOWING, { location: HOME, dropoff: { ...HOME } }),
    );
    expect(same.errors.dropoff).toContain('same place');

    const missing = validateDraft(
      SERVICE_CONFIGS.TOWING,
      context(validValues.TOWING, { location: HOME }),
    );
    expect(missing.errors.dropoff).toBeDefined();
  });

  it('validates odometer and future appointment dates', () => {
    const ctx = context({
      ...validValues.MAINTENANCE,
      odometer: '-2',
      preferredDate: '2020-01-01',
    });
    const { errors } = validateDraft(SERVICE_CONFIGS.MAINTENANCE, ctx);
    expect(errors.odometer).toBeDefined();
    expect(errors.preferredDate).toBeDefined();
  });

  it('validates manual vehicle details when no saved vehicle is selected', () => {
    const ctx = context(validValues.REPAIR, {
      selectedVehicle: null,
      manualVehicle: { make: 'Maruti', model: '', year: '2021' },
    });
    const { errors } = validateDraft(SERVICE_CONFIGS.REPAIR, ctx);
    expect(errors.manualModel).toBeDefined();
    expect(errors.vehicle).toBeUndefined();
  });

  it('allows a complete manual vehicle', () => {
    const ctx = context(validValues.REPAIR, {
      selectedVehicle: null,
      manualVehicle: { make: 'Maruti', model: 'Swift', year: '2021' },
    });
    expect(validateDraft(SERVICE_CONFIGS.REPAIR, ctx).errors).toEqual({});
  });
});

describe('submission mapping', () => {
  it.each(Object.keys(SERVICE_CONFIGS) as ServiceCategory[])(
    'maps %s to the existing request contract',
    (category) => {
      const config = SERVICE_CONFIGS[category];
      const ctx = context(validValues[category], explicitLocation[category]);
      const payload = buildPayload(config, ctx, {
        photos: ['https://files.example/photo.jpg'],
      });

      expect(payload.category).toBe(category);
      expect(payload.title.length).toBeGreaterThan(2);
      expect(payload.title.length).toBeLessThanOrEqual(150);
      expect(payload.description.length).toBeGreaterThan(5);
      expect(payload.description.length).toBeLessThanOrEqual(2000);
      expect(payload.address).toBeTruthy();
      expect(payload.latitude).toEqual(expect.any(Number));
      expect(payload.longitude).toEqual(expect.any(Number));
      expect(payload.vehicleId).toBe('vehicle-1');
      expect(payload.damagePhotos).toEqual([
        'https://files.example/photo.jpg',
      ]);
    },
  );

  it('price guide: sends the job type the answers stand for, with no new question', () => {
    const maintenance = buildPayload(SERVICE_CONFIGS.MAINTENANCE, context(validValues.MAINTENANCE), { photos: [] });
    expect(maintenance.jobType).toBe('GENERAL_SERVICE'); // validValues: serviceType 'Full service'
    const towing = buildPayload(SERVICE_CONFIGS.TOWING, context(validValues.TOWING, explicitLocation.TOWING), { photos: [] });
    expect(towing.jobType).toBeUndefined();
  });

  it('price guide keys per service', () => {
    expect(priceKeysFor('MAINTENANCE', { serviceType: 'Oil & filter' })).toEqual({ jobType: 'OIL_CHANGE', carSize: null });
    expect(priceKeysFor('MAINTENANCE', { serviceType: 'Other' })).toEqual({ jobType: null, carSize: null });
    expect(priceKeysFor('INSPECTION', { inspectionType: 'Pre-purchase' }).jobType).toBe('PRE_PURCHASE_INSPECTION');
    // Detailing: one service is a job type; several are not one job. The size question is used.
    expect(priceKeysFor('DETAILING', { detailingServices: 'Ceramic coating', carSize: 'SUV' })).toEqual({ jobType: 'CERAMIC_COATING', carSize: 'SUV' });
    expect(priceKeysFor('DETAILING', { detailingServices: 'Foam wash, Ceramic coating', carSize: 'Sedan' })).toEqual({ jobType: null, carSize: 'SEDAN' });
    // Repair: a dent or scratch on one body panel, or a broken windscreen; anything else isn't a standard job.
    expect(priceKeysFor('REPAIR', { damageType: 'Dent', affectedArea: 'Door' }).jobType).toBe('BODY_PANEL_REPAIR');
    expect(priceKeysFor('REPAIR', { damageType: 'Crack', affectedArea: 'Windscreen' }).jobType).toBe('WINDSCREEN_REPLACEMENT');
    expect(priceKeysFor('REPAIR', { damageType: 'Broken part', affectedArea: 'Underside' }).jobType).toBeNull();
  });

  it('sends towing dropoff, equipment and garage fulfilment', () => {
    const ctx = context(validValues.TOWING, {
      location: HOME,
      dropoff: KORAMANGALA,
      urgency: 'EMERGENCY',
    });
    const payload = buildPayload(SERVICE_CONFIGS.TOWING, ctx, {
      photos: [],
    });
    expect(payload.fulfillmentType).toBe('TOW_TO_GARAGE');
    expect(payload.dropoffAddress).toBe(KORAMANGALA.address);
    expect(payload.dropoffLatitude).toBe(KORAMANGALA.latitude);
    expect(payload.dropoffLongitude).toBe(KORAMANGALA.longitude);
    expect(payload.towingVehicleType).toBe('FLATBED');
    expect(payload.urgency).toBe('EMERGENCY');
  });

  it('maps spare parts delivery vs pickup', () => {
    const delivery = buildPayload(
      SERVICE_CONFIGS.SPARE_PART,
      context(validValues.SPARE_PART, {
        location: KORAMANGALA,
        spareFulfillment: 'DELIVERY',
      }),
      { photos: [] },
    );
    expect(delivery.fulfillmentType).toBe('PARTS_SHIPPING');
    expect(delivery.address).toBe(KORAMANGALA.address);

    const pickup = buildPayload(
      SERVICE_CONFIGS.SPARE_PART,
      context(validValues.SPARE_PART, { spareFulfillment: 'PICKUP' }),
      { photos: [] },
    );
    expect(pickup.fulfillmentType).toBe('WORKSHOP_VISIT');
    expect(pickup.address).toBe(HOME.address);
  });

  it('maps supported roadside kinds and leaves other untyped', () => {
    const battery = buildPayload(
      SERVICE_CONFIGS.ROADSIDE,
      context(validValues.ROADSIDE, { location: HOME, urgency: 'URGENT' }),
      { photos: [] },
    );
    expect(battery.roadsideKind).toBe('BATTERY');
    expect(battery.fulfillmentType).toBe('ON_SITE');

    const other = buildPayload(
      SERVICE_CONFIGS.ROADSIDE,
      context(
        { assistanceType: 'Other', issue: 'Keys are locked inside the car.' },
        { location: HOME },
      ),
      { photos: [] },
    );
    expect(other.roadsideKind).toBeUndefined();
    expect(other.description).toContain('Other');
  });

  it('sends the selected repair, maintenance and inspection service mode', () => {
    const repair = buildPayload(
      SERVICE_CONFIGS.REPAIR,
      context({ ...validValues.REPAIR, serviceMode: 'ON_SITE' }),
      { photos: [] },
    );
    expect(repair.fulfillmentType).toBe('ON_SITE');

    const maintenance = buildPayload(
      SERVICE_CONFIGS.MAINTENANCE,
      context(validValues.MAINTENANCE),
      { photos: [] },
    );
    expect(maintenance.fulfillmentType).toBe('WORKSHOP_VISIT');

    const inspection = buildPayload(
      SERVICE_CONFIGS.INSPECTION,
      context(
        { ...validValues.INSPECTION, serviceMode: 'ON_SITE' },
        { location: HOME },
      ),
      { photos: [] },
    );
    expect(inspection.fulfillmentType).toBe('ON_SITE');
  });

  it('derives towing urgency from the pickup window and sends the weight', () => {
    const payload = buildPayload(
      SERVICE_CONFIGS.TOWING,
      context(validValues.TOWING, {
        location: HOME,
        dropoff: KORAMANGALA,
      }),
      { photos: [] },
    );
    expect(payload.urgency).toBe('EMERGENCY');
    expect(payload.vehicleWeightKg).toBe(2000);

    expect(
      resolveUrgency(SERVICE_CONFIGS.TOWING, { pickupTime: 'Within 1 hour' }, 'NORMAL'),
    ).toBe('URGENT');
    expect(
      resolveUrgency(SERVICE_CONFIGS.TOWING, { pickupTime: 'Tomorrow' }, 'EMERGENCY'),
    ).toBe('NORMAL');
  });

  it('falls back to manual vehicle fields when no saved vehicle is selected', () => {
    const payload = buildPayload(
      SERVICE_CONFIGS.REPAIR,
      context(validValues.REPAIR, {
        selectedVehicle: null,
        manualVehicle: { make: 'Maruti', model: 'Swift', year: '2021' },
      }),
      { photos: [] },
    );
    expect(payload.vehicleId).toBeUndefined();
    expect(payload.vehicleMake).toBe('Maruti');
    expect(payload.vehicleModel).toBe('Swift');
    expect(payload.vehicleYear).toBe(2021);
  });

  it('never sends untyped/extra fields beyond the contract', () => {
    const payload = buildPayload(
      SERVICE_CONFIGS.INSPECTION,
      context(validValues.INSPECTION, { location: HOME }),
      { photos: [] },
    );
    const allowed = new Set([
      'vehicleId',
      'vehicleMake',
      'vehicleModel',
      'vehicleYear',
      'category',
      'title',
      'description',
      'address',
      'latitude',
      'longitude',
      'urgency',
      'mediaUrls',
      'damagePhotos',
      'fulfillmentType',
      'dropoffAddress',
      'dropoffLatitude',
      'dropoffLongitude',
      'towingVehicleType',
      'roadsideKind',
      'vehicleWeightKg',
      'expiresInDays',
      // Price guide keys (packages/validation CreateServiceRequestSchema accepts them).
      'jobType',
      'carSize',
    ]);
    Object.keys(payload).forEach((key) => expect(allowed.has(key)).toBe(true));
  });
});

describe('composition and prefills', () => {
  it('builds useful titles and readable descriptions', () => {
    const ctx = context(validValues.REPAIR);
    expect(composeTitle(SERVICE_CONFIGS.REPAIR, ctx)).toBe(
      'Front bumper dent',
    );
    const description = composeDescription(SERVICE_CONFIGS.REPAIR, ctx);
    expect(description).toContain('Damage type: Dent');
    expect(description).toContain('Affected area: Front bumper');
    expect(description).toContain('Drivable: No');
  });

  it('formats dates, numbers and quantities for providers', () => {
    const maintenance = context({
      ...validValues.MAINTENANCE,
      odometer: '42500',
      preferredDate: '2026-12-01',
    });
    const description = composeDescription(
      SERVICE_CONFIGS.MAINTENANCE,
      maintenance,
    );
    expect(description).toContain('42,500 km');
    expect(description).toContain('1 Dec 2026');

    const spare = context({ ...validValues.SPARE_PART, quantity: '2' });
    expect(composeTitle(SERVICE_CONFIGS.SPARE_PART, spare)).toBe(
      'Front brake pads ×2',
    );
  });

  it('never puts the exact address in the description every business can read', () => {
    const tow = composeDescription(SERVICE_CONFIGS.TOWING, context(validValues.TOWING, { location: HOME, dropoff: KORAMANGALA }));
    const spare = composeDescription(
      SERVICE_CONFIGS.SPARE_PART,
      { ...context(validValues.SPARE_PART, { location: HOME }), spareFulfillment: 'DELIVERY' },
    );
    for (const text of [tow, spare]) {
      expect(text).not.toContain('12th Main Road');
      expect(text).not.toContain('Koramangala 5th Block');
    }
  });

  it('prefills SOS and package entry points', () => {
    expect(
      initialValues(SERVICE_CONFIGS.ROADSIDE, 'Battery jumpstart', 'EMERGENCY'),
    ).toMatchObject({ assistanceType: 'Battery' });
    expect(
      initialValues(SERVICE_CONFIGS.TOWING, 'Wheel-lift tow', 'EMERGENCY'),
    ).toMatchObject({ towingType: 'HOOK_AND_CHAIN', pickupTime: 'Now' });
    expect(
      initialValues(SERVICE_CONFIGS.MAINTENANCE, 'AC service'),
    ).toMatchObject({ serviceType: 'AC service' });
    expect(
      initialValues(SERVICE_CONFIGS.INSPECTION, 'Pre-purchase check'),
    ).toMatchObject({ inspectionType: 'Pre-purchase' });
    expect(
      initialValues(SERVICE_CONFIGS.SPARE_PART, 'Brake pads'),
    ).toMatchObject({ partName: 'Brake pads', quantity: '1' });
    expect(initialUrgency(SERVICE_CONFIGS.ROADSIDE)).toBe('URGENT');
  });
});

describe('Detail Studio (car detailing)', () => {
  const services = SERVICE_CONFIGS.DETAILING.fields.find((f) => f.key === 'detailingServices')!;

  it('lets the customer pick several services, kept in list order', () => {
    let value = toggleChip(services, '', 'Ceramic coating');
    value = toggleChip(services, value, 'Foam wash');
    expect(value).toBe('Foam wash, Ceramic coating');
    expect(toggleChip(services, value, 'Foam wash')).toBe('Ceramic coating');
    expect(toggleChip(services, 'Ceramic coating', 'Ceramic coating')).toBe('');
  });

  it('accepts only listed services and shows them readably', () => {
    expect(validateField(services, 'Foam wash, PPF')).toBeNull();
    expect(validateField(services, 'Foam wash, Free car')).toMatch(/Choose/);
    expect(validateField(services, '')).toBe('Answer this question.');
    expect(displayFieldValue(services, 'Foam wash, PPF')).toBe('Foam wash, PPF');
  });

  it('sends a doorstep or studio request with a short title', () => {
    const ctx = context(validValues.DETAILING);
    expect(validateDraft(SERVICE_CONFIGS.DETAILING, ctx).errors).toEqual({});
    const payload = buildPayload(SERVICE_CONFIGS.DETAILING, ctx, { photos: [] });
    expect(payload).toMatchObject({ category: 'DETAILING', fulfillmentType: 'ON_SITE' });
    expect(payload.title).toBe('Foam wash + 1 more');
    expect(payload.description).toContain('Foam wash, Ceramic coating');
    expect(payload.description).toContain('SUV');
    const atStudio = context({ ...validValues.DETAILING, serviceMode: 'WORKSHOP_VISIT' });
    expect(buildPayload(SERVICE_CONFIGS.DETAILING, atStudio, { photos: [] }).fulfillmentType).toBe(
      'WORKSHOP_VISIT',
    );
  });
});

describe('typed dates', () => {
  it('reads a date the Indian way and keeps it as YYYY-MM-DD', () => {
    expect(dateFromText('30/12/2026')).toBe('2026-12-30');
    expect(dateFromText(' 5-1-2027 ')).toBe('2027-01-05');
    expect(dateFromText('05.01.2027')).toBe('2027-01-05');
    expect(dateFromText('2026-12-30')).toBe('2026-12-30');
  });
  it('leaves half-typed and impossible dates as typed, so they are refused', () => {
    expect(dateFromText('30/12/20')).toBe('30/12/20');
    expect(dateFromText('31/02/2027')).toBe('31/02/2027');
    expect(dateFromText('12/30/2026')).toBe('12/30/2026');
  });
  it('shows a real date day first, anything else as typed', () => {
    expect(dateToText('2026-12-30')).toBe('30/12/2026');
    expect(dateToText('30/12/20')).toBe('30/12/20');
    expect(dateToText('')).toBe('');
  });
  it('shows a date to copy, and does not add "is required" to a question', () => {
    const date = { key: 'd', label: 'Preferred date', type: 'date', required: true } as const;
    expect(validateField(date, '30/12/20')).toBe('Enter a real date, like 30/12/2026.');
    expect(validateField(date, '45/13/2026')).toBe('Enter a real date, like 30/12/2026.');
    expect(validateField(date, '')).toBe('Preferred date is required.');
    expect(validateField({ ...date, label: 'Is the vehicle drivable?', type: 'chips' }, '')).toBe('Answer this question.');
  });
});
