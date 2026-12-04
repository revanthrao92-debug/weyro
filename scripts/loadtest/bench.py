#!/usr/bin/env python3
"""Clean load test: one compiled API per scenario, one scenario at a time, 3 repeats, median.
Usage: bench.py <scenario|all> [seconds]   (local weyro_perf database only, via api.sh)"""
import json, os, re, statistics, subprocess, sys, time, urllib.request

PORT = 4101
SECS = int(sys.argv[2]) if len(sys.argv) > 2 else 15
BASE = f"http://127.0.0.1:{PORT}/api/v1"

def start_api(extra):
    log = open(f"/tmp/weyro-loadtest-api-{PORT}.log", "w")
    p = subprocess.Popen([os.path.join(os.path.dirname(os.path.abspath(__file__)), "api.sh"), str(PORT), "THROTTLE_DISABLED=true", "LOG_LEVEL=info", *extra],
                         stdout=log, stderr=subprocess.STDOUT)
    for _ in range(60):
        try:
            urllib.request.urlopen(f"{BASE}/health", timeout=1); return p
        except Exception: time.sleep(0.5)
    p.kill(); raise SystemExit("API did not start; see /tmp/weyro-loadtest-api-%d.log" % PORT)

def post(path, body, token=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", **({"authorization": f"Bearer {token}"} if token else {})})
    return json.load(urllib.request.urlopen(req, timeout=10))

def login(who):
    return post("/auth/login", {"emailOrPhone": who, "password": "WeyroDev@2026"})["accessToken"]

def ab(c, url, token=None, body=None):
    cmd = ["ab", "-q", "-k", "-c", str(c), "-t", str(SECS), "-n", "10000000", "-s", "30"]
    if token: cmd += ["-H", f"Authorization: Bearer {token}"]
    if body:
        open("/tmp/weyro-loadtest-body.json", "w").write(json.dumps(body))
        cmd += ["-p", "/tmp/weyro-loadtest-body.json", "-T", "application/json"]
    out = subprocess.run(cmd + [url], capture_output=True, text=True).stdout
    g = lambda pat, d=0: float(m.group(1)) if (m := re.search(pat, out)) else d
    return {"rps": g(r"Requests per second:\s+([\d.]+)"), "n": g(r"Complete requests:\s+(\d+)"),
            "non2xx": g(r"Non-2xx responses:\s+(\d+)") + g(r"Connect: (\d+)") + g(r"Receive: (\d+)") + g(r"Exceptions: (\d+)"),
            "p50": g(r"\n\s+50%\s+(\d+)"), "p90": g(r"\n\s+90%\s+(\d+)"), "p95": g(r"\n\s+95%\s+(\d+)"), "p99": g(r"\n\s+99%\s+(\d+)")}

CREATE = {"vehicleMake": "Hyundai", "vehicleModel": "Creta", "vehicleYear": 2022, "category": "REPAIR",
          "title": "Load test create", "description": "Scratch on the rear door needs a repaint",
          "address": "Hyderabad", "latitude": 17.44, "longitude": 78.40, "urgency": "NORMAL",
          "mediaUrls": [], "damagePhotos": []}

SCENARIOS = {
    "health":   dict(c=10, run=lambda t: ab(10, f"{BASE}/health")),
    "parts":    dict(c=10, run=lambda t: ab(10, f"{BASE}/spare-parts")),
    "bookings": dict(c=10, run=lambda t: ab(10, f"{BASE}/bookings", t["rohan"])),
    "feed":     dict(c=10, run=lambda t: ab(10, f"{BASE}/damage-requests/feed?limit=20", t["garage"])),
    "create":   dict(c=5,  run=lambda t: ab(5, f"{BASE}/damage-requests", t["rohan"], CREATE)),
    "login":    dict(c=10, run=lambda t: ab(10, f"{BASE}/auth/login", None, {"emailOrPhone": "rohan.sharma@example.in", "password": "WeyroDev@2026"})),
    "login-1thread": dict(c=10, env=["UV_THREADPOOL_SIZE=1"],
                          run=lambda t: ab(10, f"{BASE}/auth/login", None, {"emailOrPhone": "rohan.sharma@example.in", "password": "WeyroDev@2026"})),
}

def main():
    names = list(SCENARIOS) if sys.argv[1] == "all" else sys.argv[1].split(",")
    results = {}
    for name in names:
        s = SCENARIOS[name]
        api = start_api(s.get("env", ["UV_THREADPOOL_SIZE=8"]))
        try:
            tokens = {"rohan": login("rohan.sharma@example.in"), "garage": login("support@koramangalamotors.in")}
            s["run"](tokens)  # warm-up (connections, JIT, PostGIS per connection), not counted
            runs = [s["run"](tokens) for _ in range(3)]
        finally:
            api.terminate()
            try: api.wait(timeout=20)
            except subprocess.TimeoutExpired: print('API ignored SIGTERM for 20 s; killed', flush=True); api.kill(); api.wait()
        med = {k: statistics.median(r[k] for r in runs) for k in runs[0]}
        med["non2xx"] = sum(r["non2xx"] for r in runs)
        results[name] = {"c": s["c"], "median": med, "runs": runs}
        print(f"{name:14s} c={s['c']:<3d} rps={med['rps']:8.1f}  p50={med['p50']:5.0f}  p90={med['p90']:5.0f}  p95={med['p95']:5.0f}  p99={med['p99']:5.0f} ms  non2xx={med['non2xx']:.0f}  (runs rps: {', '.join('%.0f' % r['rps'] for r in runs)})", flush=True)
    json.dump(results, open(f"/tmp/weyro-loadtest-results-{int(time.time())}.json", "w"), indent=1)

main()
