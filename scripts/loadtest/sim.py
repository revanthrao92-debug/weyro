#!/usr/bin/env python3
"""Weyro realistic user simulation.
Customers browse, post requests, wait for quotes, accept, pay (mock), track the job.
Garages poll their feed, quote, start and complete paid jobs.
Usage: sim.py BASE[,BASE2] stage_secs customers_per_stage(comma list) garages   (THINK=0.33 for 3x faster users)
  BASE includes the API prefix, e.g. http://127.0.0.1:4200/api/v1
LOCAL weyro_perf database only. Accounts simc<N>@load.test / simg<N>@load.test (password WeyroDev@2026)
must exist first: clone rows from the seeded customer and garage (see docs/LOAD_TEST.md).
"""
import asyncio, aiohttp, random, sys, time, json, statistics, datetime as dt
from collections import defaultdict

import contextvars
BASES = sys.argv[1].split(",")
# Never point this at a real server: it creates requests, bookings and payments.
for b in BASES:
    if not (b.startswith("http://127.0.0.1:") or b.startswith("http://localhost:")):
        raise SystemExit(f"refusing: {b} is not a local API")
BASE_CV = contextvars.ContextVar("base", default=BASES[0])
STAGE = int(sys.argv[2])
STAGES = [int(x) for x in sys.argv[3].split(",")]
GARAGES = int(sys.argv[4])
PW = "WeyroDev@2026"

lat = defaultdict(list)          # (stage, endpoint) -> [ms]
errs = defaultdict(int)          # (stage, endpoint, status) -> n
journeys = defaultdict(int)      # (stage, kind) -> n
stage_name = "login"
quoted = set()                   # (garage, request) pairs

def ep_key(method, path):
    parts = [("{id}" if len(p) >= 20 or p.startswith("simc") else p) for p in path.split("?")[0].split("/")]
    return f"{method} {'/'.join(parts)}"

async def call(s, method, path, token=None, body=None, key=None):
    h = {"authorization": f"Bearer {token}"} if token else {}
    t = time.perf_counter()
    try:
        async with s.request(method, BASE_CV.get() + path, json=body, headers=h, timeout=aiohttp.ClientTimeout(total=30)) as r:
            data = await r.read()
            ms = (time.perf_counter() - t) * 1000
            k = key or ep_key(method, path)
            lat[(stage_name, k)].append(ms)
            if r.status >= 400:
                errs[(stage_name, k, r.status)] += 1
                return r.status, None
            try: return r.status, json.loads(data) if data else None
            except Exception: return r.status, None
    except Exception as e:
        errs[(stage_name, key or ep_key(method, path), type(e).__name__)] += 1
        return 0, None

def items(d):
    if isinstance(d, list): return d
    if isinstance(d, dict):
        for k in ("data", "items", "results"):
            if isinstance(d.get(k), list): return d[k]
    return []

import os
TF = float(os.environ.get("THINK", "1"))
async def think(a, b): await asyncio.sleep(random.uniform(a, b) * TF)

async def customer(s, tok, stop):
    while time.time() < stop:
        await call(s, "GET", "/customers/me", tok)
        await call(s, "GET", "/notifications/unread-count", tok)
        await think(2, 5)
        await call(s, "GET", "/bookings?limit=20", tok)
        await think(2, 5)
        if random.random() < 0.5:
            await call(s, "GET", "/spare-parts?limit=20", tok)
            await think(3, 8)
        if random.random() < 0.35 and time.time() < stop - 60:
            body = {"vehicleMake": "Hyundai", "vehicleModel": "Creta", "vehicleYear": 2021, "category": random.choice(["REPAIR", "MAINTENANCE", "INSPECTION"]),
                    "title": "Brake noise and service", "description": "Squeaking brakes when slowing down, also due for general service",
                    "address": "Kondapur, Hyderabad", "latitude": 17.40 + random.random() * 0.12, "longitude": 78.33 + random.random() * 0.14,
                    "urgency": "NORMAL", "mediaUrls": [], "damagePhotos": []}
            st, req = await call(s, "POST", "/damage-requests", tok, body)
            if not req: continue
            rid = req.get("id") or (req.get("data") or {}).get("id")
            journeys[(stage_name, "request_created")] += 1
            quotes = []
            for _ in range(12):           # wait up to ~60 s for quotes
                await think(4, 6)
                _, qd = await call(s, "GET", f"/damage-requests/{rid}/quotations", tok)
                quotes = [q for q in items(qd) if q.get("status") == "PENDING"]
                if quotes: break
            if not quotes:
                journeys[(stage_name, "no_quote_in_60s")] += 1; continue
            await think(3, 8)
            q = min(quotes, key=lambda q: float(q.get("totalCost") or 0))
            st, acc = await call(s, "POST", f"/quotations/{q['id']}/accept", tok, {})
            if not acc: continue
            bid = (acc.get("booking") or {}).get("id") or acc.get("bookingId") or (acc.get("data") or {}).get("booking", {}).get("id")
            if not bid:
                _, bl = await call(s, "GET", "/bookings?limit=5", tok)
                bl = items(bl); bid = bl[0]["id"] if bl else None
            if not bid: continue
            journeys[(stage_name, "quote_accepted")] += 1
            await think(2, 5)
            _, order = await call(s, "POST", "/payments/create-order", tok, {"bookingId": bid})
            if not order: continue
            st, v = await call(s, "POST", "/payments/verify", tok, {"bookingId": bid, "orderId": order["orderId"],
                               "paymentId": "pay_mock_" + "%012x" % random.getrandbits(48), "signature": "mock_signature"})
            if v is not None: journeys[(stage_name, "paid")] += 1
            await think(3, 6)
            await call(s, "GET", f"/bookings/{bid}", tok)
        await think(5, 15)

async def garage(s, tok, gid, stop):
    while time.time() < stop:
        _, feed = await call(s, "GET", "/damage-requests/feed?limit=20", tok)
        for r in items(feed)[:5]:
            if (gid, r["id"]) in quoted or random.random() > 0.5: continue
            quoted.add((gid, r["id"]))
            await think(2, 6)
            starts = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=random.randint(2, 30))).isoformat()
            st, _ = await call(s, "POST", f"/damage-requests/{r['id']}/quotations", tok,
                               {"partsCost": random.randint(800, 4000), "labourCost": random.randint(300, 1500), "warrantyDays": 30,
                                "startsAt": starts, "durationHours": random.randint(1, 6), "notes": "Can take it today"})
            if st and st < 300: journeys[(stage_name, "quote_sent")] += 1
        await think(3, 6)
        _, bl = await call(s, "GET", "/bookings?limit=20", tok)
        for b in items(bl):
            pay = (b.get("payment") or {}).get("status") if isinstance(b.get("payment"), dict) else b.get("paymentStatus")
            if b.get("status") == "CONFIRMED" and pay in ("CAPTURED", None) and random.random() < 0.7:
                st, _ = await call(s, "PATCH", f"/bookings/{b['id']}/status", tok, {"status": "IN_PROGRESS"})
                if st and st < 300: journeys[(stage_name, "job_started")] += 1
            elif b.get("status") == "IN_PROGRESS" and random.random() < 0.5:
                st, _ = await call(s, "PATCH", f"/bookings/{b['id']}/status", tok, {"status": "COMPLETED"})
                if st and st < 300: journeys[(stage_name, "job_completed")] += 1
        if random.random() < 0.3:
            await call(s, "GET", "/quotations/my", tok)
        await think(5, 10)

async def login_all(s, emails, conc=8):
    toks, sem = {}, asyncio.Semaphore(conc)
    async def one(i, e):
        BASE_CV.set(BASES[i % len(BASES)])
        async with sem:
            _, d = await call(s, "POST", "/auth/login", None, {"emailOrPhone": e, "password": PW}, key="POST /auth/login")
            if d: toks[e] = d.get("accessToken") or (d.get("data") or {}).get("accessToken")
    t = time.time(); await asyncio.gather(*(asyncio.create_task(one(i, e)) for i, e in enumerate(emails)))
    print(f"logged in {len(toks)}/{len(emails)} in {time.time()-t:.1f}s", flush=True)
    return toks

async def main():
    global stage_name
    conn = aiohttp.TCPConnector(limit=0)
    async with aiohttp.ClientSession(connector=conn) as s:
        emails_c = [f"simc{i}@load.test" for i in range(1, max(STAGES) + 1)]
        emails_g = [f"simg{i}@load.test" for i in range(1, GARAGES + 1)]
        toks = await login_all(s, emails_c + emails_g)
        for n in STAGES:
            stage_name = f"{n} customers"
            stop = time.time() + STAGE
            print(f"--- stage: {n} active customers + {GARAGES} garages, {STAGE}s", flush=True)
            tasks = [customer(s, toks[e], stop) for e in emails_c[:n] if e in toks]
            tasks += [garage(s, toks[e], e, stop) for e in emails_g if e in toks]
            # stagger arrivals over 20 s like real users opening the app
            async def delayed(i, c):
                BASE_CV.set(BASES[i % len(BASES)]); await asyncio.sleep(random.uniform(0, 20)); await c
            await asyncio.gather(*(asyncio.create_task(delayed(i, c)) for i, c in enumerate(tasks)))
            report(stage_name)
    json.dump({"lat": {f"{a}|{b}": v for (a, b), v in lat.items()}, "errs": {"|".join(map(str, k)): v for k, v in errs.items()},
               "journeys": {f"{a}|{b}": v for (a, b), v in journeys.items()}}, open("/tmp/weyro-sim-results.json", "w"))

def pct(v, p): v = sorted(v); return v[min(len(v) - 1, int(len(v) * p / 100))]

def report(st):
    rows = [(k, v) for (s, k), v in lat.items() if s == st]
    total = sum(len(v) for _, v in rows); allv = [x for _, v in rows for x in v]
    nerr = sum(n for (s, *_), n in errs.items() if s == st)
    print(f"requests={total} ({total/STAGE:.1f}/s)  p50={pct(allv,50):.0f} p95={pct(allv,95):.0f} p99={pct(allv,99):.0f} ms  errors={nerr}", flush=True)
    for k, v in sorted(rows, key=lambda r: -pct(r[1], 95)):
        print(f"   {k:45s} n={len(v):5d} p50={pct(v,50):6.0f} p95={pct(v,95):6.0f} p99={pct(v,99):6.0f}", flush=True)
    for (s, *k), n in errs.items():
        if s == st: print("   ERR", k, n, flush=True)
    print("   journeys:", {k: n for (s, k), n in journeys.items() if s == st}, flush=True)

asyncio.run(main())
