#!/usr/bin/env bash
# Reset the local PostGIS database: drop, migrate, seed.
# Usage: DATABASE_URL=postgresql://...@localhost:5432/weyro_db ALLOW_DEMO_SEED=true ./scripts/db-reset.sh
set -euo pipefail

# Wipes every table. It must only ever reach a database on this machine: DATABASE_URL has to be set
# explicitly in the shell (not picked up from .env, which may point at production) and be localhost.
url="${DATABASE_URL:-}"
case "$url" in
  postgres*://*@localhost[:/]*|postgres*://*@127.0.0.1[:/]*) ;;
  *)
    host="${url#*@}"; host="${host%%[:/]*}"
    echo "Refusing to reset: DATABASE_URL must be set in the shell and point at localhost (host: '${host:-not set}')." >&2
    exit 1
    ;;
esac
if [ "${NODE_ENV:-}" = "production" ] || [ "${ALLOW_DEMO_SEED:-}" != "true" ]; then
  echo "Refusing to reset/seed: set ALLOW_DEMO_SEED=true explicitly (and never NODE_ENV=production)." >&2
  exit 1
fi
export DIRECT_URL="${DIRECT_URL:-$url}"

echo "🗑  Dropping and recreating the local database..."
npx prisma migrate reset --schema packages/database/prisma/schema.prisma --force --skip-seed

echo "🌱 Seeding database..."
npx prisma db seed --schema packages/database/prisma/schema.prisma

echo "✅ Database reset complete."
