import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Audits #46/#47: the dependency audit gate must fail closed when npm audit cannot run,
 * and its allow-list must not match inherited Object.prototype properties. Since 2026-12-22 the
 * allow-list is keyed by advisory ID and only through listed dependents.
 */
const SCRIPT = path.resolve(__dirname, '../../../..', 'scripts/audit-gate.mjs');

function runGate(auditJson: string, npmExit: number): { status: number; output: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-gate-'));
  const fixture = path.join(dir, 'report.json');
  fs.writeFileSync(fixture, auditJson);
  fs.writeFileSync(path.join(dir, 'npm'), `#!/bin/sh\ncat "${fixture}"\nexit ${npmExit}\n`, { mode: 0o755 });
  try {
    const stdout = execFileSync('node', [SCRIPT], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, output: stdout };
  } catch (e: any) {
    return { status: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const report = (vulnerabilities: unknown) =>
  JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities,
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } },
  });

describe('scripts/audit-gate.mjs (audit #46, #47)', () => {
  it('passes on a clean report', () => {
    expect(runGate(report({}), 0).status).toBe(0);
  });

  it('blocks an untracked high advisory', () => {
    const run = runGate(report({ 'left-pad': { severity: 'high' } }), 1);
    expect(run.status).toBe(1);
    expect(run.output).toMatch(/BLOCKED/);
  });

  // KNOWN is keyed by advisory ID; plist's GHSA-rwwr-mcmf-whxp may reach us only through simple-plist.
  const adv = (id: string, severity = 'high') => ({ url: `https://github.com/advisories/${id}`, severity });
  const plistChain = {
    plist: { severity: 'high', via: [adv('GHSA-rwwr-mcmf-whxp')] },
    'simple-plist': { severity: 'high', via: ['plist'] },
    xcode: { severity: 'high', via: ['simple-plist'] },
  };
  const blocked = (vulns: unknown, name: string) => {
    const run = runGate(report(vulns), 1);
    expect(run.status).toBe(1);
    expect(run.output).toMatch(new RegExp(`BLOCKED high: ${name}\\b`));
  };

  it('allows a tracked advisory and the packages that reach it only through its listed dependents', () => {
    const run = runGate(report(plistChain), 1);
    expect(run.status).toBe(0);
    expect(run.output).toMatch(/Allowed \(tracked\): plist, simple-plist, xcode/);
  });

  it('blocks a new advisory on a tracked package', () => {
    blocked({ ...plistChain, plist: { severity: 'high', via: [adv('GHSA-rwwr-mcmf-whxp'), adv('GHSA-zzzz-zzzz-zzzz')] } }, 'plist');
  });

  it('blocks a package that pulls a tracked one in without being a listed dependent', () => {
    blocked({ parse5: { severity: 'high', via: [adv('GHSA-wp8c-jm64-5g84')] }, cheerio: { severity: 'high', via: ['parse5'] } }, 'cheerio');
  });

  it('blocks a dependent that has an advisory of its own', () => {
    blocked({ ...plistChain, xcode: { severity: 'high', via: ['simple-plist', adv('GHSA-own0-own0-own0', 'critical')] } }, 'xcode');
  });

  it('ignores causes below high, as the rest of the gate does', () => {
    const run = runGate(report({
      ...plistChain,
      expo: { severity: 'high', via: ['xcode', 'fingerprint'] },
      fingerprint: { severity: 'moderate', via: [adv('GHSA-mod0-mod0-mod0', 'moderate')] },
    }), 1);
    expect(run.status).toBe(0);
  });

  it('fails closed on a reference with no entry, and on a dependency cycle', () => {
    blocked({ ...plistChain, expo: { severity: 'high', via: ['xcode', 'ghost'] } }, 'expo');
    blocked({ ...plistChain, a: { severity: 'high', via: ['b', 'xcode'] }, b: { severity: 'high', via: ['a'] } }, 'a');
  });

  // domutils (GHSA-42h4-gpjh-8xhf) is allowed only on the whole path react-native-svg -> css-select -> domutils.
  const svgChain = {
    domutils: { severity: 'high', via: [adv('GHSA-42h4-gpjh-8xhf')] },
    'css-select': { severity: 'high', via: ['domutils'] },
    'react-native-svg': { severity: 'moderate', via: ['css-select'] },
  };

  it('allows the tracked domutils advisory on its known path (react-native-svg)', () => {
    expect(runGate(report(svgChain), 1).status).toBe(0);
  });

  it('blocks any other package that reaches css-select (the parent is common, so the whole path is pinned)', () => {
    blocked({ ...svgChain, cheerio: { severity: 'high', via: ['css-select'] } }, 'cheerio');
  });

  it('#47 an advisory ID named after an Object.prototype property is not on the allow-list', () => {
    blocked({ plist: { severity: 'high', via: [adv('constructor')] } }, 'plist');
  });

  it('#47 blocks a high advisory for a package named after an Object.prototype property', () => {
    const run = runGate(report({ constructor: { severity: 'high' } }), 1);
    expect(run.status).toBe(1);
    expect(run.output).toMatch(/BLOCKED.*constructor/);
  });

  it('#46 fails closed when npm audit returns an error document', () => {
    const run = runGate(JSON.stringify({ error: { code: 'ENOLOCK', summary: 'no lockfile' } }), 1);
    expect(run.status).toBe(1);
  });

  it('#46 fails closed when npm audit output has no vulnerabilities key', () => {
    expect(runGate(JSON.stringify({ unexpected: true }), 1).status).toBe(1);
  });

  it('#46 fails closed when npm audit output is not JSON at all', () => {
    expect(runGate('npm ERR! network timeout', 1).status).toBe(1);
  });
});
