# Price suggestions for customers: plan

Status: **built 2026-12-22** (steps 1-3; step 4 later). Planned 2026-12-21, owner: Revanth.
Read `docs/SYSTEM_MAP.md` first.

**The rule (owner, 2026-12-22): never show fake data.** Every number comes from a real garage — its
own price list, or its real quotes on Weyro — and always says where it comes from. With too little
data, nothing is shown.

## Goal

When a customer posts a request, show what garages usually charge for that job, for example
"Most garages quote ₹1,200 to ₹1,800 for front brake pads on a hatchback." It helps the customer
judge quotes and builds trust. It is a range from real quotes, not a fixed price and not AI.

## What we already have

- Every `Quotation` stores `partsCost`, `labourCost`, `shippingCost`, `totalCost`, `partCondition`
  and `status` (ACCEPTED, REJECTED and so on).
- Every `ServiceRequest` stores `category`, `vehicleMake`, `vehicleModel`, `vehicleYear`,
  `latitude`/`longitude`, plus free-text `title` and `description`.
- A nightly anonymised dataset export to S3 (SYSTEM_MAP §4.9).

## The gap

`category` is too broad: "REPAIR" can be a ₹500 job or a ₹50,000 job, so its prices can't be
averaged. We need a **specific job type** on each request so like is compared with like.

## Steps

### Step 1: job types — BUILT
As built: no new question for customers. The job type comes from answers the form already asks
(maintenance "Service type", inspection "Inspection type", exactly one detailing service, a dent or
scratch on one body panel, a broken windscreen) — `JOB_TYPES` in `packages/api-contracts/src/
price-guide.ts`, mapped in the app's `priceKeysFor`. Car size: the detailing form's own question,
else `carSizeFor(make, model)` from a list of common Indian models (unknown model → no size → no
estimate). Stored as `service_requests.jobType` / `carSize`.

Original plan:
- Add a list of common jobs in `packages/api-contracts` (start with 15 to 25), each tied to a
  category. Examples: oil change, general service, front brake pads, rear brake shoes, battery
  replacement, AC gas refill, AC service, clutch plate, wheel alignment + balancing, tyre change,
  dent + paint per panel, headlight replacement, wiper blades, car wash, interior detailing,
  ceramic coating. Keep "Other (describe it)" for everything else.
- Add an optional `jobType` column to `service_requests` (migration; see CLAUDE.md for how to
  generate migration SQL without `migrate dev`). Optional so old requests and "Other" still work.
- Add `jobType` to the create-request Zod schema in `packages/validation` (must be in the list).
- App: let the customer pick the job type on the request form (chips or a list), before the
  description. Keep the description field.
- Add a "car class" helper (hatchback, sedan, SUV, luxury) derived from make + model, or ask the
  customer once on their saved vehicle. Prices differ a lot by class.
- Update `SYSTEM_MAP.md` §4.1 and the data model section in the same commit.

### Step 2: estimate from real garages' price lists — BUILT (changed: real numbers only)
As built: the admin enters each partner garage's OWN usual price (low–high) per job and car size,
asked during onboarding (admin → Providers → a business → "Usual prices"; table `garage_prices`,
audit-logged). A customer sees "Estimate: ₹2,000 – ₹2,600 · From the price lists of 3 Hyderabad
garages. Garages set their own prices." only when **at least 3 verified, non-demo garages** have a
price for that job + size. Range = median of their lows to median of their highs.

Original idea (survey seed table):
- While onboarding the first garages, ask each for their usual price for the top 10 to 15 job
  types per car class. Store as a seed table (`price_benchmarks`: jobType, carClass, area,
  low, high, source = 'GARAGE_SURVEY').
- Show these only until enough real quotes exist (step 3), labelled "Typical prices in your area".

### Step 3: suggestions from real quotes — BUILT
As built: once a job type + car size has 20 quotes from 5 garages in the last 180 days (withdrawn
quotes and demo accounts excluded), "Usually ₹X – ₹Y · What garages quoted on Weyro (N quotes)"
replaces the estimate. Computed per request view (two indexed reads, `price-guide.ts` in the API);
move to a nightly table if request pages get slow. Shown on the customer's request screen only.

Original plan:
- Rule: only show a range when a job type + car class (+ area, if enough) has **at least 20
  quotes from at least 5 different garages** in the last 6 months. Otherwise show nothing.
- Range = 25th to 75th percentile of `totalCost` (Postgres `percentile_cont`). Drop obvious
  outliers (for example above 5x the median). Prefer ACCEPTED quotes when there are enough.
- Compute it in a scheduled job (nightly, like the dataset export) into a small table, not on
  every request, so the request page stays fast.
- API: return the range with the request details, for example
  `priceGuide: { low, high, basedOn: 42 }`, or `null`.
- App: show it on the customer's request screen and next to the quotes ("This quote is within the
  usual range").

### Step 4: later (thousands of quotes)
- A prediction model that adjusts for car model, area, parts condition (OEM or aftermarket) and
  urgency. Only worth it with a lot of data.

## Rules to keep

- **Show the range to customers only**, not to garages, at least at first. If garages see the
  "typical price" they quote to it instead of competing.
- Never show a range built from too few quotes (one garage's price would be shown as "the market").
- Demo accounts (`User.isDemo`) and cancelled or withdrawn quotes must not count.
- Wording: always "usually" or "typical", never "the right price". Garages set their own prices.

## Done when

- Customers pick a job type on new requests (step 1), and
- the request screen shows a range for job types with enough data and nothing otherwise (step 3),
  with tests for the threshold, the percentile maths and the demo/withdrawn exclusions.
