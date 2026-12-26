/** Revue d'une Pull Request à partir de l'API GitHub uniquement (aucun code exécuté). */
import { createHash } from 'crypto';
import { Inputs } from '../config/inputs';
import { GitHub, PrFile } from '../github/client';
import { PullRequest } from '../github/events';
import { BudgetError, Mindus } from '../mindus/client';
import { parseJson, system, toFindings, untrusted } from '../agent/protocol';
import { bySeverity, Finding, Report, sanitize } from '../reporting/report';
import { findSecrets, isSensitivePath, redact } from '../security/secrets';
import { warning } from '../utils/actions';
import { parsePatch } from './diff';

const SKIPPED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|(^|\/)(dist|build|vendor|node_modules)\//;
const LEVEL = { basic: 'Report only bugs and security problems.', standard: 'Report bugs, security, performance and clear maintainability problems.',
    comprehensive: 'Report bugs, logic errors, security, performance, maintainability and missing tests.' };
const fingerprint = (f: Finding, text: string) => createHash('sha256').update(`${f.path}\n${f.title.toLowerCase().replace(/\W+/g, ' ')}\n${text.trim()}`).digest('hex').slice(0, 16);
export const SUMMARY_MARKER = '<!-- mindus-forge:summary -->';

export async function reviewPullRequest(inputs: Inputs, pr: PullRequest, github: GitHub, mindus: Mindus, report: Report): Promise<void> {
    const files = await github.pullFiles(pr.number);
    const lineText = new Map<string, Map<number, string>>();
    const blocks: { file: string; text: string }[] = [];
    const securityOnly = report.task === 'security';
    const prompt = system(inputs, `Review the pull request diff. ${securityOnly ? 'Report only security problems.' : LEVEL[inputs.reviewLevel]} ` +
        'Lines are numbered for the new file; "+" marks added lines. Comment only on numbered lines. Reply with JSON only: ' +
        '{"findings":[{"path":"","line":1,"severity":"critical|high|medium|low|info","category":"","title":"","explanation":"","suggestion":""}],"summary":""}. ' +
        'No findings is a valid answer: do not invent problems.');
    const budget = mindus.inputChars(prompt) - 400;

    for (const file of files as PrFile[]) {
        if (file.status === 'removed') { continue; }
        if (isSensitivePath(file.filename)) {
            report.findings.push({ severity: 'high', path: file.filename, line: 0, title: 'Sensitive file changed',
                explanation: 'This file may contain credentials. Its content was not read or sent to the AI.' });
            continue;
        }
        if (!file.patch || SKIPPED.test(file.filename)) { report.notes.push(`Not analyzed (binary, generated or too large): ${file.filename}`); continue; }
        const { lines, annotated } = parsePatch(file.patch);
        lineText.set(file.filename, new Map(lines.map(l => [l.n, l.text])));
        // Détection locale des secrets, sur les seules lignes ajoutées.
        for (const line of lines.filter(l => l.added)) {
            for (const s of findSecrets(line.text)) {
                report.findings.push({ severity: 'critical', path: file.filename, line: line.n, title: `Possible secret committed (${s.kind})`,
                    explanation: 'Remove it, revoke the credential and use a repository secret.', category: 'secret' });
            }
        }
        let text = `### ${file.filename}\n${redact(annotated)}`;
        // Contexte autour de la modification quand le fichier est petit.
        if (inputs.reviewLevel === 'comprehensive' && text.length < budget / 2) {
            const content = await github.fileContent(file.filename, pr.headSha);
            if (content && content.length < budget - text.length - 200) { text += `\n--- full file after change ---\n${redact(content)}`; }
        }
        if (text.length > budget) { text = text.slice(0, budget) + '\n… [truncated]'; report.notes.push(`Only partially analyzed: ${file.filename}`); }
        blocks.push({ file: file.filename, text });
    }

    const chunks: { files: string[]; text: string }[] = [];
    for (const b of blocks) {
        const last = chunks[chunks.length - 1];
        if (last && last.text.length + b.text.length < budget) { last.text += '\n\n' + b.text; last.files.push(b.file); }
        else { chunks.push({ files: [b.file], text: b.text }); }
    }
    let complete = true;
    const summaries: string[] = [];
    for (const [i, chunk] of chunks.entries()) {
        try {
            const data = parseJson(await mindus.chat(prompt, [{ role: 'user', content: untrusted('pull request diff', chunk.text) }]));
            if (!data) { complete = false; report.notes.push(`Unreadable AI answer for: ${chunk.files.join(', ')}`); continue; }
            report.filesAnalyzed.push(...chunk.files);
            if (data.summary) { summaries.push(String(data.summary).slice(0, 800)); }
            // La ligne doit exister dans le diff : sinon le constat reste sans numéro.
            for (const f of toFindings(data)) {
                if (!chunk.files.includes(f.path)) { continue; }
                if (!lineText.get(f.path)?.has(f.line)) { f.line = 0; }
                report.findings.push(f);
            }
        } catch (e) {
            complete = false;
            const rest = chunks.slice(i).flatMap(c => c.files);
            report.notes.push(`Review stopped: ${(e as Error).message} Not analyzed: ${rest.join(', ')}`);
            if (!(e instanceof BudgetError) && i === 0) { throw e; }
            break;
        }
    }

    const seen = new Set<string>();
    report.findings = report.findings.filter(f => { const k = `${f.path}:${f.line}:${f.title.toLowerCase()}`; return !seen.has(k) && !!seen.add(k); }).sort(bySeverity);
    report.status = complete && (chunks.length > 0 || files.length === 0 || report.findings.length > 0) ? 'success' : 'partial';
    if (!chunks.length) { report.notes.push('No analyzable text change.'); report.status = 'success'; }
    const counts = ['critical', 'high', 'medium', 'low', 'info'].map(s => [s, report.findings.filter(f => f.severity === s).length]).filter(([, n]) => n);
    report.summary = `${report.filesAnalyzed.length} file(s) reviewed, ${report.findings.length} finding(s)` +
        (counts.length ? ` (${counts.map(([s, n]) => `${n} ${s}`).join(', ')})` : '') + (complete ? '.' : ' — **review incomplete**.') +
        (summaries.length ? '\n\n' + summaries.join('\n') : '');

    if (inputs.publishComments) { await publish(github, pr, report, lineText); }
}

async function publish(github: GitHub, pr: PullRequest, report: Report, lineText: Map<string, Map<number, string>>): Promise<void> {
    const existing = (await github.reviewComments(pr.number)).map(c => c.body).join('\n');
    const comments = report.findings.filter(f => f.line).flatMap(f => {
        const fp = `<!-- mindus-forge:fp=${fingerprint(f, lineText.get(f.path)!.get(f.line)!)} -->`;
        if (existing.includes(fp)) { return []; }
        return [{ path: f.path, line: f.line, side: 'RIGHT', body: `${fp}\n**${f.severity.toUpperCase()} — ${sanitize(f.title, 200)}**\n\n${sanitize(f.explanation, 1500)}` +
            (f.suggestion ? `\n\n_Suggestion:_ ${sanitize(f.suggestion, 1500)}` : '') }];
    }).slice(0, 25);
    if (comments.length) {
        try {
            // Toujours « COMMENT » : l'agent n'approuve ni ne bloque une Pull Request à la place d'un humain.
            await github.call('POST', `/pulls/${pr.number}/reviews`, { commit_id: pr.headSha, event: 'COMMENT', body: 'Mindus Forge review', comments });
        } catch (e) {
            warning(`Inline comments rejected: ${(e as Error).message}`);
            report.notes.push('Inline comments could not be published; findings are listed in the summary.');
        }
    }
    const table = report.findings.slice(0, 60).map(f => `- **${f.severity}** \`${f.path}${f.line ? ':' + f.line : ''}\` — ${sanitize(f.title, 200)}`).join('\n');
    await github.upsertComment(pr.number, SUMMARY_MARKER, `### Mindus Forge — ${report.task}\n\n${sanitize(report.summary)}\n\n${table}\n\n` +
        `<sub>Commit ${pr.headSha.slice(0, 7)} · AI findings can be wrong: verify before acting.</sub>`);
}
