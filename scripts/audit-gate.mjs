#!/usr/bin/env node
// M23: CI fails on any high or critical npm advisory, except the ones listed here, which are known,
// tracked, and only fixable by a major upgrade. Each entry must say why and when it goes away.
import { execSync } from 'node:child_process';

const KNOWN = {
  // Prisma 6's own CLI/config dependencies; fixed only by the Prisma 7 upgrade (docs/LAUNCH_TODO.md).
  prisma: 'Prisma 7 upgrade',
  '@prisma/config': 'Prisma 7 upgrade',
  'deepmerge-ts': 'Prisma 7 upgrade',
  effect: 'Prisma 7 upgrade',
};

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
  ([name, v]) => ['high', 'critical'].includes(v.severity) && !Object.hasOwn(KNOWN, name),
);
const known = Object.keys(vulns).filter(
  (name) => Object.hasOwn(KNOWN, name) && ['high', 'critical'].includes(vulns[name].severity),
);
if (known.length) console.log(`Allowed (tracked): ${known.join(', ')}`);
if (blocking.length) {
  for (const [name, v] of blocking) console.error(`BLOCKED ${v.severity}: ${name}`);
  console.error('Fix these (npm audit) or, if only a major upgrade fixes them, add them to KNOWN with a reason.');
  process.exit(1);
}
console.log('Audit gate passed: no untracked high/critical advisories.');
