# Weyro: App Store + Play Store launch to-do

Started 2026-12-10. Tick items as they're done. Owner: **Claude** (app code), **You** (business and
accounts), **Together** (submission). Background on why each item matters is at the bottom.

## 1. App fixes (Claude)
- [x] In-app "Delete account" on every profile screen (`DELETE /auth/me`)
- [x] App name "Weyro", iPhone only, Android target API 36
- [x] Store builds point at AWS (`api.weyro.in`) instead of Railway
- [x] Explanation screen right before every "Allow location" prompt: job screen (background), sign-up, map (Google rejects without it)
- [x] Report and Block in chat and on reviews; blocking must stop all contact (Apple 1.2)
- [x] Privacy Policy, Terms and Refund policy links inside the app
- [x] Reviewer demo login that skips the SMS code, never expires (both stores, #1 rejection cause)
- [x] Demo data: a demo customer and garage with requests, quotes, a booking, parts, so the app isn't empty
- [x] Paint the Toyota logos out of the Home picture (trademark)
- [x] Add the Mapbox key to the store build settings (maps are blank without it)
- [x] Replace `support@weyro.app` with the real contact (weyrocare@gmail.com, or hello@weyro.in once the domain exists)
- [ ] Test a full store build on a real Android phone and an iPhone (fresh install, no crash), and once on iPad

## 2. Business and accounts (You), start the slow ones first
- [ ] Register the company (Pvt Ltd, or OPC if alone), ~2-3 weeks. DECIDED 2026-12-11: Path B, company first (brief: docs/CA_BRIEF.md)
- [ ] D-U-N-S number for the company (free, ~1-2 weeks, needs the company)
- [x] Buy the domain `weyro.in` (GoDaddy, DNS on Cloudflare, website + policy pages live)
- [ ] Google Play Console account as an **organisation** (avoids 12 testers x 14 days)
  - [ ] If personal instead: start the closed test early with 20-30 real testers and ship 2-3 updates during it
- [ ] Apple Developer account as a company (check whether team 7M3T6D8QX7 is personal or company)
- [ ] MSG91 account + DLT registration of the login SMS template (days to weeks)
- [ ] Razorpay live account (KYC). Needs website pages: Privacy, Terms, Refund, Contact
- [ ] AWS Support case for CloudFront account verification (opened 2026-12-11; blocks the API)
- [ ] Decide: fee per booking, payout timing, refund/dispute rule (needed for Terms and for the partner pitch)

## 3. Server live (Together; costs money, needs your go each time)
- [ ] Domain DNS + HTTPS certificate -> `api.weyro.in` (certificate requested 2026-12-11, infra uses it; after deploy: CNAME in Cloudflare, DNS only)
- [ ] Staging on AWS, full flow tested on real phones
- [ ] Production on AWS (database backup copy in a second zone, monitoring on)
- [ ] Load test on staging
- [ ] Switch on Sentry crash reports and Expo updates

## 4. Website pages (Claude writes, You approve)
- [ ] Privacy Policy page (public link, not a PDF, no login)
      (23 Dec: privacy + delete-account pages matched to the code in ~/work/weyro-web, NOT yet published;
      backup of the old pages: ~/work/weyro-audit/backup-weyro-web-2026-12-23. Still needs company name,
      address, Grievance Officer and the publish date.)
- [ ] Terms of Service page
- [ ] Refund / cancellation policy page
- [ ] Delete-account page (`weyro.in/delete-account`, required by Google)
- [ ] Contact page

## 5. Store submission (Together)
- [ ] Google background-location form + 30-second video (disclosure -> permission -> customer sees provider on map)
- [ ] Apple review notes: demo login, how to see live tracking (move the phone with the app in the background), why location is for the customer
- [ ] Google Data safety form + Apple privacy label (Claude prepares answers from the code)
- [ ] Content rating forms (both stores)
- [ ] Listing: icon, feature graphic 1024x500 (Play), screenshots from the real app, short + full description
- [ ] Beta: TestFlight + Play closed test with first garages and friends
- [ ] Submit, fix any rejection notes, release

## 6. Before real users (refinement)
- [ ] App Integrity (Play Integrity / App Attest) for SMS-code requests: H8 part 2, also the real fix for review M5 (code overwrite / daily-cap burn). Needs Play Console + Apple accounts.
- [ ] Turn on 2-step login on the Expo account (review M2, you); then check whether the Expo plan supports signed updates
- [ ] Deploy the infra changes (WAF on production, CloudFront logs, tighter outbound rules) with the first AWS deploy
- [x] Admin 2-step login (H1, authenticator app; SMS-only admin login refused)
- [ ] Limited database user for the app
- [x] Socket.io/ws high warnings fixed (M23); CI now fails on any new high/critical (scripts/audit-gate.mjs)
- [ ] Prisma 7 upgrade (clears the last 4 high warnings; then remove them from scripts/audit-gate.mjs)
- [ ] Next Expo SDK upgrade + jest-expo on jsdom 27+ (clears `plist` and `parse5`, both build/test-only, added 22 Dec; then remove them from scripts/audit-gate.mjs)
- [ ] react-native-svg on css-select 6+ (clears `domutils` GHSA-42h4-gpjh-8xhf and GHSA-67qx-9g9r-35qr, tracked 23 Dec; app never parses SVG text)
- [ ] Encrypt driver licence numbers and provider documents
- [ ] Backup restore test
- [x] Small bugs (23 Dec): parts order status going backwards (22 Dec), health check on Redis, alert links
      for "both" accounts, forged page links giving 500; duplicate review was already a clear 409
- [ ] Mapbox -> Google Maps (earlier decision)
- [x] Customer part orders page through every order (23 Dec)

## Why these matter (from the store rules research, 2026-12-10)
- Reviewer can't log in (SMS code) is the most common rejection on both stores.
- Apple: account deletion must be in the app; privacy policy must be a public page; chat/reviews need
  report + block + contact; background location must clearly help the customer, not "track employees".
- Google: an in-app explanation must come right before every location prompt; background location needs a
  form + short video; account deletion needs the in-app path **and** a web page; Data safety must
  match what the app really sends; new apps must target API 36 (from 31 Aug 2026).
- Payments: Razorpay is allowed for real-world services. A paid digital plan inside the app would need
  Apple/Google billing, so avoid one.
