#!/bin/bash
# Usage: api.sh PORT [extra VAR=value ...]  — compiled API on the LOCAL weyro_perf database only.
PORT=$1; shift
U=${PERF_DATABASE_URL:?set PERF_DATABASE_URL=postgresql://USER:PASS@localhost:5432/weyro_perf}
case "$U" in postgresql://*@localhost:5432/weyro_perf) ;; *) echo "refusing: not the local weyro_perf db"; exit 1;; esac
cd "$(dirname "$0")/../../apps/api"
exec env NODE_ENV=development PORT=$PORT \
  DATABASE_URL=$U DIRECT_URL=$U SUPABASE_DATABASE_URL=$U SUPABASE_DIRECT_URL=$U \
  PAYMENT_GATEWAY=mock RAZORPAY_KEY_ID= RAZORPAY_KEY_SECRET= RAZORPAY_WEBHOOK_SECRET= \
  STORAGE_DRIVER=local STORAGE_ENDPOINT= STORAGE_ACCESS_KEY= STORAGE_SECRET_KEY= STORAGE_PUBLIC_URL= STORAGE_BUCKET= \
  REDIS_URL= ALLOW_DEMO_SEED=false OTP_DEBUG_ECHO=false CORS_ORIGINS=http://localhost \
  "$@" node dist/main.js
