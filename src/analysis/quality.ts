/** Mesures locales et déterministes : secrets, duplication, taille, motifs dangereux. */
import { Finding } from '../reporting/report';
import { findSecrets } from '../security/secrets';
import { CODE, listFiles, readText } from './repo';

const RISKY: [RegExp, string, string][] = [
    [/\beval\s*\(/, 'Use of eval', 'Evaluating dynamic input allows code execution.'],
    [/\b(subprocess\.\w+|os\.system)\([^)]*shell\s*=\s*True|\bos\.system\s*\(/, 'Shell command execution', 'Check that no untrusted input reaches the shell.'],
    [/\.innerHTML\s*=(?!\s*['"`]{2})/, 'Assignment to innerHTML', 'Possible cross-site scripting if the value is not sanitized.'],
    [/\bverify\s*=\s*False|rejectUnauthorized\s*:\s*false/, 'TLS verification disabled', 'Connections can be intercepted.'],
    [/execute\(\s*f["']|execute\([^)]*["']\s*\+|query\([^)]*\$\{/, 'SQL built by string concatenation', 'Use parameterized queries.'],
    [/\bpickle\.loads?\(|yaml\.load\((?![^)]*Safe)/, 'Unsafe deserialization', 'Untrusted data can execute code.'],
];

export function scanRepository(root: string, what: { security: boolean; quality: boolean }): { findings: Finding[]; analyzed: string[] } {
    const findings: Finding[] = [], analyzed: string[] = [];
    const blocks = new Map<string, { path: string; line: number }>();
    const reported = new Set<string>();
    for (const file of listFiles(root)) {
        const text = readText(root, file);
        if (text === null) { continue; }
        analyzed.push(file);
        const lines = text.split('\n');
        const code = CODE.test(file), test = /(^|\/)(tests?|__tests__|fixtures)\/|[._](test|spec)\./.test(file);
        if (what.security) {
            for (const s of findSecrets(text)) {
                findings.push({ severity: test ? 'low' : 'critical', path: file, line: s.line, title: `Possible secret in repository (${s.kind})`,
                    explanation: 'Revoke it and move it to a secret store.', category: 'secret' });
            }
            if (code && !test) {
                lines.forEach((l, i) => {
                    for (const [re, title, explanation] of RISKY) {
                        if (re.test(l) && !/^\s*(\/\/|#|\*)/.test(l)) { findings.push({ severity: 'medium', path: file, line: i + 1, title, explanation, category: 'security' }); }
                    }
                });
            }
        }
        if (what.quality && code) {
            if (lines.length > 600) {
                findings.push({ severity: 'low', path: file, line: 0, title: 'Very large file', explanation: `${lines.length} lines; consider splitting it.`, category: 'maintainability' });
            }
            const deep = lines.findIndex(l => /^( {24,}|\t{6,})\S/.test(l));
            if (deep >= 0) { findings.push({ severity: 'info', path: file, line: deep + 1, title: 'Deeply nested code', explanation: 'Consider extracting functions.', category: 'complexity' }); }
            // Blocs de 12 lignes significatives identiques.
            const sig = lines.map((l, i) => ({ t: l.trim(), i })).filter(x => x.t.length > 3 && !/^(import|from|\/\/|#|\*|[})\]];?$)/.test(x.t));
            for (let i = 0; i + 12 <= sig.length; i++) {
                const key = sig.slice(i, i + 12).map(x => x.t).join('\n');
                const first = blocks.get(key);
                if (!first) { blocks.set(key, { path: file, line: sig[i].i + 1 }); continue; }
                const pair = `${first.path}|${file}`;
                if ((first.path !== file || sig[i].i + 1 - first.line > 12) && !reported.has(pair)) {
                    reported.add(pair);
                    findings.push({ severity: 'low', path: file, line: sig[i].i + 1, title: 'Duplicated code',
                        explanation: `Same block as ${first.path}:${first.line}.`, category: 'duplication' });
                }
            }
        }
    }
    return { findings: findings.slice(0, 100), analyzed };
}
