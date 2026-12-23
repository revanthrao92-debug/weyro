# Weyro launch: your steps

These need your identity, signature or payment, so only you can do them. Everything else is done or
prepared. Do the slow ones first; several can run at the same time. Costs and times are typical
ranges, not quotes; check them when you sign up.

When a step says **"send Claude"**, paste that into the Weyro chat and I take it from there.

---

## Step 1: Decide company or individual (today)
- **Recommended: Private Limited company** (or One Person Company if you are alone). It protects your personal money, is needed for Razorpay marketplace payments, SMS approval and Google's organisation account (which skips the 12 testers x 14 days rule), and the stores show the company name instead of yours.
- **Faster but weaker: individual** for the store accounts. Razorpay and SMS approval still need a business (at least a sole proprietorship with GST).
- **Send Claude:** your choice.

## Step 2: Buy the domain weyro.in (today, ~₹500–1,000 a year)
1. Buy `weyro.in` at any registrar (GoDaddy, Hostinger, Namecheap, BigRock...). Turn on auto-renew.
2. Do not set up email or website there; we point it to AWS.
- **Send Claude:** which registrar you used. I then give you the exact DNS records to paste for the server (`api.weyro.in`), the website (`weyro.in`, with the policy pages) and the HTTPS certificate.

## Step 3: Unblock AWS (today)
- The staging server is blocked until AWS verifies the account for CloudFront. If the support case isn't open: AWS console → Support → Create case → Account and billing → "Please verify my account for Amazon CloudFront so I can create distributions in ap-south-1 (Mumbai) for my startup's API."
- **Send Claude:** when AWS replies. Deploying costs money, so I'll ask for your go before each deploy (staging first, roughly $15–35 a month while on).

## Step 4: Register the company (if chosen, 2–3 weeks, ~₹7,000–15,000)
1. Use a CA or an online service (Vakilsearch, IndiaFilings, ClearTax...). They file SPICe+ for you.
2. You need: PAN and Aadhaar of each director, address proof, photos, the office address proof (rent agreement or utility bill + owner's NOC), and a digital signature (DSC) for each director (they arrange it).
3. Out of it you get: Certificate of Incorporation, company PAN and TAN, and then a current account in the company name.
4. Ask the CA about **GST**: an online marketplace usually must register from day one.
- **Send Claude:** the exact company name and registered address. They go into the policies and store listings.

## Step 5: D-U-N-S number (free, 1–2 weeks, needs the company)
- Apple's free lookup and request form: https://developer.apple.com/enroll/duns-lookup/
- Use the exact legal name and address from the incorporation certificate.

## Step 6: Apple Developer Program (US$99 a year)
- Check what you already have: https://developer.apple.com/account → Membership details. The app's config already has a team ID (7M3T6D8QX7); see whether it says Individual or Organization.
- Organization enrolment needs the D-U-N-S number, a company website on the company domain (weyro.in) and authority to sign for the company.
- Then: turn on two-factor authentication, and in App Store Connect create the app "Weyro", bundle ID `com.weyro.app`.
- **Send Claude:** done, plus whether it is Individual or Organization.

## Step 7: Google Play Console (US$25 once)
- https://play.google.com/console/signup → choose **Organization** if you have the company and D-U-N-S, otherwise Personal.
- Google verifies your identity (and the organisation). Use the same legal name.
- Personal accounts must run a **closed test with at least 12 testers for 14 days in a row** before going public. Start it as early as possible and get 20–30 real testers (garages, friends), because Google may ask for more testing if testers don't really use the app.
- Then create the app "Weyro", package `com.weyro.app`.
- **Send Claude:** done, plus Personal or Organization.

## Step 8: SMS login codes: MSG91 + DLT (1–3 weeks)
Every business SMS in India must be registered on the telecom DLT system.
1. **DLT entity registration** as a "Principal Entity" on one operator portal (Jio TrueConnect, Vodafone Idea Vilpower or Airtel). Needs company PAN/GST/incorporation documents and a letter of authorisation. Usually a one-time fee of a few thousand rupees.
2. **Header (sender ID):** 6 letters, for example `WEYROA` or `WEYRIN` (pick what's free). Type: Transactional / Service Implicit.
3. **Content template** (type: Service Implicit, OTP). Submit exactly:
   `{#var#} is your Weyro verification code. It is valid for 10 minutes. Do not share it with anyone. - Weyro`
4. **MSG91 account** (msg91.com): add your DLT Entity ID, the header and the approved template; create an OTP template linked to it.
- **Send Claude:** MSG91 Auth Key, the MSG91 OTP template ID and the sender ID. I put them into AWS Secrets Manager, never into the code.

## Step 9: Razorpay live account (1–2 weeks)
1. dashboard.razorpay.com → complete KYC as the company (or proprietorship): PAN, GST, incorporation certificate, bank account in the business name, director KYC.
2. Website: Razorpay checks `weyro.in` for Privacy, Terms, Refund and Contact pages. They are written (Step 2 publishes them).
3. Business category: automobile services / marketplace. Explain: "Customers pay for car repair, towing and parts from verified local businesses; we hold the payment and release it to the business after the job."
4. First get **test keys** (instant) for staging; live keys after KYC.
5. Later: ask about **Razorpay Route** for automatic payouts to garages.
- **Send Claude:** test Key ID + Key Secret now; live ones after approval. I add the webhook and its secret.

## Step 10: Small account-security steps (10 minutes)
- **Expo:** expo.dev → Account settings → Security → turn on two-factor authentication. Anyone with your Expo login could otherwise push app updates to every phone.
- **GitHub:** turn on two-factor authentication if it isn't on.
- **Mapbox:** account.mapbox.com → set a usage alert so a copied map key can't run up a bill.
- **Admin login:** next time you log in as admin, set up the authenticator app the app shows you.

## Step 11: Decide the business rules (for the Terms)
Fill these into the policies (they are marked in orange on the pages):
- Your fee per booking (and per parts order), or "no fee at launch"
- How many days after a job a garage gets paid
- Refund window for wrong or damaged parts (the draft says 7 days)
- Grievance Officer name (required by Indian rules)
- **Send Claude:** the answers. I update the pages. Have a lawyer or CA read the final policies once.

## Step 11b: Garages' usual prices (while onboarding garages)
- With each partner garage, fill in its own usual prices on `docs/GARAGE_PRICE_SHEET.md` (only the
  jobs it does). Enter them in the app: admin → Providers → the business → "Usual prices".
- Customers see an estimate for a job once 3 garages have a price for it. Never enter a guess.

## Step 12: Reviewer demo accounts (when the server is live)
- Pick three Indian mobile numbers you own (they are stored, not used to log in) and a strong password.
- **Send Claude:** the numbers. I run `seed:review` on production and put the logins into the store review notes.
- Safe on production since 2026-12-16 (security audit #21): the review accounts are marked demo and
  never meet real customers or businesses (no feed, alerts, quotes, parts, orders or chats across).

---

## After your steps: what I do
1. DNS + HTTPS, staging on AWS, full test, then production (each with your go).
2. Publish the website and policy pages on weyro.in.
3. Build the apps (EAS), test on a real Android phone and iPhone, fix what turns up.
4. Screenshots, store texts and privacy forms (prepared in `docs/STORE_LISTING.md`), the location video script.
5. TestFlight + Play testing with your first garages, then submit.
