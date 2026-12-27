/** Rapport d'une exécution : résumé GitHub, fichier JSON, suivi Mindus Forge. */
import { Severity, SEVERITIES, Task } from '../config/inputs';
import { redact } from '../security/secrets';

export interface Finding { severity: Severity; path: string; line: number; title: string; explanation: string; suggestion?: string; category?: string; }
export interface TestResult { status: 'passed' | 'failed' | 'error' | 'not_run'; command: string; passed: number | null; failed: number | null; output: string; }
export type Outcome = 'completed' | 'completed_untested' | 'incomplete' | 'limit_reached' | 'tests_failed' | 'conflict' | 'publication_failed';
export interface Report {
    outcome?: Outcome;
    taskId: string; repository: string; task: Task; status: 'success' | 'partial' | 'failed' | 'skipped';
    summary: string; filesAnalyzed: string[]; filesModified: string[]; tests?: TestResult; findings: Finding[];
    recommendations: string[]; notes: string[]; prUrl?: string; model: string; requests: number; credits: number; tokens: number;
}

export const newReport = (taskId: string, repository: string, task: Task): Report => ({ taskId, repository, task, status: 'partial', summary: '',
    filesAnalyzed: [], filesModified: [], findings: [], recommendations: [], notes: [], model: '', requests: 0, credits: 0, tokens: 0 });

/** Texte produit à partir d'un contenu non fiable : pas d'images (exfiltration), pas de HTML, pas de mentions. */
export function sanitize(text: string, max = 6000): string {
    return redact(String(text ?? ''))
        .replace(/<!--[\s\S]*?(-->|$)/g, '')
        .replace(/!\[([^\]]*)\]\s*(\([^)]*\)|\[[^\]]*\])/g, '$1')
        .replace(/<(?=[A-Za-z/!])/g, '&lt;')
        .replace(/\[([^\]]*)\]\((?!https:\/\/(?:github\.com|docs\.github\.com)\/)[^)]*\)/g, '$1')
        .replace(/\bhttps?:\/\/(?!(?:docs\.)?github\.com\/)\S+/g, '`$&`')
        .replace(/@(?=[A-Za-z0-9])/g, '@\u200b')
        .slice(0, max);
}

export const bySeverity = (a: Finding, b: Finding) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity);
const ICON: Record<Severity, string> = { critical: '🟥', high: '🟧', medium: '🟨', low: '🟦', info: '⬜' };
const cell = (s: string) => sanitize(s, 200).replace(/[|\n]/g, ' ');

export function testLine(t?: TestResult): string {
    if (!t || t.status === 'not_run') { return 'not run'; }
    const counts = t.passed !== null || t.failed !== null ? ` (${t.passed ?? '?'} passed, ${t.failed ?? '?'} failed)` : '';
    return `${t.status}${counts} — \`${t.command.replace(/`/g, "'")}\``;
}

export function toMarkdown(r: Report): string {
    const list = (items: string[], max = 50) => items.slice(0, max).map(i => `- ${i}`).join('\n') + (items.length > max ? `\n- … ${items.length - max} more` : '');
    const parts = [`## Mindus Forge — ${r.task}: **${r.status}**${r.outcome ? ` (${r.outcome.replace(/_/g, ' ')})` : ''}`,
        `| | |\n|---|---|\n| Task id | \`${r.taskId}\` |\n| Repository | ${cell(r.repository)} |\n| Model | ${cell(r.model || '—')} |\n` +
        `| Files analyzed | ${r.filesAnalyzed.length} |\n| Files modified | ${r.filesModified.length} |\n| Tests | ${cell(testLine(r.tests))} |\n` +
        `| AI requests / credits | ${r.requests} / ${r.credits} |` + (r.prUrl ? `\n| Pull Request | ${r.prUrl} |` : ''),
        r.summary ? sanitize(r.summary, 8000) : ''];
    if (r.findings.length) {
        parts.push('### Findings\n\n| Severity | Location | Finding |\n|---|---|---|\n' + [...r.findings].sort(bySeverity).slice(0, 80).map(f =>
            `| ${ICON[f.severity]} ${f.severity} | ${f.path ? `\`${cell(f.path)}${f.line ? ':' + f.line : ''}\`` : '—'} | **${cell(f.title)}** ${cell(f.explanation)} |`).join('\n'));
    }
    if (r.filesModified.length) { parts.push('### Modified files\n\n' + list(r.filesModified.map(f => `\`${cell(f)}\``))); }
    if (r.recommendations.length) { parts.push('### Recommendations\n\n' + list(r.recommendations.map(x => sanitize(x, 500)))); }
    if (r.notes.length) { parts.push('### Notes\n\n' + list(r.notes.map(x => sanitize(x, 500)))); }
    if (r.tests && (r.tests.status === 'failed' || r.tests.status === 'error')) {
        parts.push('<details><summary>Test output (end)</summary>\n\n```text\n' + redact(r.tests.output.slice(-5000)).replace(/```/g, "'''") + '\n```\n\n</details>');
    }
    return parts.filter(Boolean).join('\n\n');
}

/** Données envoyées à la plateforme : ni code, ni sortie de tests. */
export function toRun(r: Report, runUrl?: string) {
    return {
        run_uid: r.taskId, repository: r.repository, task: r.task, status: r.status, run_url: runUrl, pr_url: r.prUrl, model: r.model,
        summary: sanitize((r.outcome ? `[${r.outcome.replace(/_/g, ' ')}] ` : '') + r.summary, 4000), requests: r.requests, credits_charged: r.credits, tokens: r.tokens,
        report: { files_analyzed: r.filesAnalyzed.slice(0, 300), files_modified: r.filesModified.slice(0, 100),
            tests: { executed: !!r.tests && r.tests.status !== 'not_run', passed: r.tests?.passed ?? 0, failed: r.tests?.failed ?? 0, command: r.tests?.command ?? '' },
            findings: r.findings.slice(0, 100).map(f => ({ severity: f.severity, path: f.path, line: f.line, title: sanitize(f.title, 200) })),
            recommendations: r.recommendations.slice(0, 30) },
    };
}
