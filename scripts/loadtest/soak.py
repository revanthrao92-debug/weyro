#!/usr/bin/env python3
"""60 s soak: steady feed load (c=5) while the outbox drain works through a 3,000-event backlog.
Reports p50/p99 overall and per 1-second slice (ab -g), plus how many events the drain delivered."""
import json, os, statistics, subprocess, sys, time, urllib.request
LABEL = sys.argv[1] if len(sys.argv) > 1 else "soak"
BACKLOG = int(sys.argv[2]) if len(sys.argv) > 2 else 3000
sys.argv = [sys.argv[0], "x", "60"]
exec(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "bench.py")).read().split("def main():")[0])  # reuse start_api/login/ab helpers

def psql(sql):
    return subprocess.run(["docker", "exec", "weyro_postgres", "psql", "-U", "weyro", "-d", "weyro_perf", "-At", "-c", sql],
                          capture_output=True, text=True).stdout.strip()

label = LABEL
psql("DELETE FROM outbox_events WHERE type = 'loadtest.push'")
api = start_api(["UV_THREADPOOL_SIZE=8"])
try:
    garage = login("support@koramangalamotors.in")
    ab(5, f"{BASE}/damage-requests/feed?limit=20", garage)  # warm-up
    uid = psql("SELECT id FROM users WHERE email = 'rohan.sharma@example.in'")
    psql(f"""INSERT INTO outbox_events (id, type, payload, channel, "nextAttemptAt", "createdAt")
             SELECT gen_random_uuid()::text, 'loadtest.push',
                    jsonb_build_object('userId', '{uid}', 'title', 'Load test', 'body', 'n ' || g),
                    'expo-push', now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
             FROM generate_series(1, %d)""" % BACKLOG + """ g""")
    cmd = ["ab", "-q", "-k", "-c", "5", "-t", "60", "-n", "10000000", "-s", "30", "-g", "/tmp/weyro-loadtest-soak.tsv",
           "-H", f"Authorization: Bearer {garage}", f"{BASE}/damage-requests/feed?limit=20"]
    subprocess.run(cmd, capture_output=True, text=True)
    left = int(psql("SELECT count(*) FROM outbox_events WHERE type = 'loadtest.push' AND \"sentAt\" IS NULL"))
finally:
    api.terminate()
    try: api.wait(timeout=20)
    except subprocess.TimeoutExpired: print('API ignored SIGTERM for 20 s; killed', flush=True); api.kill(); api.wait()

rows = [l.split("\t") for l in open("/tmp/weyro-loadtest-soak.tsv").read().splitlines()[1:]]
reqs = [(int(r[1]), int(r[4])) for r in rows]  # (epoch seconds, total ms)
times = sorted(t for _, t in reqs)
pct = lambda xs, p: xs[min(len(xs) - 1, int(len(xs) * p))]
by_sec = {}
for sec, t in reqs: by_sec.setdefault(sec, []).append(t)
slices = [sorted(v) for _, v in sorted(by_sec.items()) if len(v) >= 20]
worst = max(pct(s, 0.99) for s in slices)
print(f"{label}: {len(times)} requests in 60 s ({len(times)/60:.0f} rps) p50={pct(times,.5)} p99={pct(times,.99)} ms "
      f"p99/p50={pct(times,.99)/max(1,pct(times,.5)):.1f}; worst 1-s slice p99={worst} ms; "
      f"drain delivered {BACKLOG-left}/{BACKLOG} events during the soak")
