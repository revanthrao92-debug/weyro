-- Security audit #38 (2026-12-13): the permanent event history copied two free-text fields that
-- people fill with phone numbers or addresses: `carrierName` (bookings, parts orders) and
-- `shippingCity` (parts orders). New events no longer record them, and the copies already
-- recorded are removed. The rest of weyro_event_data is unchanged from 20261128000000.

CREATE OR REPLACE FUNCTION weyro_event_data(tbl TEXT, r JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $$
DECLARE
  d JSONB := '{}';
BEGIN
  IF tbl = 'service_requests' THEN
    d := jsonb_build_object(
      'category', r->>'category', 'urgency', r->>'urgency', 'isBroadcast', (r->>'isBroadcast')::boolean,
      'fulfillmentType', r->>'fulfillmentType', 'roadsideKind', r->>'roadsideKind',
      'estimatedFare', (r->>'estimatedFare')::numeric,
      'towingVehicleType', r->>'towingVehicleType', 'vehicleWeightKg', (r->>'vehicleWeightKg')::int,
      'towingDistanceKm', (r->>'towingDistanceKm')::numeric, 'towingEstimatedFare', (r->>'towingEstimatedFare')::numeric,
      'vehicleMake', r->>'vehicleMake', 'vehicleModel', r->>'vehicleModel', 'vehicleYear', (r->>'vehicleYear')::int,
      'areaLat', weyro_area((r->>'latitude')::float8), 'areaLng', weyro_area((r->>'longitude')::float8),
      'dropoffAreaLat', weyro_area((r->>'dropoffLatitude')::float8), 'dropoffAreaLng', weyro_area((r->>'dropoffLongitude')::float8));
    d := d || COALESCE((SELECT jsonb_build_object('fuelType', v."fuelType", 'transmission', v."transmission")
      FROM vehicles v WHERE v.id = r->>'vehicleId'), '{}');
  ELSIF tbl = 'quotations' THEN
    d := jsonb_build_object(
      'partsCost', (r->>'partsCost')::numeric, 'labourCost', (r->>'labourCost')::numeric,
      'shippingCost', (r->>'shippingCost')::numeric, 'totalCost', (r->>'totalCost')::numeric,
      'partCondition', r->>'partCondition', 'warrantyDays', (r->>'warrantyDays')::int,
      'deliveryMethod', r->>'deliveryMethod', 'startsAt', r->>'startsAt', 'durationHours', (r->>'durationHours')::int);
    d := d || COALESCE((SELECT jsonb_build_object('requestRef', sr.ref, 'category', sr.category)
      FROM service_requests sr WHERE sr.id = r->>'requestId'), '{}');
    d := d || COALESCE((SELECT jsonb_build_object('providerType', p."providerType")
      FROM provider_profiles p WHERE p.id = r->>'providerId'), '{}');
  ELSIF tbl = 'bookings' THEN
    d := jsonb_build_object('scheduledAt', r->>'scheduledAt', 'etaMinutes', (r->>'etaMinutes')::int);
    d := d || COALESCE((SELECT jsonb_build_object('quoteRef', q.ref, 'totalCost', q."totalCost", 'requestRef', sr.ref, 'category', sr.category)
      FROM quotations q JOIN service_requests sr ON sr.id = q."requestId" WHERE q.id = r->>'quotationId'), '{}');
    d := d || COALESCE((SELECT jsonb_build_object('providerType', p."providerType")
      FROM provider_profiles p WHERE p.id = r->>'providerId'), '{}');
  ELSIF tbl = 'spare_part_orders' THEN
    d := jsonb_build_object(
      'quantity', (r->>'quantity')::int, 'unitPrice', (r->>'unitPrice')::numeric, 'totalAmount', (r->>'totalAmount')::numeric,
      'currency', r->>'currency', 'fulfillmentStatus', r->>'fulfillmentStatus');
    d := d || COALESCE((SELECT jsonb_build_object('partName', s.name, 'partKind', s.kind, 'partCondition', s.condition,
        'compatibleMakes', to_jsonb(s."compatibleMakes"), 'compatibleModels', to_jsonb(s."compatibleModels"))
      FROM spare_parts s WHERE s.id = r->>'sparePartId'), '{}');
  ELSIF tbl = 'driver_bookings' THEN
    d := jsonb_build_object(
      'engagement', r->>'engagement', 'scheduleMode', r->>'scheduleMode', 'startAt', r->>'startAt', 'endAt', r->>'endAt',
      'durationHours', (r->>'durationHours')::int, 'durationDays', (r->>'durationDays')::int, 'transmission', r->>'transmission',
      'baseAmount', (r->>'baseAmount')::numeric, 'platformFee', (r->>'platformFee')::numeric,
      'totalAmount', (r->>'totalAmount')::numeric, 'driverEarning', (r->>'driverEarning')::numeric,
      'pickupAreaLat', weyro_area((r->>'pickupLatitude')::float8), 'pickupAreaLng', weyro_area((r->>'pickupLongitude')::float8),
      'destinationAreaLat', weyro_area((r->>'destinationLatitude')::float8),
      'destinationAreaLng', weyro_area((r->>'destinationLongitude')::float8));
    d := d || COALESCE((SELECT jsonb_build_object('vehicleMake', v.make, 'vehicleModel', v.model, 'vehicleYear', v.year, 'fuelType', v."fuelType")
      FROM vehicles v WHERE v.id = r->>'vehicleId'), '{}');
  ELSIF tbl = 'payments' THEN
    d := jsonb_build_object('amount', (r->>'amount')::numeric, 'currency', r->>'currency', 'method', r->>'method');
    d := d || COALESCE((SELECT jsonb_build_object('jobRef', b.ref)
      FROM bookings b WHERE b.id = r->>'bookingId'), '{}');
  ELSIF tbl = 'refunds' THEN
    d := jsonb_build_object('amount', (r->>'amount')::numeric, 'currency', r->>'currency');
    d := d || COALESCE((SELECT jsonb_build_object('paymentRef', p.ref)
      FROM payments p WHERE p.id = r->>'paymentId'), '{}');
  END IF;
  RETURN jsonb_strip_nulls(COALESCE(d, '{}'));
END $$;

-- One-time clean-up of existing rows. The history is append-only (events_append_only), so the guard
-- is switched off around this one statement and switched back on right after (checked: an UPDATE
-- on events is refused again once this migration has run).
ALTER TABLE "events" DISABLE TRIGGER "events_append_only";
UPDATE "events" SET "data" = "data" - 'carrierName' - 'shippingCity'
  WHERE "data" ? 'carrierName' OR "data" ? 'shippingCity';
ALTER TABLE "events" ENABLE TRIGGER "events_append_only";
