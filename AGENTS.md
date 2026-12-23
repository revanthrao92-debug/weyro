This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

**Before any work, read `docs/SYSTEM_MAP.md`** (rules, decisions, open problems) and look code up in `graphify-out/` (see CLAUDE.md "Read first").

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## Always-On Project Skills & Rules

### 1. Ponytail (Default Senior Dev Mode)
- **Active on all tasks**: Solve problems with the smallest complete change; no over-engineering, unnecessary abstractions, extra dependencies, or speculative features.
- Build exactly what was asked using existing helpers, components, and platform features.
- Always conclude responses with what was skipped or omitted, and any key risks.

### 2. Graphify (Codebase Knowledge Graph)
- **Active for codebase understanding & architecture**: Maintain and consult knowledge graphs at `graphify-out/`.
- After modifying code files, keep the graph current (`graphify update .`).
- Use `graphify query` / wiki for exploring architectural dependencies and relationships across the app.

### 3. Untangle (stateful cleanup)
- Cleanup and refactors resume from `.untangle/checkpoint.json`; never rescan the
  whole repo or revisit files already audited and unchanged.
- Before scanning: `python3 "$HOME/.agents/skills/untangle/scripts/checkpoint.py" status --root .`
- Only the reported **changed / new** files are in scope. Recorded deletions and
  deferred (`leftAlone`) files stay untouched unless their hash changed or the
  user explicitly asks.
- After a green pass: `checkpoint.py save --root . --reason ... --gates ...` and
  commit the checkpoint with the cleanup.
