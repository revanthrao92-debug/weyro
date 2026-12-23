#!/usr/bin/env node
// M23: CI fails on any high or critical npm advisory, except the ones listed here, which are known,
// tracked, and only fixable by a major upgrade. Each entry must say why and when it goes away.
import { execSync } from 'node:child_process';

// Known advisories, by ID. Each is allowed only in the package that has it (`in`) and only along the
// path in `allow`: package -> the only packages allowed to depend on it directly. Pin the path as far as
// the parents are common (css-select is used widely, so domutils pins its grandparent too). A new
// advisory (even on the same package), or any other package on the path (say, in the API), still blocks.
// Each entry says when it goes away.
const KNOWN = {
  'GHSA-ggr8-5vv4-36mx': {
    in: 'deepmerge-ts',
    allow: { 'deepmerge-ts': ['@prisma/config'] },
    until: 'Prisma 7 upgrade (docs/LAUNCH_TODO.md)',
  },
  'GHSA-7589-6fvf-x4pw': {
    in: 'effect',
    allow: { effect: ['@prisma/config'] },
    until: 'Prisma 7 upgrade (docs/LAUNCH_TODO.md)',
  },
  // 2026-12-22: Expo's build tools (xcode -> simple-plist) parse our own iOS plist files; not in the
  // app bundle or the API. The fixed plist 5 is ESM-only, so it can't be forced under simple-plist.
  'GHSA-rwwr-mcmf-whxp': { in: 'plist', allow: { plist: ['simple-plist'] }, until: 'next Expo SDK upgrade' },
  // 2026-12-22: jsdom 26 under jest-expo, the app's unit-test environment only. Fixed in parse5 8.1.1,
  // which needs jsdom 27+.
  'GHSA-wp8c-jm64-5g84': {
    in: 'parse5',
    allow: { parse5: ['jsdom', '@types/jsdom'] },
    until: 'jest-expo on jsdom 27+',
  },
  // 2026-12-23: react-native-svg -> css-select 5 -> domutils 3 (CPU on huge nested documents). Only
  // reached when the app parses SVG/CSS text (SvgXml, SvgCss, SvgUri...), which Weyro never does and the
  // mobile lint forbids. No fixed version fits css-select 5. Goes when react-native-svg moves to 6+.
  'GHSA-42h4-gpjh-8xhf': {
    in: 'domutils',
    allow: { domutils: ['css-select'], 'css-select': ['react-native-svg'] },
    until: 'react-native-svg on css-select 6+',
  },
  // 2026-12-23: same domutils 3, its RSS/Atom feed helper getFeed() (css-select never calls it, and the app
  // never parses SVG text). Same path and end as the entry above.
  'GHSA-67qx-9g9r-35qr': {
    in: 'domutils',
    allow: { domutils: ['css-select'], 'css-select': ['react-native-svg'] },
    until: 'react-native-svg on css-select 6+',
  },
};

const SERIOUS = ['high', 'critical'];
const advisoryId = (advisory) => String(advisory.url ?? '').split('/').pop();

/**
 * True when every high/critical cause behind `name` is a KNOWN advisory, reached only along its
 * `allow` path. Causes below high are ignored, as everywhere in this gate. A reference with no
 * entry, or a dependency cycle, blocks (fail closed).
 */
function isCovered(vulns, known, name, path = []) {
  if (path.includes(name)) return false;
  const causes = (vulns[name]?.via ?? []).filter((cause) =>
    typeof cause === 'string'
      ? !vulns[cause] || SERIOUS.includes(vulns[cause].severity)
      : SERIOUS.includes(cause.severity),
  );
  return (
    causes.length > 0 &&
    causes.every((cause) => {
      if (typeof cause !== 'string') {
        const id = advisoryId(cause);
        // Object.hasOwn: an ID like "constructor" must not inherit its way into the allow-list.
        return Object.hasOwn(known, id) && known[id].in === name;
      }
      if (!vulns[cause]) return false;
      // Every known advisory that pins who may depend on `cause` must list `name`.
      const rules = Object.values(known).filter((k) => Object.hasOwn(k.allow, cause));
      if (!rules.every((k) => k.allow[cause].includes(name))) return false;
      return isCovered(vulns, known, cause, [...path, name]);
    })
  );
}

// Tested end to end with fake audit reports: apps/api/src/test/batch-c-audit-gate.spec.ts.

let report;
try {
  report = execSync('npm audit --json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch (error) {
  report = error.stdout; // npm audit exits non-zero when it finds anything
}
let parsed;
try {
  parsed = JSON.parse(report);
} catch {
  console.error('Audit gate FAILED: npm audit produced no parseable JSON report.');
  process.exit(1);
}
// Fail closed: an npm error document (ENOLOCK, registry failure) or any output without a
// vulnerabilities map means the audit did not run — that must never pass as "no advisories".
if (!parsed || typeof parsed !== 'object' || parsed.error || typeof parsed.vulnerabilities !== 'object' || parsed.vulnerabilities === null) {
  console.error('Audit gate FAILED: npm audit did not produce a vulnerability report.');
  process.exit(1);
}
const vulns = parsed.vulnerabilities;
const known = [];
const blocking = [];
for (const [name, v] of Object.entries(vulns)) {
  if (SERIOUS.includes(v.severity)) (isCovered(vulns, KNOWN, name) ? known : blocking).push([name, v]);
}
if (known.length) console.log(`Allowed (tracked): ${known.map(([name]) => name).join(', ')}`);
if (blocking.length) {
  for (const [name, v] of blocking) console.error(`BLOCKED ${v.severity}: ${name}`);
  console.error('Fix these (npm audit) or, if only a major upgrade fixes them, add the advisory ID to KNOWN with a reason.');
  process.exit(1);
}
console.log('Audit gate passed: no untracked high/critical advisories.');
