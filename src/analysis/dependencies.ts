/** Vulnérabilités des dépendances, uniquement via des outils reconnus présents sur le runner. */
import * as fs from 'fs';
import * as path from 'path';
import { Finding } from '../reporting/report';
import { exec } from '../testing/runner';

const SEV: Record<string, Finding['severity']> = { critical: 'critical', high: 'high', moderate: 'medium', low: 'low', info: 'info' };

export async function auditDependencies(root: string): Promise<{ findings: Finding[]; notes: string[] }> {
    const findings: Finding[] = [], notes: string[] = [];
    if (fs.existsSync(path.join(root, 'package-lock.json'))) {
        const r = await exec('npm audit --json --package-lock-only --ignore-scripts', root, 120_000);
        try {
            const report = JSON.parse(r.stdout);
            if (!report.vulnerabilities) { throw new Error('no result'); }
            for (const [name, v] of Object.entries<any>(report.vulnerabilities).slice(0, 50)) {
                findings.push({ severity: SEV[v.severity] ?? 'info', path: 'package-lock.json', line: 0, title: `Vulnerable dependency: ${name}`,
                    explanation: `npm audit: ${v.severity}${v.fixAvailable ? ', fix available' : ''}.`, category: 'dependency' });
            }
        } catch { notes.push('npm audit could not run: JavaScript dependencies were NOT checked.'); }
    }
    if (fs.existsSync(path.join(root, 'requirements.txt'))) {
        const r = await exec('pip-audit -r requirements.txt -f json --disable-pip --no-deps', root, 120_000);
        try {
            for (const dep of JSON.parse(r.stdout).dependencies) {
                for (const v of dep.vulns ?? []) {
                    findings.push({ severity: 'high', path: 'requirements.txt', line: 0, title: `Vulnerable dependency: ${dep.name} ${dep.version}`,
                        explanation: `${v.id}${v.fix_versions?.length ? `, fixed in ${v.fix_versions.join(', ')}` : ''}.`, category: 'dependency' });
                }
            }
        } catch { notes.push('pip-audit is not available or failed: Python dependencies were NOT checked (install pip-audit in a previous step).'); }
    }
    return { findings, notes };
}
