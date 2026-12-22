#!/usr/bin/env node
// M23: CI fails on any high or critical npm advisory, except the ones listed here, which are known,
// tracked, and only fixable by a major upgrade. Each entry must say why and when it goes away.
import { execSync } from 'node:child_process';

// Known advisories, by ID. Each is allowed only in the package that has it (`in`), and only when that
// package is reached directly through the listed dependents (`via`). A new advisory (even on the same
// package), or a new package pulling the vulnerable one in (say, into the API), still blocks.
// Each entry says when it goes away.
const KNOWN = {
  'GHSA-ggr8-5vv4-36mx': { in: 'deepmerge-ts', via: ['@prisma/config'], until: 'Prisma 7 upgrade (docs/LAUNCH_TODO.md)' },
  'GHSA-7589-6fvf-x4pw': { in: 'effect', via: ['@prisma/config'], until: 'Prisma 7 upgrade (docs/LAUNCH_TODO.md)' },
  // 2026-12-22: Expo's build tools (xcode -> simple-plist) parse our own iOS plist files; not in the
  // app bundle or the API. The fixed plist 5 is ESM-only, so it can't be forced under simple-plist.
  'GHSA-rwwr-mcmf-whxp': { in: 'plist', via: ['simple-plist'], until: 'next Expo SDK upgrade' },
  // 2026-12-22: jsdom 26 under jest-expo, the app's unit-test environment only. Fixed in parse5 8.1.1,
  // which needs jsdom 27+.
  'GHSA-wp8c-jm64-5g84': { in: 'parse5', via: ['jsdom', '@types/jsdom'], until: 'jest-expo on jsdom 27+' },
};

const SERIOUS = ['high', 'critical'];
const advisoryId = (advisory) => String(advisory.url ?? '').split('/').pop();

/**
 * True when every high/critical cause behind `name` is a KNOWN advisory, reached only through its
 * listed dependents. Causes below high are ignored, as everywhere in this gate. A reference with no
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
      const entries = Object.values(known).filter((k) => k.in === cause);
      if (!entries.every((k) => k.via.includes(name))) return false;
      return isCovered(vulns, known, cause, [...path, name]);
    })
  );
}

// Self-check of the rule on a small tree, every run, so a wrong edit fails CI instead of passing.
{
  const adv = (id, severity = 'high') => ({ url: `https://github.com/advisories/${id}`, severity });
  const H = 'high';
  const known = {
    'GHSA-k': { in: 'leaf', via: ['mid', 'mid2'] },
    'GHSA-k2': { in: 'leaf2', via: ['p2'] },
  };
  const t = {
    leaf: { severity: H, via: [adv('GHSA-k')] },
    mid: { severity: H, via: ['leaf'] },
    mid2: { severity: H, via: ['leaf'] },
    diamond: { severity: H, via: ['mid', 'mid2'] },
    stranger: { severity: H, via: ['leaf'] }, // pulls the known package in, but isn't a listed dependent
    leaf2: { severity: H, via: [adv('GHSA-k2'), adv('GHSA-new')] }, // known package, new advisory
    p2: { severity: H, via: ['leaf2'] },
    other: { severity: H, via: [adv('GHSA-other')] },
    mixed: { severity: H, via: ['mid', 'other'] },
    own: { severity: H, via: ['mid', adv('GHSA-own', 'critical')] },
    mod: { severity: 'moderate', via: [adv('GHSA-mod', 'moderate')] },
    withModerate: { severity: H, via: ['mid', 'mod'] },
    missing: { severity: H, via: ['mid', 'ghost'] },
    loopA: { severity: H, via: ['loopB', 'mid'] },
    loopB: { severity: H, via: ['loopA'] },
  };
  const expected = {
    leaf: true, mid: true, diamond: true, withModerate: true,
    stranger: false, leaf2: false, p2: false, other: false, mixed: false, own: false, missing: false, loopA: false,
  };
  for (const [n, want] of Object.entries(expected)) {
    if (isCovered(t, known, n) !== want) {
      console.error(`Audit gate script bug (self-check): "${n}" should be ${want ? 'allowed' : 'blocked'}.`);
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
