# Testing Weyro on iPhone and Android (checked 23 Dec 2026, night)

Plain steps for the first round of testers. Store texts, reviewer notes, the Data safety form and the
Apple privacy label are in `docs/STORE_LISTING.md`.

## What is ready
- **Staging server** is up: `https://api-staging.weyro.in` answers "ready" with its database.
- **Build profile `beta`** (new, in `apps/mobile/eas.json`): store-type builds for TestFlight and Google
  Play internal testing that talk to **staging**. It gets the same over-the-air updates as the staging
  Android app (channel `staging`).
- The app's code builds for both iPhone and Android (checked by bundling both).

## What is NOT ready (so testers know)
- **The production server is not switched on.** `api.weyro.in` does not answer. Never build with the
  `production` profile yet: that app would open to nothing.
- **Payments are simulated** on staging (no real money moves).
- **SMS codes are not sent** on staging (MSG91 + DLT not set up). The code is only written in the
  server log. So a new tester **cannot sign up on their own** yet (see "How testers sign in").

## Step 0: say "go"
Tonight's work is committed on your Mac but not pushed or deployed. Say **go** and Claude pushes it,
lets GitHub test it, updates staging and sends the app update to the staging channel.

## How testers sign in (pick one)
1. **Test accounts (works now, recommended for day one).** Log in with email + password, no SMS:
   `review.customer@weyro.in`, `review.garage@weyro.in`, `review.dealer@weyro.in`,
   `review.mechanic@weyro.in`, `review.towing@weyro.in`, `review.roadside@weyro.in`,
   `review.detailing@weyro.in`, `review.service-center@weyro.in` (the shared demo password you have).
   These are demo accounts: they only meet other demo accounts, so testers see each other's requests,
   quotes and chats. Several testers can share one account.
2. **Read each tester's code from the server log.** AWS console → CloudWatch → Log groups → the
   staging API log → search for the last 4 digits of the tester's phone
   number (the log hides the rest). Fine for a handful of people.
3. **Sign up in the app (built 23 Dec; works once it is pushed, staging is updated and the app has its
   update).** Tap "Send code": the app shows the code and fills it in. Only for phone numbers that have no
   account yet. "Forgot password" still needs option 2. New businesses must be approved by you as usual,
   and people who sign up this way don't meet the demo accounts in option 1.

## Android: two ways
**A. Quickest: the test app you already have.** Share `~/Desktop/Weyro Android test - scan.png`. Testers
scan it, download the app and allow "install unknown apps" when Android asks. It picks up updates by
itself.

**B. Google Play internal testing** (testers install from the Play Store, up to 100 people):
1. In Play Console, create the app with package name `com.weyro.app`.
2. Build it: `npx eas build -p android --profile beta` (run in `apps/mobile`). This makes the Play
   upload file (AAB) on Expo's servers; it takes about 15–25 minutes.
3. Play Console → Testing → Internal testing → Create release → upload that file (Google wants the very
   first upload done by hand) → add your testers' email addresses → Start rollout → copy the opt-in link.
4. Play may ask for some "App content" answers first. They are ready in `docs/STORE_LISTING.md`:
   privacy policy link, app access (a test account), ads (none), content rating, target audience (18+),
   Data safety (section 6), and the **location declaration** (section 5) because providers share their
   location during an active job. That one needs a 30-second video (section 5 says what to record).

## iPhone: TestFlight
You need the Apple Developer Program (check whether team `7M3T6D8QX7` is your personal or company
account; personal is fine for testing).
1. In App Store Connect, create the app: bundle ID `com.weyro.app`, name "Weyro".
2. Build it: `npx eas build -p ios --profile beta` (in `apps/mobile`). The first time it asks for your
   Apple ID and a 6-digit code, then keeps the signing certificates for next time. About 20–30 minutes.
3. Upload it: `npx eas submit -p ios --profile beta --latest`. Apple then processes it (10–30 minutes).
4. In App Store Connect → TestFlight, the build may say **"Missing Compliance"**: choose "None of the
   algorithms mentioned above" (Weyro only uses standard HTTPS). Takes a few seconds per build.
5. Testers:
   - **Internal** (instant, no review): up to 100 people you add as users in App Store Connect.
   - **External** (anyone with a link, up to 10,000): needs a short Beta App Review (about a day),
     the privacy policy link, and a test account for the reviewer (section 4 of `STORE_LISTING.md`).

## What to ask testers to try
- Customer: create a request (repair, towing, parts), get quotes, accept one, pay (simulated), chat,
  leave a review, report or block someone.
- Business: see new requests nearby, send a quote, start and finish a job, reply in chat.
- Everyone: notifications arrive and open the right screen; delete account (Profile) works.
- Tell us: what was confusing, what broke (screenshot + time), phone model.

## Optional, later
- 14 Expo packages are slightly behind the versions Expo recommends (small updates). Left as they are
  so testers get exactly what was tested; update them with the next native build.
- The "Missing Compliance" question can be answered once in the app config, before a new build
  (`ios.config.usesNonExemptEncryption: false`). Not done tonight because it changes the app's update
  fingerprint: the Android test app already installed would then stop receiving updates until reinstalled.
