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
const vulns = JSON.parse(report).vulnerabilities ?? {};
const blocking = Object.entries(vulns).filter(
  ([name, v]) => ['high', 'critical'].includes(v.severity) && !(name in KNOWN),
);
const known = Object.keys(vulns).filter((name) => name in KNOWN && ['high', 'critical'].includes(vulns[name].severity));
if (known.length) console.log(`Allowed (tracked): ${known.join(', ')}`);
if (blocking.length) {
  for (const [name, v] of blocking) console.error(`BLOCKED ${v.severity}: ${name}`);
  console.error('Fix these (npm audit) or, if only a major upgrade fixes them, add them to KNOWN with a reason.');
  process.exit(1);
}
console.log('Audit gate passed: no untracked high/critical advisories.');
