# Weyro system map

**Read this first, every session (Claude and OpenCode).** It is the one place that says what the
system does, which rules it enforces and why, and what is still broken. Code structure lookups go to
the graph (`graphify query "..."`, `graphify-out/GRAPH_REPORT.md`). When you change behaviour, update
the matching section here in the same commit. Last checked against the code: 2026-11-29 (branch
`cleanup-dead-code`, PR #9).

## 1. What Weyro is

A car-services marketplace for **Hyderabad** (launch city; Warangal later). Customers post a request
(repair, maintenance, inspection, spare part, towing, roadside). Nearby verified businesses send
quotes, the customer accepts one, pays, and the work is tracked to completion. There is also a
spare-parts shop (dealers list parts and packages, customers buy them) and **Driver Go** (book a
personal driver for your own car, by the hour or day).

## 2. Repository

| Path | What |
|---|---|
| `apps/api` | NestJS 11 API (modular monolith). Prisma 6, Postgres 16 + PostGIS 3.4 |
| `apps/mobile` | Expo SDK 58 app (Expo Router, React Query, Reanimated). Same code runs on phone and web |
| `packages/database` | `prisma/schema.prisma`, migrations, seeds, `src/geo.ts` (all PostGIS SQL) |
| `packages/api-contracts` | Shared types and rules (e.g. `PROVIDER_TYPE_CATEGORIES`, provider badge, reference numbers) |
| `packages/validation` | Shared Zod schemas |
| `infra/` | AWS CDK (Mumbai): ECS Fargate, RDS, S3, CloudFront. Not deployed yet |
| `docs/` | This map, `DEPLOY_AWS.md`, `OWNER_CHECKLIST.md` (steps only the owner can do: Razorpay, MSG91/DLT), `REQUEST_FLOWS.md`, `ROADMAP.md`, `SECURITY.md`, `LOAD_TEST.md` (load-test method + numbers; scripts in `scripts/loadtest/`) |

The API reads `packages/*` from their built `dist/`: run `npm run build:packages` after editing them.

## 3. Roles and what each one sees

`User.role` is CUSTOMER, PROVIDER, BOTH or ADMIN. A provider's kind comes from
`ProviderProfile.providerType`. A **BOTH** account has a customer profile and a provider profile; on
any record, which side it acts as comes from **ownership, not role** (bookings, orders, chat).

| Who | Tabs (`apps/mobile/src/app/(app)/_layout.tsx`) |
|---|---|
| Customer | Home, Bookings, Messages, Shop, Profile |
| Garage / mechanic / authorised centre, detailing studio, tow, roadside | Dashboard, Requests, Jobs, Quotes, Profile |
| Parts dealer | Dashboard, Requests, Orders, Listings, Profile |
| Driver | Dashboard, Trips, Earnings, Messages, Profile |
| Admin | Overview, Providers, Operations, Payments, Activity, Profile |

**API access:** every route needs a login unless marked `@Public()` (global `JwtAuthGuard`).
`@Roles(...)` limits roles; ADMIN passes every role check, BOTH passes CUSTOMER and PROVIDER.
`VerifiedProviderGuard` (DB read) gates new work: request feed, sending quotes, creating/editing
listings. Admin routes sit behind `AdminAuthGuard` and/or `@Roles('ADMIN')`. A token that says ADMIN is
confirmed against the database (role, isActive, deletedAt) in `JwtAuthGuard` on every request, so a
demoted admin loses every admin path at once (401), not when the 15-min token expires (audit #7,
review fix 2026-12-14: the check covers @Roles routes such as payout release too; since 2026-12-19
it also needs a completed authenticator setup, `totpEnabledAt`). Approving a business needs the
`documentsVersion` fingerprint the admin was shown (GET /admin/providers/:id), and only lands if the
documents and the status are unchanged (lifecycle #4, Stripe-style "approve what you reviewed"), so an old
screen can't approve a business another admin just suspended (409, open it again). A verification
decision and a document submission commit together with their audit rows (23 Dec), so neither can
happen without an entry in the activity log.

**Which business sees which request** (`PROVIDER_TYPE_CATEGORIES`, api-contracts):
mechanic/garage/authorised centre → REPAIR, MAINTENANCE, INSPECTION; garage also → DETAILING;
detailing studio → DETAILING only; parts dealer → SPARE_PART; towing → TOWING; roadside → ROADSIDE;
driver → none.

**Detail Studio** (car detailing, user's name for it, Dec 2026): category `DETAILING`, business type
`DETAILING_STUDIO` (signs up like a garage, gets the garage tabs). Part 1 (built): the customer asks
for quotes through the normal request flow — one or more services (multi-pick chips stored as
"A, B"), car size, at the studio (`WORKSHOP_VISIT`) or at home (`ON_SITE`), date, up to 4 photos.
Entry: the "Detail Studio" band under the Home tiles. Part 2 (not built): fixed-price packages a
studio lists (price per car size) and books instantly.

## 4. Flows

### 4.1 Service request → quotes → booking
1. **Create** (`damage-requests.service create`): photos must be finalised uploads owned by the
   customer; a `vehicleId` must be the customer's own. `expiresAt` = now + 7 days (default),
   `quotesUntil` = now + 24 h. In the same transaction, an outbox ping goes to up to 50 matching
   businesses: VERIFIED, `isAvailable`, not deleted, right type, and the request inside **the
   business's own `serviceRadiusKm`** (`getBroadcastRecipientsQuery`, geo.ts). The request stores
   `jobType` (from the form's existing answers, validated against the category) and `carSize`
   (detailing form, else from the car model) for the price guide.
   **Price guide (2026-12-22, owner rule: never fake data):** the customer's request page (and only
   the customer's/admin's; businesses would quote to it) carries `priceGuide`: real quotes on Weyro
   for that job + size (20 quotes from 5 garages, last 180 days, withdrawn/demo excluded, 25th–75th
   percentile) first; else an estimate from at least 3 verified, non-demo garages' own price lists
   (`garage_prices`, admin-entered, audit-logged, median low–median high); else null. Always worded
   with its source and "Garages set their own prices". Plan and rules: docs/PRICE_SUGGESTIONS_PLAN.md;
   onboarding sheet: docs/GARAGE_PRICE_SHEET.md.
2. **Feed** (garage "Requests"): the business's registered location (never caller-supplied), radius
   25 km by default, its categories only, towing capacity respected. The customer's exact address and
   drop-off are masked until the business wins the job; the app never copies them into the description
   (which every business sees). The customer shows as first name + last initial, no photo, in the feed
   and on the request page until then (audit #29). Chat is different on purpose: only the customer can
   start one, so the business they chose to message sees their name.
3. **Quote** (`quotations.service create`): VERIFIED only, request still OPEN/QUOTES_RECEIVED and
   before `quotesUntil`. Timing = "can start" (not before yesterday, max 30 days ahead) + duration.
   One quote per business per request; a WITHDRAWN quote is reopened when the business quotes again.
   Editing is compare-and-set on PENDING. **Nothing is filled in for the business** (24 Dec): warranty 0
   or left out is 0, and a part type or service mode it didn't give is null, never "OEM" or "30 days".
   The app picks the quote form by the request's category (`quoteModeFor`), and the customer's quote
   card says who travels (`quotePlace`), with a warning when they asked for a visit or delivery and
   the quote makes them go.
4. **Accept** (customer): one transaction. Claims the request (OPEN/QUOTES_RECEIVED → ACCEPTED: the
   single point that stops two accepts), quote PENDING → ACCEPTED, all other pending quotes →
   REJECTED, and a Booking is created (CONFIRMED, scheduled at the quote's start). A business
   suspended after quoting can't be accepted. If the quote was a drop-off (or collect-the-part,
   `deliveryMethod` PICKUP), `GET /bookings/:id` then gives **that customer only** the business's address
   text as `dropOffAddress`, until the booking is cancelled (not while the business is
   suspended before starting, nor after it deleted its account). It is the only place a customer sees it.
5. **Expiry job** (`expiry-cron`, every minute): OPEN/QUOTES_RECEIVED requests past `expiresAt` →
   EXPIRED; pending quotes on expired or cancelled requests → EXPIRED.

### 4.2 Booking (the job)
Status rules (`common/state-machines/state-machines.ts`, BOOKING_TRANSITIONS):
CONFIRMED → PROVIDER_EN_ROUTE / IN_PROGRESS / CANCELLED; EN_ROUTE → IN_PROGRESS / CANCELLED (customer
or admin); IN_PROGRESS → COMPLETED (business) or DISPUTED (customer); DISPUTED is settled only by
admin. **Payment gate: `PAYMENT_REQUIRED_BEFORE = 'IN_PROGRESS'`**: work can't start until the
payment is CAPTURED (admin may override with an audited reason). Every admin status change is
audit-logged too (`booking.admin_status`, old/new status; lifecycle #29). Cancelling a paid booking puts a
refund on the admin's list (4.3). **Cancelling a booking also cancels its request** (otherwise it stays "Accepted" forever); a
request with a booking can't be cancelled directly (409 "Cancel the booking instead"). Every write is
compare-and-set on the status it read. Completing increments the business's
`completedJobs`. The customer can review a completed booking once (`Review.bookingId` is unique).
**Live location** (2026-12-28): the business (garage, mechanic or tow truck) can share its position only
while it matters: `PROVIDER_EN_ROUTE`, or `IN_PROGRESS` for a tow. The rule is `isLocationLive`, in
`booking-serializer.ts` and in the app's `utils/jobSteps.ts` (change both). Outside it the server refuses a
position (400, which also stops the phone) and shows the last one to nobody but an admin
(jobs listed under a request or quote never carry it: `WITHOUT_POSITION`). The business turns
sharing on itself on the job page; its phone sends a position after every 100 m, on Android at most every 45 s (nothing while
parked), until it starts the work (a tow: delivers). The pin is the phone that tapped "Share", so the app first asks
if this phone is making the trip (no worker logins yet). It uses GPS (`Accuracy.High`), and the job page only says the
customer can see them once the server has a position. Starting the job clears the old time estimate. The customer's booking page
(`maps/LiveMap.tsx`, checked every 15 s) shows two pins and a straight-line time estimate (30 km/h, no road
route), and "Last seen … ago" after 5 minutes without a new position. No position shared: one line of text.

### 4.3 Payments (Razorpay)
- **Hosted checkout** (`modules/checkout`): the app opens a signed link (HMAC, purpose
  `weyro-checkout-v1`, return URL on an allowlist) to a small page that runs Razorpay. Razorpay posts
  back to `/payments/checkout-callback` (the only CORS-exempt route), which runs the normal checks.
  A booking or parts order cancelled, sold out or refunded while the payment was finishing comes back as
  "failed", never "paid"; the app then says any money taken will show there or be refunded.
- **Paid means CAPTURED.** `authorized` is only a hold: `ensureCaptured()` captures it (amount and
  currency checked) before anything counts as paid. Used by verify and the reconcile job; the webhook
  acts only on `payment.captured`, with the same amount check.
- Payment statuses: PENDING → AUTHORIZED/CAPTURED/FAILED; FAILED → CAPTURED (a later attempt); CAPTURED → REFUND_PENDING → REFUNDED (or
  back to CAPTURED if the refund fails); CAPTURED → RELEASED (admin payout).
- **One refund path:** `payments.refundCapturedBookingPayment` (cancellation and admin refund both).
  It records a Refund row, sets REFUND_PENDING, and is confirmed by the webhook. One not confirmed after
  15 minutes is checked with Razorpay by the every-minute job (`checkUnconfirmedRefunds`): done, still on its
  way, or no such refund (back to CAPTURED). `findRefund` never returns a failed refund.
  A **partial** refund made in the Razorpay dashboard is recorded as a PROCESSED Refund row (upsert on
  the gateway refund id; payment stays CAPTURED), so release refuses to pay the full amount. A later
  refund (cancel, admin, paid-after-cancel) returns only what is left, and its webhook confirms the
  payment REFUNDED.
- **One payment row per booking:** created on accept; `createOrder` only creates one for older
  bookings, under a row lock on the booking. Verify uses the row that owns the gateway order.
- **Who sends refunds (owner, 26 Dec 2026): every refund waits for an admin**, for now. Env
  `REFUNDS_AUTOMATIC` (default off; `true` brings back the automatic refunds described here, and also sends
  the ones waiting (parts orders under 7 days old); on AWS add it to `environment` in `infra/lib/env-stack.ts`). Off means: a cancelled paid
  job stays CAPTURED, and a parts order cancelled or sold out while paying stays CANCELLED with its
  `gatewayPaymentId` kept: those two states *are* the waiting list (`payments/refund-mode.ts`). The
  every-minute job writes one `payment.refund_waiting` audit row per refund and alerts every admin once, and
  once more if a try to send it fails. A failed refund is listed even when the job wasn't cancelled.
  Admin → "Refunds to approve" (`GET /admin/refunds-waiting`) lists them oldest first and marks those over
  24 h; Refund uses the normal refund calls, restocks nothing for a cancelled order, and tells the customer.
  Customers read "Weyro will refund you within 24 hours", never "paid". An account owed a refund can't be
  deleted. weyro.in/refunds still says some refunds are automatic: change it before real payments.
- **Parts refunds** keep no Refund row. The order is REFUNDED from the press; `payment.refund_confirmed` in the
  audit log means Razorpay said it is done (webhook, or the every-minute job after 15 minutes). If it failed or
  never existed, the order goes back to CANCELLED (`reopenPartsRefund`) and to the list. A full refund made in
  Razorpay's dashboard closes the order and frees an unshipped part (`partsRefundDone`).
- **Razorpay events** are told apart by the `x-razorpay-event-id` header; the message body has no id.
- **Paid after cancel:** a payment captured after its booking was cancelled (checkout page left open)
  is refunded once (`refundIfBookingCancelled`): after verify, after the webhook, and every minute by
  the reconcile job. Payments with a failed refund attempt are left for an admin (never retried by itself).
- **Reconcile job** (`payment-reconcile`, every minute, advisory lock) fixes payments whose webhook
  never arrived, including parts orders. FAILED booking payments are checked too (a second try on the
  same Razorpay order can succeed) while the booking can still be paid or changed in the last week.
  Every examined row moves to the back of the queue (parts orders in PENDING, FAILED or CANCELLED
  alike), so terminal rows can't starve the batch (audit #10).
- Locally `PAYMENT_GATEWAY=mock` (start.sh): the page shows "Simulate successful payment". The
  `.env` Razorpay test keys are rejected by Razorpay; real test keys are still to come.
- Not built: automatic payouts to businesses (Razorpay Route), Driver Go payments, live keys.

### 4.4 Spare parts shop
- Public list/detail show only active, non-deleted listings of VERIFIED, non-deleted dealers.
  PACKAGE listings are booked once (no stock); PART listings have stock.
- **Order:** PENDING with a Razorpay order. Buying the same part again goes on with the unpaid order,
  PENDING or FAILED, if quantity, address and price are the same and it is under a day old; every other
  unpaid one is cancelled (and, if it still gets paid, owed a refund: 4.3). Done under a row lock on the customer, so
  two phones buying at once share one order; if an old order is paid at that very moment, nothing is sold (409).
  Whoever settles the payment first (app, webhook or reconcile job), `settleSparePartOrderPayment`
  saves one "paid" alert each for the customer and the dealer in the same transaction. **Stock is taken only when the payment settles** (conditional decrement, no
  oversell) and returned on refund. Customer can cancel only while unpaid, PENDING or FAILED ("Cancel order" on the
  order page, 23 Dec; FAILED since 24 Dec). FAILED orders stay payable, with a Pay button.
- **Fulfilment** (dealer, `fulfillment-state.ts`): PENDING → PROCESSING → (READY →) SHIPPED → DELIVERED;
  only on PAID orders, compare-and-set on the state checked (409 "This order just changed", audit #16).
  Refund is admin only: its claim also pins the fulfilment state (restock only if the part is still at
  the shop), and it writes an AuditLog `payment.spare_order_refund` (admin, refund id, amount; #26).
- Order detail returns `viewer: 'seller' | 'buyer'` and the app picks the screen from that.
- Order lists page (newest first, `{ items, nextCursor }`): the dealer's, and the customer's
  `GET /spare-parts/orders/my` (50 a page in the app, "Show older orders"; it used to stop at 50).
  App builds from before 23 Dec send no paging params and still get the plain array (newest 50).

### 4.5 Driver Go
**Hidden at launch (feature flag, Dec 2026).** API `FEATURE_DRIVER_GO` and app
`EXPO_PUBLIC_FEATURE_DRIVER_GO` are off unless set to `true`. While off: every `/driver-go` endpoint
answers 404 (a middleware in `DriverGoModule`, before login), the expiry job skips driver trips, and
the app has no Driver Go tile, profile row, driver sign-up, driver tabs or notification links; any
driver route opened by link redirects Home (`withDriverGo`). Code, tables and data are kept; turning
both flags on restores the behaviour below. It may return as "pickup & drop for service".
- Fare (`driver-pricing.ts`): hourly or daily (8 h) rate, +15% night surcharge (22:00–06:00 IST),
  platform commission 18%. The booking must fit the driver's weekly availability and not clash.
- Trip: REQUESTED → CONFIRMED (driver accepts, VERIFIED only) → DRIVER_EN_ROUTE → ARRIVED →
  IN_PROGRESS (only with the customer's 6-digit start code, max 5 tries, counted atomically) →
  COMPLETED. The driver can decline a request or cancel an accepted trip until it starts. The customer
  can cancel while REQUESTED or CONFIRMED. Offline drivers aren't listed or bookable; a request nobody
  accepts by its start time expires. No payment flow yet.

### 4.6 Chat, notifications, uploads, login
- **Chat:** a customer opens a thread with a business (optionally tied to a request). One thread
  per customer + business + request, even for quick double taps (per-pair advisory lock; the unique
  index alone lets NULL requestIds repeat). REST plus the
  `/chat` socket; rooms `thread_<id>`; participants only. Unread chats show as a dot on the Messages tab
  and as "2 unread" on the garage and dealer dashboards (`GET /chat/unread-count`, polled every 60 s;
  the count and the list share `visibleThreads`, so blocked people's messages aren't counted). Contact details are never shown in chat.
  The app decides whose message is whose, and the chat's name, by user and customer id (`chatName`), never
  by role: a "Both" account is the customer in some chats and the business in others. A new-message alert
  opens that chat, and the customer's booking page has a Message button (the job's own chat).
- **Notifications:** business code writes outbox rows in the same transaction as the change; the
  outbox job (every 10 s, `FOR UPDATE SKIP LOCKED`, attempt counted at claim, max 5) delivers each
  claimed batch of 100 at once (`deliverOutboxBatch`): one query each for active recipients, in-app rows
  (id = outbox id, `skipDuplicates`, so retries don't duplicate) and push tokens, then one Expo request
  per 100 pushes. Odd payload fields fall back to safe values, so one bad event can't fail a batch. All
  writes come before any push; a failed batch is retried whole, each event with its own backoff
  (at-least-once: if marking a batch sent fails after its pushes, they go again). Deleted/inactive users are skipped. A push token belongs to one user (the unique index decides races), max 5 per user.
  Android pushes go Expo → Firebase (project `weyro-50195`) → phone. The app carries
  `apps/mobile/google-services.json` (public identifiers, committed); the private service-account key
  is uploaded to expo.dev and must never be committed (`.gitignore` blocks its usual names). The app
  creates the channel `default` before asking for permission, and the server names it on every push
  (`dispatch`): without it, Android files pushes under "Miscellaneous" while the app is open. Changing the
  Firebase file, the icon or `defaultChannel` needs a new native build, not an OTA. Phones are asked only
  on the notification settings page. iPhone pushes wait for the Apple account.
- **Uploads:** presigned PUT (5 min) → `POST /uploads/finalize` checks the bytes are a real image,
  strips EXIF/GPS, stores the clean copy at `<key>_clean.<ext>` and deletes the raw upload. Every
  presigned key is recorded in `pending_uploads`; the cleanup (every 10 min, 500 at a time) deletes the raw object a day
  later (abandoned uploads, or a raw file re-sent with a still-valid link). The
  database stores **keys, never URLs**; responses carry short-lived signed URLs (`MediaUrlService`).
  Only finalised keys owned by the caller can be attached (`assertOwnedMediaKeys`).
  Finalize shrinks images to at most 2048 px (JPEG decodes already shrunk), refuses > 50 Mpx, and
  decodes at most 2 images at a time per API task (H7, 2026-12-10). Upload links: 20/min and 120/hour
  per user (M15), and none once the account stores 500 finalized files (`MAX_FILES_PER_ACCOUNT`, 403,
  checked at presign and again at finalize, audit #37).
- **Rate limiting:** counters in Redis (shared by all tasks), failing fast; if Redis errors the
  counters fall back to the task's memory instead of failing the request (H3,
  `FailOpenThrottlerStorage`). Before authentication, `IpFloodGuard` allows 3,000 requests a minute per
  IP whatever the outcome, so bad-token floods are counted too (H4); the per-user 100/min runs last.
  The provider earnings report is limited to 20/min (H5) and the app reuses it for 60 s.
- **Overload answers 503, not 400 (2026-12-21):** when no database connection comes free in time
  (Prisma P2024) or a transaction can't start or runs out of time (P2028), `PrismaExceptionFilter`
  answers 503 `SERVER_BUSY` with `Retry-After: 2`. Before, these read as 400 "bad request". The app
  retries failed reads on 5xx (`shouldRetryQuery`); writes show the message and the person taps again.
- **Sign-up codes on staging (2026-12-23):** staging can't send SMS, so `send-otp` returns the code in
  its reply (`showsSignupCode`) and the app fills it in. Only with `APP_ENV=staging` **and**
  `SMS_PROVIDER=console` **and** purpose `register` **and** no account on that number: staging is public,
  and the code would otherwise open that account. So "Forgot password" gives no code on staging, and a
  missing code there tells you the number is registered (accepted: test server only, no real customers).
  `register` deletes the number's code once the account exists, so one asked for meanwhile can't open it.
- **Login:** phone numbers must be Indian mobiles (+91, 10 digits starting 6-9; `normalizePhone`, H8
  2026-12-10), so no SMS is ever sent abroad or to a landline. Sign-up needs a phone OTP (`register` purpose); only after the code is accepted does it say
  whether an account exists, with one message for email and phone (H9). Password login only works for an
  account whose phone is verified. OTPs are hashed, limited (1 per 30 s per phone; 5 per day per phone
  **and requester** (sha256 of the IP, `otp_sends.requester`), so a stranger can't use up the owner's
  codes, with a ceiling of 15 per day per phone (audit #27). Limit: someone using 3+ networks can
  still reach the ceiling and block a number for a day; the ceiling is what stops SMS floods;
  `OTP_IP_HOURLY_CAP` (5) sends per client IP per hour, and a global hourly cap counted separately
  for registered numbers and new numbers, so random-number spam can't lock existing users out, H8) and attempt-capped
  atomically; reset-password shares verify-otp's per-phone attempt window and refuses disabled or
  deleted accounts. At 80% of the global cap and when it is hit, the API logs `OTP_ABUSE_ALERT`
  once an hour, and a CloudWatch alarm emails it. Passwords: bcrypt cost 10, older cost-12 hashes
  re-made on login (docs/SECURITY.md). Access token 15 min, refresh token 7 days with rotation
  and reuse detection; reuse or two clients refreshing one token at once end that **one login** (token
  family) and its live access tokens, which carry the family id as `fid` (`revokeFamily`; the user's
  other devices keep working). Logout ends the whole login the presented token belongs to; presenting
  an already-rotated token also cuts that login's access tokens. The app clears its query cache on
  every sign-out, including one the server forced, and drops a refresh answer that arrives after the
  session changed; every sign-in/sign-out starts a new session number, and a 401 from an older
  session neither refreshes, retries nor signs the new account out (lifecycle #24). Rotation,
  logout, reset, reuse detection and suspension all take one per-user lock (`common/auth/
  session-lock.ts`), so a refresh can't slip a token past a revocation (lifecycle #7). Refresh, like
  login, needs a verified phone (#6). A password reset revokes access tokens too (M3) and is refused
  for ADMIN accounts (#12). Soft-deleted accounts can't log in or refresh (M6). Ending sessions also
  writes `users.tokensValidAfter`, read when Redis is down (with the login's live refresh rows), so
  other replicas see a revocation within their 60 s cache instead of never (#17). Login lockout: 10
  wrong passwords per identifier **and network** in 15 min, 100 per identifier overall, both cleared
  by a correct login (#14; the overall ceiling can still be reached from 10+ networks, the standard
  trade-off against spread-out guessing); code attempts: 10 a minute per number and network
  (checked first), 30 per number (#10).
- **Push tokens (lifecycle #1/#8, 2026-12-19):** a token belongs to the device; the account signed in
  on it owns it (registration moves it to the new account on a shared phone) and it remembers the
  login (`push_tokens.familyId`) that registered it. Trade-off chosen on purpose: someone who obtains
  a token could move it away from its device (stopping that device's pushes); the old "first owner
  keeps it" rule leaked a previous account's pushes on every shared or resold phone. Logout, reuse detection, password reset,
  suspension and an admin authenticator reset delete the matching tokens.
  Payout release needs a real transfer reference (UTR/UPI 12-22 chars or pout_…), never reused (M10). The app logs out only on a 401/403 from the server, never on a network error.
- **Admin 2-step login (H1, 2026-12-10):** an ADMIN account needs password **and** a 6-digit
  authenticator code (TOTP, RFC 6238, `common/auth/totp.ts`). **The key is never given out at login**
  (audit 2026-12-12: that let anyone with the password enrol their own authenticator). The operator
  provisions it with `ADMIN_EMAIL=… CONFIRM_ADMIN_TOTP=yes npm run db:admin-totp -w @weyro/database`,
  which prints the key and an otpauth link (make a QR from it); running it again replaces the key
  (lost phone) and signs the admin out everywhere: refresh rows revoked, and every admin token is
  refused at once because the ADMIN re-check also needs `totpEnabledAt` (lifecycle #3). Login answers 401 `TOTP_NOT_PROVISIONED` (no key yet), `TOTP_REQUIRED` or
  `TOTP_INVALID`; the first accepted code sets `totpEnabledAt`. Codes can't be reused
  (`totpLastStep` compare-and-set); wrong codes count as failed logins. `verify-otp` (SMS code) is
  refused for ADMIN. No recovery codes. The error filter forwards `code` and `details` on 4xx errors.
- **Delete account (store requirement, user decision 2026-12-10):** `DELETE /auth/me`
  (`AccountDeletionService`), a button on every profile screen. Refused (409, plain reason) while a
  booking is open, a payment is AUTHORIZED/CAPTURED/REFUND_PENDING, a PAID parts order isn't
  delivered/cancelled, or a Driver Go trip is open. Otherwise, in one transaction: personal data is
  erased (email null, phone `deleted:<id>` so the number can sign up again, names "Deleted user",
  the business owner's name, addresses, vehicle registration, chat text, KYC documents, push tokens, notifications; on every
  request the title and description too, coordinates set to 0,0 and drop-off point cleared; booking
  `completionNotes` cleared, lifecycle #9), open requests are cancelled, unpaid (PENDING/FAILED) parts
  orders cancelled so an old payment link can't settle them (#15), pending quotes withdrawn, parts
  listings hidden. Bookings, payments,
  orders and reviews stay for tax records with no person attached; delivered parts orders also lose
  the shipping name, phone and address (city/pincode kept), and Driver Go trips their pickup and
  destination places, notes and cancellation reason. Then sessions are revoked and the user's
  files deleted, finalized and unfinalized (`<folder>/<userId>/` prefix). A file whose delete fails
  keeps its registry row and is retried by the uploads reaper (every 10 min). The 48 h OTP send log is
  kept (it enforces the per-phone limit). Admin accounts can't self-delete.

- **Demo accounts (audit #21, 2026-12-16):** `User.isDemo` (set by `seed:review`) puts an account in
  a separate world: the provider feed and new-request alerts (SQL in `packages/database/src/geo.ts`),
  quoting, opening a request or part by id, the parts catalogue, parts orders and chat starts never
  cross between demo and real accounts (`common/safety/demo.ts`). Public routes notice a valid,
  fully checked sign-in as `request.viewer` (`@Viewer()`), never `request.user`, so rate limits on
  public auth routes stay per IP. `seed:review` refuses to turn an existing real account into a
  demo one. This is what makes the store-review accounts safe on production.
  Known gaps: Driver Go has no demo split (it is switched off on the server; add it before turning
  it on). A suspended driver sees no customer details: trip lists/pages are refused, decline and
  earnings answer with the details hidden (lifecycle #2). Admin dashboard counts include demo activity (small; filter `isDemo` if it matters).
- **Report and block (store rule, Apple 1.2):** `POST /reports` (MESSAGE, REVIEW or USER + reason;
  one per person per item; at most 10 open per person, then 429, counted under a per-person lock, audit #22; logs `CONTENT_REPORT`,
  which emails via CloudWatch). `POST /blocks`
  (by chat threadId or userId; by userId only with a shared chat or booking, audit #34), `GET /blocks`
  (names only), `DELETE /blocks/:id`. A block, either way,
  stops chat messages and new chats, stops quotes (and edits of a pending quote, #20) from that
  business to that customer, and accepting one; saving a block withdraws the pair's pending quotes
  (bookings already made are left to finish or cancel); and hides the conversation from the blocker. Every such write checks the
  block inside its own transaction after taking the pair's lock, which `block()` also holds, so nothing
  lands just after a block (`assertNotBlockedInTx`, #21). Admin: `GET /admin/reports` (oldest 100 +
  `total`; the screen says when more wait), `POST /admin/reports/:id/resolve`
  (REMOVE_CONTENT: message text replaced with "Removed by Weyro"; review set REMOVED with its comment
  blanked, rating recomputed, gone from bookings for both sides and from the dataset, #18/#19;
  DISMISS). Settles every open report of the item; audit-logged. People: suspend instead.

### 4.7 Suspension (decided 2026-11-29)
A SUSPENDED business **can still log in** (BOTH accounts keep their customer side) but every business
action reaching customers is refused (`assertProviderNotSuspended`, DB read per request): chat
messages, starting/completing jobs, moving driver trips, shipping parts orders. New work was already
blocked by `VerifiedProviderGuard`. **Cancelling stays allowed** (the customer is owed a refund), and its
answer is redacted like every other view. Re-sending a booking's current status saves any notes sent
with it and can retry a refund, but notifies nobody (audit #31). Withdrawing a quote is
compare-and-set (409 if it was just accepted, audit #33).
While suspended the business also **sees no customer details** (H2, 2026-12-10): its bookings and parts
orders stay listed (to cancel) but customer name, job address/description/location/photos and buyer
shipping details read "Hidden while your business is suspended", and its chats are hidden/refused
(`isProviderSuspended`, `redactForSuspendedProvider`); a customer's chat alert to it says "New message
from a customer" (lifecycle #23). Same on the dashboard, `/quotations/my` and
booking `completionNotes` (the delivery address typed at accept). It can't edit its profile, go
available or share live location, and a KYC resubmission can't overwrite a suspension made meanwhile
(compare-and-set). A BOTH account's customer side is unchanged.
Suspending also cuts live sessions and sockets (re-checked every 60 s; an ADMIN socket is also
closed within a minute of a demotion, lifecycle #5), clears the public profile
cache, and notifies each customer with open work once.

### 4.8 Reference numbers
Every request, quote, job, parts order, driver trip, payment and refund gets a readable number like
`J-261127-0042-6`: type letter (R, Q, J, O, T, P, F), India date the record was created (YYMMDD), a
daily counter, and a Damm check digit. Assigned by a database trigger (`ref_counters`); the same
formula is in `packages/api-contracts/src/ref.ts`. Admins find any record with `GET /admin/lookup`.

### 4.9 Scheduled jobs (`modules/tasks`, `uploads`)
Outbox drain every 10 s; expiry every minute; payment reconcile (plus the paid-after-cancel refund
sweep) every minute; raw-upload cleanup hourly; anonymised dataset export nightly (03:00 IST). The
export scrubs phones, emails, UPI, ID and vehicle numbers, labelled addresses, and the record's own
people and business names, landlines, and unlabelled address shapes: door/flat/plot numbers
("H.No 8-2-293/82/A", "Flat 302"), "Road No. 36", "12th Main Road", "3rd floor", "<Name> Apartments"
(cleaner v4, audit #45). Bare locality names and other people's names are not detected. Text a user
cleared loses its stored copies too (audit #36). All are safe on several servers (locks or
compare-and-set). The outbox drain starts at a random point in its first 2 s and delivers one batch
at a time, so it uses one pooled connection (50 deliveries at once used to take the whole pool); a new
request's fan-out is one INSERT for all recipients. The expiry job also deletes idempotency keys past their 24 h life (≤ 10k per minute).
The provider feed reads the partial index `service_requests_feed_order_idx` in order and runs with
`plan_cache_mode = force_custom_plan` (a generic plan made it ~40x slower; `docs/LOAD_TEST.md`).

## 5. Data model (`packages/database/prisma/schema.prisma`)
User → CustomerProfile (vehicles, saved addresses, requests, bookings, orders, driver bookings) and/or
ProviderProfile (location, radius, verification, rating, `completedJobs`, `isAvailable`,
DriverProfile + availability). ServiceRequest → RequestMedia, Quotation → Booking → Payment → Refund,
Review. ProviderProfile → GaragePrice (its usual prices per job + car size). SparePart → SparePartOrder. DriverBooking. Thread → Message. Notification, PushToken,
OutboxEvent, AuditLog, Event (activity history; never stores the free-text `carrierName` or
`shippingCity`, audit #38; day files exported to S3 before 2026-12-13 may still hold them: delete
`datasets/events/` day files up to 2026-12-13 so they re-export clean), UploadedObject, PendingUpload, OTP/OtpSend, IdempotencyKey,
RefreshToken, WebhookEvent, JobLock, RefCounter.
- `location` / `dropoffLocation` are **generated by the database** from latitude/longitude. Never
  write them. GiST indexes are modelled in the schema, so `migrate diff` is clean.
- Soft delete = `deletedAt`. Queries must filter it (deleted dealers, providers, threads, messages
  are hidden; nothing in the app soft-deletes those yet).

## 6. Decisions the user made (don't undo without asking)
- Launch city Hyderabad; demo data and map fallback are Hyderabad.
- Customers pay right after accepting a quote; work can't start before payment is captured.
- Payment UI is a hosted Razorpay page, not the native SDK.
- Maps: Mapbox now, Google Maps before launch. All map code goes through `apps/mobile/src/maps`.
- **Light interface only, Weyro orange accent** (user, 2026-12-10). `readThemePreference` always
  returns light; the Appearance picker is gone (dark palette kept in `theme/colors.ts`, unused).
  Accent `#C2410C` for text/links/selection (AA on white; brand `#FF5A1F` is too faint for small
  text); main buttons are brand `#FF5A1F` with a dark label, as on the website. Splash is white.
- **White sign-in screens** (user, 2026-12-24; replaces the login photo). Login is a plain white page:
  Customer / Provider tabs, and Provider shows pills Mechanic / Garage, Dealer, Other. "Provider" only
  groups those three on screen and is never a role; admins choose Provider, then Other. Rounded tabs,
  pills, fields and button live in `components/AuthForm.tsx`, for these screens only.
  Create account offers **Customer or Provider only** (24 Dec): "Both" is no longer offered, but the
  BOTH role stays everywhere else and existing Both accounts keep working.
  The password reset screens say "If this number has a Weyro account": never reveal who has one.
- **Provider documents come by WhatsApp** (user, 2026-12-24), to `SUPPORT_WHATSAPP` in
  `config/contact.ts`; `app/verification.tsx` opens the chat with the business and phone filled in. It
  shows once right after a provider signs up (in-memory flag, `lib/documents-prompt.ts`), and later from
  the dashboard or Profile. The admin still approves in the app, with nothing uploaded; **the admin's
  note is the record of what was checked**. The upload endpoint and `useSubmitVerificationDocuments`
  stay unused so uploading can come back; files uploaded before still show for the admin.
- **The provider's name is saved** (user, 2026-12-24) as `ProviderProfile.ownerName` ("First Last" from
  sign-up; null when a name was missing and for businesses from before) so the admin can check the ID.
  Only the admin and the business itself see it: never return it to customers (`toPublicProvider` is an
  allow-list) and never log it. Quote replies to a business use the same list; the raw row, with the
  admin's private note, used to go back to it.
- **Providers hear the decision** (user, 2026-12-24): approving, re-activating or not approving writes one
  alert in the same transaction as the decision (`decisionAlert`, admin.service), only when the status
  really changes, and opens `/verification`, which always loads the latest status. The admin's note is
  never in it. Suspending tells the business nothing (its customers are still told).
  The row is locked while deciding, so two admins at once send one alert. The last
  decision stands, except from an old screen: it can't approve, and nothing but an approval lifts a suspension.
- UI: open "lined rows" style, no rounded boxes (except the white sign-in screens and the 3-step request forms, all in rounded boxes; Report damage picks the affected area on a drawn car); status tags are coloured text only. The Home top
  photo is the user's car-parts picture shown clean (no dark shade, no tap spots), text below it.
- Home "What do you need?": six tiles, 3 across (6 across on wide screens), no frames. Each subject
  floats on a soft radial "studio light" (no hard edges). Repair/Spare parts/Roadside = transparent
  cut-outs of the hero picture; Car service (oil can) and Towing (stickers painted out) = free
  Unsplash photos, subject lifted out; Driver Go = original drawing of a man in a T-shirt (theme accent colour) driving a car,
  seen from the front, right-hand drive (`DriverIllustration.tsx`). All six are listed in `components/home/customer/shared.ts` SERVICES.
  Toyota emblems/badges and wheel-cap logos were painted out of the hero picture and the Roadside tile
  (2026-12-10, clone-stamp; originals in git history before that commit).
- Suspension rule: §4.7.
- **Keyboard and bottom bar (26 Dec 2026, found by the test phones):** `ScreenContainer` ends every page
  above the keyboard on both systems (Android draws edge to edge, so the window no longer shrinks by
  itself). Screens don't add their own `KeyboardAvoidingView`; only pop-ups (`Modal`) need one, with
  `behavior="padding"`. Full-page pop-ups use `PopupPage`, not `Modal`: on Android a pop-up is its own window, and
  without it the map can't be dragged and the clock and Back/Home icons are white on white. `safeBottom` is for pages **without** the tab bar, because the bar already holds the
  phone's bottom space. Android 11 keeps white Back/Home icons, so `NavStrip` puts a dark strip behind them.
- **Map picker (26 Dec 2026):** when "Use my current location" fails, the place still on screen (often
  Home) can't be confirmed until the person picks one again, so roadside help isn't sent there by mistake.
  The same holds while the phone is still being located. Moving the pin clears the old address, because the
  business navigates by the address text ("Pickup in maps"): Confirm waits for the lookup or a typed address.
- **Test phone fixes (26 Dec 2026):** request dates are typed and shown DD/MM/YYYY (`dateFromText`,
  `dateToText`) but stored and sent as YYYY-MM-DD. A disputed or cancelled job shows the steps it really
  finished (`reachedStatus`, job and booking pages). Finding the phone gives up after 20 seconds
  (`currentPosition`). The phone's Back button goes one step back in a request. The Shop's search boxes stay fixed
  above its list (Android slides a list to the focused box, which pushed it off the screen), and the tiles hide while
  someone searches. A cancelled booking shows only the steps that happened. Signing out asks first. "Requests near you" on the dashboards counts the same feed the
  Requests tab lists (`nearbyCount`); the API's `counts.openRequests` counts every open request in the
  business's categories, everywhere, so the app no longer shows it. Phones only: the app stays portrait, so a
  tablet on its side shows a narrow column.
- Hosting: **AWS Mumbai only** (user, 2026-11-30: "change it to AWS completely"; 2026-12-04: "There is
  no railway… there's just the AWS"). Railway and Supabase are being removed entirely; don't plan,
  test or wait for them. Railway config and `docker-compose.prod.yml` are removed from the code. The AWS
  production deploy needs `AWS_PRODUCTION_LIVE=true`. First deploy of each environment: run the deploy
  workflow with "Start the API" unticked, fill the provider keys, run it again ticked.
  Automatic deploys only follow a successful CI run of a **push** to this repo's `main`; a manual
  production run only from `main`; staging by hand from any branch. `publish-update.yml` pins
  eas-cli. The AWS deploy role trusts only GitHub's immutable subject
  (`repo:revanthrao92-debug@261251511/weyro@1418567076:…`; the repo has `use_immutable_subject`),
  not the plain repo name (audit #12/#13/#14/#39, 2026-12-13; infra change not yet deployed).
  Still open (audit #4): one role for both environments may assume every `cdk-*` role, so a
  staging run can reach production; fix with the separate production account (H6).
- App requests (`services/api-client.ts`): any path with a `.`/`..` segment (also encoded) is refused
  before it is sent, so a crafted id from a deep link or push can't steer a signed-in request to
  another endpoint (audit #43). Push taps only open allow-listed routes with UUID ids (audit #44).
- Edge and network (review M18/M19, 2026-12-10, not deployed yet): production gets AWS WAF on the
  CloudFront distribution (per-IP 3000/5 min, auth routes 100/5 min, AWS IP-reputation, common and
  known-bad-inputs sets; ~$10/month), created in us-east-1 by a custom resource (`infra/lib/cloudfront-waf.ts`)
  because CloudFormation is blocked there; WAF logs redact Authorization/Cookie. Both environments log
  CloudFront requests to a private bucket (90 days). No security group allows all outbound: the API
  gets HTTPS, the database and Redis only.
- **Automatic scaling (user, 2026-12-21):** production runs 2 API servers and adds up to `maxCount`
  = 4 when average CPU stays above 60% (scale out after 1 min, in after 5 min); staging never scales
  (one server, no Redis). No scaling while `apiRunning=false`. More than one server without Redis is
  refused at synth time. Alarm `ApiCpu` emails when CPU stays above 85% for 15 min (scaling likely at
  its maximum). Extra servers cost ~$0.05/hour each, only while running; `maxCount` is the ceiling.
  A deploy resets the count to `desiredCount`; under load scaling adds servers back within minutes.
- Merging PR #9 into `main` is the user's decision, and only during the AWS switch-over (above).

## 7. Known open problems (fix in this order unless the user says otherwise)
1. **Deploy (Batch 5): fixed 2026-11-30.** BUG-26: first deploy runs with the API off
   (`apiRunning=false`) until keys are filled. BUG-27: Prisma already locks migrations; tasks now retry
   while locked and get 10 min to start. BUG-28: `docker-compose.prod.yml` removed (AWS only).
   Not yet proven on real AWS (account still locked to Sydney).
2. **AWS account: fixed 2026-11-30.** Mumbai (`ap-south-1`) is unlocked and every stack deploys there
   (`infra/lib/config.ts`); GitHub deploys use the OIDC role (staging deploys on 22–23 Dec used it).
3. **Lists: fixed 2026-12-01.** The paging rule is wrapped in `AND` (`common/utils/cursor.ts`), so a BOTH
   account's own `OR` no longer overwrites it (page 2 repeated page 1). The app's Bookings, My requests,
   Shop, Alerts and Messages screens load every page (`hooks/usePagedList.ts`: scroll lists load on scroll,
   Bookings/My requests have "Show older"). Still capped: customer part orders (server returns max 50).
4. **Driver Go: fixed 2026-12-01.** Offline drivers (`isOnline=false`) are hidden and can't be booked;
   REQUESTED trips still unanswered at their start time expire (expiry job, every minute) and the
   customer is notified; showing the start code again no longer resets the 5-try limit.
5. **Login: fixed 2026-12-01.** Reset-password via OTP now sets `phoneVerified` (the code proves the
   phone), so an older unverified account can log in with its new password.
6. **Data exposure: fixed 2026-12-01.** `providers.getMyProfile` no longer returns `verifiedBy`,
   `auditorNotes` or raw KYC keys; it returns `submittedDocuments` (names only). KYC files are opened
   only by admins via signed links (`admin.getProviderDetail`).
7. **Smaller (from the user's P2/P3 list): fixed 2026-12-23.** `/health/redis` answers 503 when a configured
   Redis is down, and 200 `not-configured` where none is set up (staging, by design); ECS health uses
   `/ready` only; `delPattern` walks keys with SCAN (it has no
   production caller); a page link whose date isn't a date is treated as no link (it was a 500 on every
   list); request, quote, job and Driver Go alerts carry `audience` (customer | provider) and the app
   routes a BOTH account by it (type lists only for alerts saved before 23 Dec). Already fine when re-checked: Mapbox token is in the EAS preview and production
   envs; a duplicate review answers 409.
7b. **From the load test of 2026-12-21 (`docs/LOAD_TEST.md`):** (a) the outbox fell behind under heavy
   request creation (alerts 2–5 min late at 400 active customers): it cost 4 queries and one Expo
   request per alert. **Fixed 2026-12-22**: batches (see Notifications); local re-test ~1,600 → ~12,500
   alerts/s while draining, and one Expo request per 100 pushes. Not re-measured on AWS. (b) SIGTERM
   hang: **not reproduced with the committed Prisma engine** (22 Dec: 0.1 s idle, with keep-alive
   connections, mid-drain with 50k queued, and right after a 2-minute 144 req/s simulation). The
   21 Dec runs used the uncommitted engine-free mode (`queryCompiler` + `@prisma/adapter-pg`), whose
   pool waits for checked-out connections on disconnect. **Re-test shutdown when upgrading to Prisma 7**
   (engine-free is its default).
8. **Flaky test: fixed 2026-12-22.** Prisma stamps `@default(now())` with the API's clock and the
   drain compares with the database clock; a new event could be ~1 ms "in the future", so an
   immediate drain skipped it. Tests now create events already due. (In production this only delays
   an alert to the next tick.)
9. **Old docs are unreliable:** `docs/archive/*` and anything older than this map. Trust code + map.

## 8. Running it locally
- `~/work/weyro-local/start.sh` starts the API (:4000) on the local database **`weyro_ui`** with
  `PAYMENT_GATEWAY=mock`, and Expo (:8081) with the Mapbox token and the Mac's Wi-Fi address. Logs:
  `/tmp/weyro-api.log`, `/tmp/weyro-app.log`. Login codes: `grep "DEV ONLY" /tmp/weyro-api.log | tail -1`.
- **The root `.env` points at PRODUCTION.** Always override `DATABASE_URL`, `DIRECT_URL` and
  `SUPABASE_DATABASE_URL` (start.sh does). Seeds and `scripts/db-reset.sh` refuse non-local databases.
- Demo logins (all `WeyroDev@2026`): `rohan.sharma@example.in` (customer); garages
  `hello@indiranagarauto.in`, `kukatpally.motors@weyro.dev`, `miyapur.autoclinic@weyro.dev`,
  `support@koramangalamotors.in`, `lbnagar.motors@weyro.dev`; dealer `contact@apexautobangalore.in`;
  tow `dispatch@bengalurutow24.in`; driver `driver1@weyro.dev` / `DriverGo123`.
- Tests: `npm run lint`, `npm run typecheck`, `npm test -w @weyro/api`, `npx tsc --noEmit` and
  `npx jest` in `apps/mobile`. E2E needs a **fresh scratch database** (create one in the
  `weyro_postgres` container, `prisma migrate deploy`, then `npx jest --config jest-e2e.config.js
  --runInBand`). Never point tests at `weyro_ui` or production.

## 9. Working rules (from the user)
- Discuss before changing anything; explain in plain words; verify everything yourself and show proof
  (for UI: a browser screenshot as the right role).
- **Never log in as `admin@weyro.in` or take admin actions.** The user does admin.
- Never commit `CLAUDE.md`'s AWS section, secrets, or `.agent/`. Never run destructive git commands.
- Never run prettier on `apps/mobile`. Never `git stash` with several paths in zsh.
- Teach the user manual steps one at a time (command + what it does).
