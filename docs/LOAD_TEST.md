# Load test: method and numbers

Last run: 3–4 Dec 2026, branch `cleanup-dead-code` at the performance work (commits 05674f2 … bace55a).
Re-run it the same way so numbers stay comparable.

## Method

- **Machine:** 10-core Mac (Apple silicon), Postgres 16 + PostGIS in Docker on the same machine.
- **Database:** a throwaway local database `weyro_perf` only (never `.env`'s `DATABASE_URL`, which is
  production): `createdb` → `prisma migrate deploy` → `prisma db seed` (local-only guard) →
  `scripts/loadtest/seed.sql` (10,000 requests around Hyderabad, ~40% open; 25 bookings for the customer).
- **API:** compiled build (`npm run build`, `node apps/api/dist/main.js`), not ts-node-dev. One API per
  scenario on its own port, started by `scripts/loadtest/api.sh` (refuses any database except local
  `weyro_perf`), with mock payments, local storage, no Redis, `THROTTLE_DISABLED=true`,
  `UV_THREADPOOL_SIZE=8`, pool 10.
- **Load:** ApacheBench (`ab -k`), **one scenario at a time**, a warm-up run, then **3 runs of 15 s**;
  the table shows the **median** run. Failures = non-2xx + connect/receive/exception errors (ab's
  "Length" failures are ignored: bodies legitimately differ in length).
- **Run:** `PERF_DATABASE_URL=postgresql://USER:PASS@localhost:5432/weyro_perf scripts/loadtest/bench.py all 15`
  and `scripts/loadtest/soak.py <label> <backlog>`.

## Results (median of 3 runs)

| Scenario | Concurrency | req/s | p50 | p90 | p95 | p99 | Failures |
|---|---|---|---|---|---|---|---|
| GET /health | 10 | 11,185 | 1 ms | 1 | 2 | 2 | 0 |
| GET /spare-parts | 10 | 2,566 | 4 ms | 5 | 6 | 7 | 0 |
| GET /bookings (25 bookings, page of 20) | 10 | 512 | 19 ms | 25 | 27 | 30 | 0 |
| GET /damage-requests/feed, 10k requests (before the plan fix) | 10 | 233 | 42 ms | 51 | 55 | 63 | 0 |
| GET /damage-requests/feed, 35k requests (after the plan fix) | 10 | 1,057 | 9 ms | 11 | 12 | 14 | 0 |
| POST /damage-requests | 5 | 411 | 7 ms | 26 | 36 | 60 | 0 |
| POST /auth/login, 8 libuv threads | 10 | 119 | 82 ms | 97 | 103 | 116 | 0 |
| POST /auth/login, 1 libuv thread (≈ 1 vCPU) | 10 | 19.6 | 493 ms | 500 | 502 | 507 | 0 |

The earlier two-run test (ts-node-dev, all six scenarios at once, ~250 rows) for comparison: login
16.7 req/s, p50 564 ms; create 52–118 req/s; feed 435–818 req/s on 250 rows.

### Outbox drain soak (60 s, feed at concurrency 5, 3,000 queued notifications)

| Drain | req/s | p50 | p99 | p99/p50 | Slow seconds (p99 > 20 ms) |
|---|---|---|---|---|---|
| No backlog (control) | 789 | 6 ms | 9 ms | 1.5 | none |
| Old: 50 deliveries at once | 545 | 9 ms | 20 ms | 2.2 | s3–s6: 51–85 ms |
| New: 5 at a time, random start | 746 | 7 ms | 10 ms | 1.4 | only s0 (new connections) |

Both drains delivered all 3,000 events within the 60 s.

### Request creation cost (statements, from `e2e-request-create-cost.spec.ts`)
With photos, a saved car and 5 nearby garages: **10 → 6 statements** (the write itself 6 → 2; the
fan-out was 1 INSERT per garage, now 1 for all).

### Feed plan (EXPLAIN ANALYZE, 10k requests)
Before: top-N **sort** of every nearby open request, 11.8 ms. After: **Index Scan Backward** on
`service_requests_feed_order_idx`, no Sort, 0.8 ms; an area with no requests uses the GiST
location index (0.15 ms).

## What the numbers say

- **Login is CPU-bound by bcrypt, not by code.** One check at cost 10 takes ~48 ms of a core (cost 12:
  ~194 ms), so **one vCPU tops out near 20 logins/s** (measured 19.6). The targets "≥ 40 req/s (≥ 60
  after cost 10) on 1 vCPU" are not reachable on one vCPU; production (2 tasks × 1 vCPU) has room for
  ~40 logins/s. Before: cost 12 on 0.5 vCPU ≈ 2–2.5 logins/s.
- **Create** meets "≥ 150 req/s at c = 5, p99 ≤ 250 ms" (411 req/s, p99 60 ms).
- **Bookings** meets "p50 ≤ 60 ms" (19 ms at c = 10 for a 20-item page).
- **Feed** meets "p90 ≤ 100 ms at 10k rows" (51 ms before the plan fix, 11 ms after, at 35k).
- **Drain**: no p99 spike > 2× p50 with the new drain; the old one reached 2.2×.

## Found during the run

- **Generic plan on the feed:** after 5 runs on a connection, Postgres switched the prepared feed
  statement to a generic plan that can't see the location box; every feed call then took ~150 ms (29k
  open requests). Fixed with `SET LOCAL plan_cache_mode = force_custom_plan` around that query
  (bace55a): 3.7 ms median through the API.
- **One API ignored SIGTERM** after the create runs (seen once, overnight; not reproduced: the next try
  exited at once). ECS kills a task 30 s after SIGTERM, so a deploy can't hang on it.

## Caveats (read before comparing)

1. **Not the production runtime.** The API refuses mock payments and local storage in production mode,
   so it ran with `NODE_ENV=development` (compiled code, but pretty-printed request logs). A 10-core
   Mac is not a 1 vCPU Fargate task: absolute req/s here is far above production. Compare runs of this
   method with each other, and use the 1-thread login figure for per-vCPU login capacity.
2. **Small, synthetic dataset.** One customer, three businesses, 10k–35k requests with identical text.
   Real data has more businesses (bigger fan-out), more quotes per request and more photos.
3. **Not measured here** (needs a staging deploy, which costs money): login on a real 1 vCPU task, the
   two-task production setup with Redis, and network latency to RDS.

## Real-user simulation (21 Dec 2026)

Script: `scripts/loadtest/sim.py` (local `weyro_perf` only). Each simulated customer browses, posts a
request, waits for quotes, accepts the cheapest, pays (mock gateway) and checks the job; each garage
polls its feed, quotes, and starts/completes paid jobs. Users arrive over 20 s, 4 minutes per stage.

Setup: a 2-core cloud workspace (no GPU) that also ran Postgres 16 + PostGIS, Redis and the load
generator. Compiled API, `THROTTLE_DISABLED=true` (all users came from one IP), mock payments. Prisma
ran in engine-free mode (`queryCompiler` + `@prisma/adapter-pg`) because the engine download was
blocked there; that change was NOT committed. Absolute numbers will differ on AWS (RDS is separate).

| Active at once | API servers | req/s | p50 | p95 | p99 | Server-side failures |
|---|---|---|---|---|---|---|
| 50 customers + 40 garages | 1 (pinned to 1 core) | 19 | 12 ms | 37 | 73 | 0 |
| 100 + 40 | 1 | 30 | 10 ms | 40 | 76 | 0 |
| 200 + 40 | 1 | 54 | 21 ms | 100 | 173 | 0 |
| 400 + 40 | 1 | 97 | 32 ms | 143 | 239 | 0 |
| 400 + 40, 3× faster (≈1,200 users) | 1 | 197 | 457 ms | 1,448 | 2,079 | 0 |
| 1,000 + 100 | 2 (sharing 2 cores with DB) | 222 | 232 ms | 1,169 | 1,899 | 6 dropped connections |
| 2,000 + 100 | 2 (sharing 2 cores with DB) | 300 | 2,141 ms | 5,061 | 6,898 | ~45 (P2028 timeouts → were 400, now 503; dropped connections) |

Other 4xx in the runs were correct refusals: quoting a request just accepted (400), starting a job
before payment was captured (409).

What it says:
- **One 1 vCPU server tops out near 200 req/s.** Normal use is ~0.24 req/s per active user, so one
  server stays fast to ~400 active users. 2,000 active users need ~485 req/s: about 4–5 servers.
- **Data stayed correct under overload:** 3,085 paid bookings, no request with two bookings or two
  accepted quotes, no booking with two payments, no job started before capture.
- **Notification outbox is the first bottleneck** (SYSTEM_MAP §7 item 7b).
- **SIGTERM hang reproduced** after every loaded run (SYSTEM_MAP §7 item 7b).

## Re-check on 22 Dec 2026 (Mac, local Docker Postgres, committed Prisma engine)

- **SIGTERM:** exit in 0.1 s every time: idle; with 10 idle keep-alive connections; mid-drain with
  50,000 queued alerts; right after `sim.py http://127.0.0.1:4200/api/v1 120 200 40` (THINK=0.33:
  17,289 requests, 144 req/s, p99 21 ms). The 21 Dec hang came with the engine-free Prisma mode used
  there (not committed). Re-test shutdown on the Prisma 7 upgrade.
- **Outbox after batching:** 50,000 queued alerts for one user (no push tokens, so database work only):
  before, 11,110 sent in the first 14 s (~1,600/s while draining); after, all 50,000 within 14 s, and
  200,000 drained at ~12,500/s. Production also saves one Expo request per alert (now one per 100).
- Sim accounts for a local `weyro_perf`: clone the seeded customer and garage into
  `simc<N>@load.test` / `simg<N>@load.test` (same password). The BASE argument must include `/api/v1`.
