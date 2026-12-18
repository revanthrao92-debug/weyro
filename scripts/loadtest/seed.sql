-- Load-test data for the LOCAL weyro_perf database only.
\set ON_ERROR_STOP on
SELECT current_database() = 'weyro_perf' AS ok \gset
\if :ok
\else
  \echo 'refusing: not weyro_perf'
  \quit
\endif
BEGIN;
SELECT id AS cust, (SELECT id FROM vehicles WHERE "customerId" = c.id LIMIT 1) AS veh
  FROM customer_profiles c ORDER BY "createdAt" LIMIT 1 \gset
SELECT id AS garage FROM provider_profiles WHERE "providerType" = 'GARAGE' LIMIT 1 \gset

-- 10 000 requests around Hyderabad, spread over 30 days; ~40% still taking quotes.
INSERT INTO service_requests (id, "customerId", "vehicleId", category, title, description, address,
  latitude, longitude, urgency, status, "isBroadcast", "fulfillmentType", "expiresAt", "quotesUntil",
  "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, :'cust', :'veh',
  (ARRAY['REPAIR','REPAIR','MAINTENANCE','MAINTENANCE','INSPECTION','DETAILING','TOWING','ROADSIDE','SPARE_PART'])[1 + (g % 9)]::"ServiceCategory",
  'Load test request ' || g, 'Seeded for the feed benchmark, request number ' || g, 'Hyderabad',
  17.44 + (random() - 0.5) * 0.4, 78.40 + (random() - 0.5) * 0.4,
  (ARRAY['NORMAL','NORMAL','NORMAL','NORMAL','URGENT','URGENT','EMERGENCY'])[1 + (g % 7)]::"Urgency",
  CASE WHEN g % 10 < 3 THEN 'OPEN' WHEN g % 10 = 3 THEN 'QUOTES_RECEIVED'
       ELSE (ARRAY['COMPLETED','EXPIRED','CANCELLED','EXPIRED','COMPLETED','EXPIRED'])[1 + (g % 6)] END::"ServiceRequestStatus",
  true, 'WORKSHOP_VISIT',
  CASE WHEN g % 10 < 4 THEN now() + interval '7 days' ELSE now() - interval '1 day' END,
  CASE WHEN g % 10 < 4 THEN now() + interval '1 day' ELSE now() - interval '2 days' END,
  CASE WHEN g % 10 < 4 THEN now() - (random() * interval '20 hours') ELSE now() - (random() * interval '30 days') END,
  now()
FROM generate_series(1, 10000) g;

-- 25 finished or running jobs for the customer with the garage (request -> accepted quote -> booking).
WITH r AS (
  INSERT INTO service_requests (id, "customerId", "vehicleId", category, title, description, address,
    latitude, longitude, status, "isBroadcast", "fulfillmentType", "expiresAt", "createdAt", "updatedAt")
  SELECT gen_random_uuid()::text, :'cust', :'veh', 'REPAIR', 'Booked job ' || g, 'Seeded booking ' || g,
    'Hyderabad', 17.44, 78.40, 'ACCEPTED', true, 'WORKSHOP_VISIT', now() + interval '7 days',
    now() - g * interval '1 day', now()
  FROM generate_series(1, 25) g
  RETURNING id, "createdAt"
), q AS (
  INSERT INTO quotations (id, "requestId", "providerId", "partsCost", "labourCost", "totalCost",
    "etaDescription", status, "createdAt", "updatedAt")
  SELECT gen_random_uuid()::text, r.id, :'garage', 1200, 800, 2000, '1 day', 'ACCEPTED', r."createdAt", now()
  FROM r
  RETURNING id, "requestId", "createdAt"
)
INSERT INTO bookings (id, "quotationId", "requestId", "customerId", "providerId", status, "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, q.id, q."requestId", :'cust', :'garage',
  (ARRAY['COMPLETED','COMPLETED','CONFIRMED','IN_PROGRESS'])[1 + (row_number() OVER () % 4)::int]::"BookingStatus",
  q."createdAt", now()
FROM q;
COMMIT;
ANALYZE service_requests; ANALYZE quotations; ANALYZE bookings;
SELECT count(*) AS requests, count(*) FILTER (WHERE status IN ('OPEN','QUOTES_RECEIVED')) AS open FROM service_requests;
SELECT count(*) AS bookings FROM bookings;
