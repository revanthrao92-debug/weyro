# Weyro — notes for coding agents

See `AGENTS.md` for the Expo rules (check the SDK docs before touching Expo APIs).

## Read first, every session
1. `docs/SYSTEM_MAP.md`: what the system does, the rules it enforces, the user's decisions, open
   problems and how to run it. Trust it and the code over older docs (`docs/archive/` is history).
2. Look code up in the graph instead of guessing: `graphify query "<question>"`,
   `graphify explain "<name>"`, `graphify-out/GRAPH_REPORT.md`.
3. After changing behaviour: update the matching part of `SYSTEM_MAP.md` in the same commit, and run
   `graphify update .` so the graph stays current.

## Setup gotchas (each of these cost real time once)
- The API consumes `@weyro/database`, `@weyro/validation` and `@weyro/api-contracts` from their
  built `dist/`. After editing `packages/*`, run `npm run build:packages` or the API will
  silently use stale code.
- After changing `packages/database/prisma/schema.prisma`: `npm run db:generate`, then rebuild packages.
- Migrations: `prisma migrate dev` is interactive and won't run in an agent shell. Generate SQL
  with `prisma migrate diff --from-url <db> --to-schema-datamodel prisma/schema.prisma --script`
  and read it before using it. The PostGIS `*_gix` GiST indexes and the `location` /
  `dropoffLocation` columns are modelled in the schema (`type: Gist`, and `dbgenerated(...)` for the
  columns the database computes from latitude/longitude), so a correct diff never touches them.
  Never write those columns from code. Hand-written partial indexes live only in SQL.
- E2E tests need a Postgres + PostGIS database with migrations applied (`npm run test:e2e -w @weyro/api`).
  Use a scratch database, never a developer's real one.
- `/auth/register` is throttled per IP; e2e helpers register through `AuthService` for that reason.

## Checks before committing
`npm run lint`, `npm run typecheck`, `npm test -w @weyro/api`, `npx tsc --noEmit` in `apps/mobile`,
`npx jest` in `apps/mobile`, and the e2e suite for anything touching auth, payments or bookings.

## Working in long sessions
- Filter noisy command output (`| tail`, `| grep -E "Tests:|✕|error"`) and read file line ranges
  instead of whole files. Look at the raw output for anything important or surprising.
- A filter that only matches "success" hides failures: match both.
- Mobile native folders (`apps/mobile/ios`, `android`) are generated (`expo prebuild`); configure
  native settings in `app.json`, never by editing them.
