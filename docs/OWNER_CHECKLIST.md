# Owner checklist: the steps only you can do

Short, click-by-click. Never paste a key or password into a chat, an issue or this repo. When a step
is done, tell Claude; it does the rest (wiring the key in, testing, deploying).

## 1. Razorpay test keys (free, about 10 minutes)
Test mode needs no business documents and moves no real money.
1. Sign up at https://dashboard.razorpay.com (email or phone).
2. Make sure the dashboard toggle at the top says **Test Mode**.
3. **Account & Settings → API Keys → Generate Test Key.**
4. Save the **Key ID** (`rzp_test_…`) and **Key Secret** in a password manager.
5. Tell Claude "Razorpay keys ready". It will show you where to paste them on your Mac (a local
   settings file, never the repo) and switch the local app from simulated to real test payments.
   For AWS they go into Secrets Manager → `weyro-staging/providers`.
6. The **webhook secret** is a password you invent when adding the webhook
   (Settings → Webhooks → Add: URL from Claude, events `payment.captured`, `payment.failed`,
   `refund.processed`, `refund.failed`). Turn on **auto-capture** (Settings → Payment Capture).

## 2. MSG91 + DLT for login SMS (paperwork, a few days to two weeks)
Every business SMS in India must be registered on DLT (TRAI rule).
1. Sign up at https://msg91.com.
2. Register on a DLT portal (e.g. Jio TrueConnect or Vodafone Idea) as a **Principal Entity**
   (needs PAN/GST of the business or proprietor).
3. Register a **Header (sender ID)**: `WEYRO` (6 letters, transactional/service-implicit).
4. Register this **Content Template** (category: Service Implicit / OTP). Copy exactly:

   ```
   Your Weyro verification code is {#var#}. It is valid for 10 minutes. Do not share it with anyone. - WEYRO
   ```

   (The app sends codes valid for 10 minutes; MSG91 puts the code in `{#var#}`.)
5. In MSG91: add the DLT Entity ID, the header and the approved template; note the **Template ID**
   MSG91 gives it and the **Auth Key** (MSG91 → API).
6. Tell Claude "MSG91 ready". Values needed: `MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`,
   `MSG91_SENDER_ID=WEYRO`.

## 3. AWS (already done)
Paid plan, advanced features, Mumbai unlocked, budget alarm ($100/month to weyrocare@gmail.com),
deploy setup, GitHub settings. Still for you: check **Billing → Credits** in the management account
shows the $100.

## 4. Later, when going live
- Railway and Supabase: being removed (AWS only). Delete those accounts' projects when you're ready; nothing waits on them.
- Buy a domain (Route 53, about $12–20/year) for `api.<domain>`.
- Optional: AWS Activate Founders ($1,000 credits) needs a simple company website.
