# Weyro: store listing pack (App Store + Google Play)

Ready-to-paste text for App Store Connect and Play Console, written from what the app actually does
(2026-12-10). Anything in **[brackets]** is yours to fill in. Keep the privacy answers in step with
the code: if a feature changes what data is collected, update both forms.

---

## 1. Basics

| Field | Value |
|---|---|
| App name | Weyro |
| Subtitle (Apple, 30 chars) | Car repair, parts & towing |
| Short description (Google, 80 chars) | Get quotes from verified garages, parts dealers and tow trucks near you. |
| Category | Apple: Lifestyle (secondary: Navigation). Google: Auto & Vehicles |
| Bundle / package | com.weyro.app |
| Price | Free (customers pay for real-world services through Razorpay; no in-app purchases) |
| Countries | India only at launch |
| Support URL | https://weyro.in |
| Support email | weyrocare@gmail.com |
| Privacy policy URL | https://weyro.in/privacy/ |
| Account deletion URL (Google) | https://weyro.in/delete-account/ |
| Marketing URL | https://weyro.in |
| Copyright (Apple) | © 2026 [Company legal name] |

## 2. Full description (both stores, up to 4,000 chars)

> Car trouble? Post it once and let trusted local businesses come to you.
>
> Weyro connects car owners in Hyderabad with verified garages, mechanics, spare-parts dealers and tow trucks nearby.
>
> HOW IT WORKS
> - Describe the problem and add a few photos.
> - Verified businesses near you send their price, warranty and time to finish.
> - Compare quotes, ratings and reviews, then choose.
> - Pay securely in the app. The business is paid only after the job is done.
>
> WHAT YOU CAN GET DONE
> - Repairs, dent and paint work, and diagnostics
> - Periodic servicing
> - Genuine and OEM spare parts from local dealers
> - Towing, with a clear price based on distance
> - Roadside help when your car won't start
>
> WHY WEYRO
> - Every business is checked before it can quote.
> - Real ratings from real jobs.
> - Follow your tow truck or mechanic live on the map.
> - Chat with the business in the app; your number stays private.
> - Report or block anyone, any time.
>
> FOR GARAGES, DEALERS AND TOW OPERATORS
> Get nearby customers without advertising. See requests in your area, send your price and get paid through the app.
>
> Weyro is launching in Hyderabad.

Keywords (Apple, 100 chars): `car repair,garage,mechanic,spare parts,towing,car service,roadside,hyderabad,denting,painting`

## 3. Screenshots to take (from the real app, with the demo accounts)

Phone 6.7" (Apple) and phone portrait (Google), at least 2, ideally 6:
1. Home ("What do you need?")
2. New request with photos
3. Quotes compared (open request "Front bumper dent and scratch")
4. Business profile with rating and reviews
5. Live tracking on the map (garage job "On the way")
6. Spare parts shop (dealer listings)

Google also needs a 512×512 icon and a 1024×500 feature graphic. No device frames or text that
promises features the app doesn't have.

## 4. Notes for the reviewers (App Store "App Review Information" and Play "App access")

> Weyro is a marketplace for car repairs, parts and towing in Hyderabad, India. Sign-in normally uses an SMS code to an Indian number, so please use these demo accounts with email and password instead (Log in, choose the account type, enter email and password).
>
> Customer: review.customer@weyro.in / [password]  (choose "Customer")
> Garage: review.garage@weyro.in / [password]  (choose "Mechanic / Garage")
> Parts dealer: review.dealer@weyro.in / [password]  (choose "Dealer")
>
> What to try:
> - Customer: Home, then "My requests": an open request has a quote to compare; a finished job shows a review; Messages has a chat (menu at the top right: Report or Block; press and hold a message to report it).
> - Background location (garage): open Jobs, open "Car not starting, check battery at home", tap "On my way", then "Share live location", then "Share". The app explains why it needs location before the system asks. Location is shared in the background only while the mechanic is on the way (or towing the car), so the customer can see them arriving on the map. It stops when they start the work (a tow: deliver the car) or tap "Stop sharing". Customers are never tracked in the background.
> - Account deletion: Profile, Delete account.
> - Payments: customers pay for real-world services through Razorpay's hosted page (no digital goods, so no in-app purchase). Please don't complete a payment; everything else works without it.
>
> Contact: weyrocare@gmail.com, +91 90696 98484.

## 5. Google Play: background location declaration (App content → Sensitive permissions → Location)

- **Feature that uses background location:** Live job tracking for service providers.
- **Why the core feature needs it:** When a mechanic or tow truck is on the way to a customer, the customer follows them on a map. The provider's phone is usually locked or in another app (navigation) while driving, so location must continue when the app is closed or not in use. Sharing starts only when the provider turns it on after tapping "On my way", and stops when they start the work (a tow: deliver the car) or tap "Stop sharing". Customers' location is never collected in the background.
- **Video (30 seconds, record on an Android phone with the demo garage):**
  1. Open the job "Car not starting, check battery at home" and tap "On my way".
  2. Tap "Share live location", then "Share": show Weyro's explanation ("even when the app is closed or not in use"), tap Continue.
  3. Show the system prompts and choose "Allow all the time".
  4. Press Home; show the location notification, then the customer view (second phone) with the moving pin.
  Upload unlisted to YouTube and paste the link.

## 6. Google Play: Data safety form

Data is encrypted in transit: **Yes**. Users can request deletion: **Yes** (in app + https://weyro.in/delete-account/). Data is not sold. No data is used for advertising.

| Data type | Collected | Shared* | Optional? | Purpose |
|---|---|---|---|---|
| Name | Yes | No | Required | Account management, app functionality |
| Email address | Yes | No | Optional | Account management |
| Phone number | Yes | No | Required | Account management (sign-in codes), fraud prevention |
| Address | Yes | No | Required for requests | App functionality |
| Precise location | Yes | No | Optional | App functionality (nearby businesses; provider live tracking) |
| Approximate location | Yes | No | Optional | App functionality |
| Purchase history | Yes | No | Required | App functionality (bookings, orders, refunds) |
| Other in-app messages (chat) | Yes | No | Optional | App functionality |
| Other user-generated content (request descriptions, reviews) | Yes | No | Required for requests; reviews optional | App functionality |
| Other info (vehicle: make, model, registration number, optional VIN) | Yes | No | Required for requests | App functionality |
| Photos | Yes | No | Optional | App functionality (damage photos, listings) |
| Files and docs (partner KYC) | Yes | No | Required for partners | Fraud prevention, security |
| Crash logs / diagnostics | Yes (when Sentry is on) | No | Required | Analytics (app stability) |
| Device or other IDs (push token) | Yes | No | Optional | App functionality (notifications) |

*Shared: transfers to service providers that process data for Weyro (AWS, Razorpay, MSG91, Expo push, Mapbox address search, Sentry) and data shown to the other party of a job at the user's request are not "sharing" under Google's definitions. Card and UPI details are entered on Razorpay's own checkout page, not in the app.

Checked against the code on 23 Dec 2026 (privacy page updated the same night). Crash logs: the current builds have no Sentry key, so none are collected until Sentry is switched on.

## 7. Apple: App Privacy ("nutrition label")

Data used to track you: **None**. Data linked to you (all for App Functionality unless noted):
- Contact Info: Name, Email Address, Phone Number, Physical Address
- Location: Precise Location, Coarse Location
- User Content: Photos, Other User Content (chat messages, reviews, partner documents)
- Identifiers: User ID, Device ID (push token)
- Other Data: vehicle details (make, model, registration number, optional VIN)
- Purchases: Purchase History
- Diagnostics: Crash Data (App Functionality / analytics of stability), only once Sentry is turned on

## 8. Content rating

- Google (IARC questionnaire): no violence, sex, drugs, gambling. **Users can interact / chat: Yes. Shares location with other users: Yes. Digital purchases: No.**
- Apple: answer "None" for all content; "User-generated content / messaging: Yes, with reporting and blocking". Pick the age rating Apple calculates (expect 12+ or 13+). The Terms still require users to be 18+.
