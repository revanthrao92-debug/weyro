#!/usr/bin/env node
// M23: CI fails on any high or critical npm advisory, except the ones listed here, which are known,
// tracked, and only fixable by a major upgrade. Each entry must say why and when it goes away.
import { execSync } from 'node:child_process';

// List the package that HAS the advisory. Packages that are flagged only because they depend on a
// listed one pass automatically; any advisory of their own still blocks (see isCovered).
const KNOWN = {
  // Prisma 6's own CLI/config dependencies; fixed only by the Prisma 7 upgrade (docs/LAUNCH_TODO.md).
  prisma: 'Prisma 7 upgrade',
  '@prisma/config': 'Prisma 7 upgrade',
  'deepmerge-ts': 'Prisma 7 upgrade',
  effect: 'Prisma 7 upgrade',
  // GHSA-rwwr-mcmf-whxp (2026-12-22): Expo's build tools (xcode -> simple-plist) parse our own iOS
  // plist files; not in the app bundle or the API. The fixed plist 5 is ESM-only, so it can't be
  // forced under simple-plist. Goes with the next Expo SDK upgrade.
  plist: 'Expo SDK upgrade (build-time only)',
  // GHSA-wp8c-jm64-5g84 (2026-12-22): jsdom 26 under jest-expo, the app's unit-test environment only.
  // Fixed in parse5 8.1.1, which needs jsdom 27+. Goes when jest-expo moves to it.
  parse5: 'jest-expo on jsdom 27+ (test-only)',
};

const SERIOUS = ['high', 'critical'];

/**
 * True when every high/critical advisory behind `name` comes from a KNOWN package. Its own advisories
 * (objects in `via`) block; causes below high are ignored, as everywhere in this gate.
 */
function isCovered(vulns, known, name, path = []) {
  if (Object.hasOwn(known, name)) return true;
  if (path.includes(name)) return false; // a cycle proves nothing: fail closed
  const via = (vulns[name]?.via ?? []).filter((v) => SERIOUS.includes(typeof v === 'string' ? vulns[v]?.severity : v.severity));
  return via.length > 0 && via.every((v) => typeof v === 'string' && isCovered(vulns, known, v, [...path, name]));
}

// Self-check of the rule on a tiny tree, every run: a wrong edit fails CI instead of passing silently.
{
  const H = 'high';
  const t = {
    leaf: { severity: H, via: [{ title: 'known advisory', severity: H }] },
    mid: { severity: H, via: ['leaf'] },
    mid2: { severity: H, via: ['leaf'] },
    diamond: { severity: H, via: ['mid', 'mid2'] },
    other: { severity: H, via: [{ title: 'new advisory', severity: H }] },
    mixed: { severity: H, via: ['mid', 'other'] },
    own: { severity: H, via: ['leaf', { title: 'its own advisory', severity: 'critical' }] },
    mod: { severity: 'moderate', via: [{ title: 'moderate advisory', severity: 'moderate' }] },
    withModerate: { severity: H, via: ['mid', 'mod'] },
    loopA: { severity: H, via: ['loopB'] },
    loopB: { severity: H, via: ['loopA'] },
  };
  const ok = (n) => isCovered(t, { leaf: 'r' }, n);
  const expected = { leaf: true, mid: true, diamond: true, withModerate: true, other: false, mixed: false, own: false, loopA: false };
  for (const [n, want] of Object.entries(expected)) {
    if (ok(n) !== want) {
      console.error(`Audit gate FAILED: self-check (${n} should be ${want ? 'covered' : 'blocked'}).`);
      process.exit(1);
    }
  }
}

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
// Object.hasOwn: a dependency named after an Object.prototype property ("constructor")
// must not inherit its way into the allow-list.
const blocking = Object.entries(vulns).filter(
  ([name, v]) => SERIOUS.includes(v.severity) && !isCovered(vulns, KNOWN, name),
);
const known = Object.keys(vulns).filter(
  (name) => isCovered(vulns, KNOWN, name) && SERIOUS.includes(vulns[name].severity),
);
if (known.length) console.log(`Allowed (tracked): ${known.join(', ')}`);
if (blocking.length) {
  for (const [name, v] of blocking) console.error(`BLOCKED ${v.severity}: ${name}`);
  console.error('Fix these (npm audit) or, if only a major upgrade fixes them, add them to KNOWN with a reason.');
  process.exit(1);
}
console.log('Audit gate passed: no untracked high/critical advisories.');
