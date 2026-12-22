# Weyro docs: what to read

Dates are the last update. When a doc and the code disagree, the code and `SYSTEM_MAP.md` win.

## Start here (current)
| Doc | What it is for |
|---|---|
| [SYSTEM_MAP.md](SYSTEM_MAP.md) | How the system works, the rules the code enforces, the owner's decisions, open problems, running it locally. Read first. |
| [LAUNCH_TODO.md](LAUNCH_TODO.md) | The live App Store + Play Store launch checklist. |
| [TESTING_LAUNCH_CHECKLIST.md](TESTING_LAUNCH_CHECKLIST.md) | First testers on iPhone (TestFlight) and Android (23 Dec). |
| [YOUR_LAUNCH_STEPS.md](YOUR_LAUNCH_STEPS.md) | The owner's own steps: company, store accounts, SMS, Razorpay, business rules (22 Dec). |
| [STORE_LISTING.md](STORE_LISTING.md) | Store texts, reviewer notes, location declaration, Data safety, Apple privacy label (23 Dec). |
| [DEPLOYMENT.md](DEPLOYMENT.md) | App updates over the air, channels, build profiles, crash reports (23 Dec). |
| [DEPLOY_AWS.md](DEPLOY_AWS.md) | The AWS stacks in Mumbai and how to deploy them (30 Nov). |
| [LOAD_TEST.md](LOAD_TEST.md) | Load test method and numbers, and the 22 Dec re-check. |
| [SECURITY.md](SECURITY.md) | Security and compliance specification (6 Dec). |
| [ROADMAP.md](ROADMAP.md) | Road to production (21 Dec). |

## Business and onboarding
| Doc | What it is for |
|---|---|
| [CA_BRIEF.md](CA_BRIEF.md) | Brief for the Chartered Accountant (company registration). |
| [GARAGE_PRICE_SHEET.md](GARAGE_PRICE_SHEET.md) | The sheet garages fill in for their usual prices. |
| [PRICE_SUGGESTIONS_PLAN.md](PRICE_SUGGESTIONS_PLAN.md) | How the customer price guide works (built 22 Dec). |
| [OWNER_CHECKLIST.md](OWNER_CHECKLIST.md) | Older owner checklist (4 Dec); `YOUR_LAUNCH_STEPS.md` is newer. |

## Reference: check against the code before relying on it
| Doc | What it is for |
|---|---|
| [DATA.md](DATA.md) | Event history and the de-identified training dataset (27 Nov). |
| [REQUEST_FLOWS.md](REQUEST_FLOWS.md) | Per-service request forms (29 Nov). |
| [api.md](api.md) | API overview (13 Nov); routes may have moved on. |
| [MAPPING.md](MAPPING.md) | Maps, address search and routes (11 Nov). |
| [DRIVER_GO.md](DRIVER_GO.md) | Driver Go (12 Nov). The feature is switched off for launch. |
| [DECISIONS.md](DECISIONS.md) | Architecture decision records (3 Dec): why things were built this way. |

## History (finished plans and old reports; don't use for current behaviour)
`AUDIT.md` (16 Nov), `PHASE1_BACKLOG.md`, `UNTANGLE.md`, `SCREEN_REFINEMENT_BACKLOG.md`,
`HOME_ADS_SKILLS_PLAN.md` (11–16 Nov), `ui-redesign-plan.md`, `weyro-features-overview.html`,
`architecture-and-audit.html` (Oct), and everything in `archive/`.

## Outside this repo
- `~/work/weyro-audit/`: security, lifecycle and code audits, plans and their ledgers.
- `~/work/weyro-web/`: the website and the policy pages (privacy, terms, refunds, delete account).
