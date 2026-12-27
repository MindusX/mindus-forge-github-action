/** Point d'entrée de l'Action. */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigError, Inputs, MODIFYING, readInputs, SEVERITIES } from './config/inputs';
import { Context, readContext, toPullRequest } from './github/events';
import { GitHub } from './github/client';
import { Mindus } from './mindus/client';
import { decide } from './security/guard';
import { registerSecret } from './security/secrets';
import { newReport, Report, sanitize, testLine, toMarkdown, toRun } from './reporting/report';
import { reviewPullRequest } from './review/review';
import { describe, overview, readText } from './analysis/repo';
import { scanRepository } from './analysis/quality';
import { auditDependencies } from './analysis/dependencies';
import { runTests } from './testing/runner';
import { runAgent } from './agent/agent';
import { parseJson, system, toFindings, untrusted } from './agent/protocol';
import { Workspace } from './modifications/workspace';
import { publishPullRequest, targetBranch } from './modifications/publish';
import { readCheckout } from './github/checkout';
import * as actions from './utils/actions';

const tempDir = () => process.env.RUNNER_TEMP || os.tmpdir();

/** Analyse du dépôt (sécurité, qualité, compréhension) : mesures locales puis synthèse de l'IA. */
async function analyzeRepository(inputs: Inputs, ctx: Context, root: string, mindus: Mindus, report: Report): Promise<void> {
    const want = { security: ctx.task === 'security' || ctx.task === 'analyze', quality: ctx.task === 'quality' || ctx.task === 'analyze' };
    if (ctx.task !== 'explain') {
        const scan = scanRepository(root, want);
        report.findings.push(...scan.findings);
        report.filesAnalyzed.push(...scan.analyzed);
        if (want.security) {
            const deps = await auditDependencies(root);
            report.findings.push(...deps.findings);
            report.notes.push(...deps.notes);
        }
    }
    const o = overview(root);
    const goals: Record<string, string> = {
        explain: 'Explain the architecture: components, how they interact, important files, tests and CI.',
        security: 'Look for security weaknesses, especially unsafe input handling.', quality: 'Assess maintainability and recommend architectural improvements.',
        analyze: 'Assess the health of the repository: architecture, security and maintainability.',
    };
    const sys = system(inputs, `${goals[ctx.task]} Use only the provided material. Reply with JSON only: ` +
        '{"summary":"markdown","findings":[{"path":"","line":0,"severity":"medium","title":"","explanation":""}],"recommendations":[""]}');
    let material = describe(o, Math.floor(mindus.inputChars(sys) / 2));
    for (const file of o.important) {
        const text = readText(root, file);
        const room = mindus.inputChars(sys) - material.length - 500;
        if (!text || room < 500) { continue; }
        material += `\n\n### ${file}\n${text.slice(0, Math.min(room, 4000))}`;
        if (!report.filesAnalyzed.includes(file)) { report.filesAnalyzed.push(file); }
    }
    const data = parseJson(await mindus.chat(sys, [{ role: 'user', content: (ctx.prompt ? `Focus: ${untrusted('request', ctx.prompt.slice(0, 1000))}\n` : '') + untrusted('repository', material) }]));
    if (!data) { report.status = 'partial'; report.summary = 'Local checks completed; the AI answer could not be read.'; return; }
    report.findings.push(...toFindings(data).filter(f => !f.path || o.files.includes(f.path)));
    report.recommendations.push(...(Array.isArray(data.recommendations) ? data.recommendations.map(String).slice(0, 20) : []));
    report.summary = String(data.summary ?? '').slice(0, 6000);
    report.status = 'success';
}

/** Exécute les tests ; l'IA explique les échecs ou propose les tests manquants. */
async function testTask(inputs: Inputs, root: string, mindus: Mindus, report: Report, deadline: number, connect: () => Promise<void>): Promise<void> {
    report.tests = await runTests(root, inputs.testCommand, Math.max(1000, deadline - Date.now()));
    const t = report.tests;
    report.summary = `Tests: ${testLine(t)}.`;
    report.status = t.status === 'passed' ? 'success' : t.status === 'not_run' ? 'partial' : 'failed';
    if (t.status === 'passed') { return; }
    if (t.status === 'not_run') { report.notes.push('No test was executed. Provide "test_command" if your tests were not detected.'); }
    try {
        await connect();
        const sys = system(inputs, t.status === 'not_run' ? 'No test suite was found. Suggest the most valuable tests to add, with short examples.'
            : 'Analyse the failing test output: probable root cause and a proposed correction.');
        const material = t.status === 'not_run' ? describe(overview(root), Math.floor(mindus.inputChars(sys) * 0.8)) : t.output.slice(-Math.floor(mindus.inputChars(sys) * 0.8));
        report.summary += '\n\n' + await mindus.chat(sys, [{ role: 'user', content: untrusted('test run', material) }]);
    } catch (e) { report.notes.push(`AI analysis unavailable: ${(e as Error).message}`); }
}

async function developmentTask(inputs: Inputs, ctx: Context, root: string, mindus: Mindus, github: GitHub | undefined, report: Report, deadline: number): Promise<string | undefined> {
    if (!ctx.prompt.trim()) { throw new ConfigError(`Task "${ctx.task}" needs the "prompt" input (or an issue / a comment).`); }
    const checkout = readCheckout(root);                                           // commit et branche AVANT le travail de l'agent
    const ws = new Workspace(root, { docsOnly: ctx.task === 'docs', allowSensitive: inputs.allowSensitive });
    const result = await runAgent(inputs, ctx.task, ctx.prompt, mindus, ws, deadline);
    const changes = ws.list();
    report.filesAnalyzed = [...new Set(result.reads)];
    report.filesModified = changes.map(c => c.path);
    report.tests = result.tests;
    if (inputs.runTests && changes.length && !report.tests) {                      // état final toujours revérifié
        report.tests = await runTests(root, inputs.testCommand, Math.max(1000, deadline - Date.now()));
    }
    if (changes.length && (!report.tests || report.tests.status === 'not_run')) { report.notes.push('The changes were NOT tested.'); }
    if (report.tests && report.tests.status !== 'passed' && report.tests.status !== 'not_run') { report.notes.push('Tests do not pass with these changes.'); }
    if (result.stopReason) { report.notes.push(`Task NOT completed: ${result.stopReason}`); }
    if (result.baseline) { report.notes.push(`Tests before the changes: ${testLine(result.baseline)}.`); }
    report.notes.push(...[...new Set(result.blocked)]);
    report.summary = result.summary || (changes.length ? 'Partial changes.' : 'No change was made.');
    // Un résultat n'est « réussi » que preuves à l'appui : modifications, tâche terminée, tests réussis.
    const tests = report.tests?.status;
    report.outcome = changes.length && tests === 'failed' ? 'tests_failed'
        : !result.completed || !changes.length || tests === 'error' ? (result.limited ? 'limit_reached' : 'incomplete')
        : tests === 'passed' ? 'completed' : 'completed_untested';
    report.status = report.outcome === 'completed' || (report.outcome === 'completed_untested' && ctx.task === 'docs') ? 'success'
        : report.outcome === 'tests_failed' ? 'failed' : 'partial';
    if (!changes.length) { return undefined; }

    const patchPath = path.join(tempDir(), `mindus-forge-${report.taskId}.patch`);
    fs.writeFileSync(patchPath, ws.patch());
    if (inputs.createPr && github) {
        const title = `Mindus Forge: ${sanitize(ctx.prompt.split('\n').find(l => l.trim())!.replace(/^Issue: /, ''), 60).replace(/\n/g, ' ')}`;
        const body = [`## Proposed by Mindus Forge GitHub Agent — review before merging`,
            report.outcome === 'completed' ? '' : `> ⚠️ **${report.outcome!.replace(/_/g, ' ')}** — check before merging.`,
            `### Plan\n${sanitize(result.plan || '—', 3000)}`, `### What changed and why\n${sanitize(report.summary, 5000)}`,
            `### Files\n${changes.map(c => `- \`${c.path}\``).join('\n')}`, `### Tests\n${testLine(report.tests)}`,
            report.notes.map(n => `- ${sanitize(n, 300)}`).join('\n'), ctx.issue ? `Related to #${ctx.issue}` : ''].filter(Boolean).join('\n\n');
        try {
            const base = targetBranch(ctx, checkout, inputs.targetBranch);
            const published = await publishPullRequest(github, ctx, checkout, base, changes, title, body,
                report.outcome !== 'completed' && report.outcome !== 'completed_untested');
            report.prUrl = published.url;
            report.notes.push(`Published on branch \`${published.branch}\`, Pull Request into \`${published.base}\`.`);
            if (published.merged.length) { report.notes.push(`Merged with changes made by others: ${published.merged.join(', ')}.`); }
            if (published.conflicts.length) {
                report.outcome = 'conflict'; report.status = 'partial';
                report.notes.push(`Merge conflict to resolve in the Pull Request: ${published.conflicts.join(', ')}.`);
            }
        } catch (e) {                                                              // le travail reste disponible dans le correctif
            report.outcome = 'publication_failed'; report.status = 'failed';
            report.notes.push(`Publication failed: ${(e as Error).message}`, 'The changes are available in the "patch_path" output.');
            actions.error((e as Error).message);
        }
    } else {
        report.notes.push('No Pull Request (create_pull_request: false). The patch is available in the "patch_path" output.');
    }
    return patchPath;
}

export async function run(env: NodeJS.ProcessEnv = process.env): Promise<number> {
    let inputs: Inputs, ctx: Context;
    try {
        inputs = readInputs(env);
        actions.mask(inputs.apiKey); actions.mask(inputs.githubToken);
        registerSecret(inputs.apiKey); registerSecret(inputs.githubToken);
        ctx = readContext(inputs, env);
    } catch (e) { actions.error((e as Error).message); return 1; }

    const report = newReport(`gh-${ctx.runId}-${ctx.runAttempt}-${ctx.task}`, ctx.repo, ctx.task);
    const root = env.GITHUB_WORKSPACE || process.cwd();
    const deadline = Date.now() + inputs.timeoutMinutes * 60_000;
    const github = inputs.githubToken ? new GitHub(inputs.githubToken, ctx.repo, env.GITHUB_API_URL) : undefined;
    const mindus = new Mindus(inputs.apiUrl, inputs.apiKey, { maxRequests: inputs.maxRequests, maxCredits: inputs.maxCredits, deadline });
    let patchPath: string | undefined, connected = false;

    const skip = (reason: string): number => {
        actions.info(`Skipped: ${reason}`);
        actions.setOutput('status', 'skipped');
        actions.stepSummary(`## Mindus Forge — skipped\n\n${reason}`);
        return 0;
    };
    const connect = async () => {
        if (!inputs.apiKey) { throw new ConfigError('Missing "mindus_api_key": add the MINDUS_API_KEY secret to the repository.'); }
        report.model = await mindus.selectModel(inputs.model);
        connected = true;
    };

    try {
        // 1. Décisions de sécurité, avant tout appel coûteux.
        let decision = decide(ctx, inputs);
        if (decision.skip) { return skip(decision.skip); }
        if (decision.needsPermission) {
            if (!github) { return skip('github_token is required to check permissions.'); }
            const permission = await github.permission(ctx.actor);
            if (!['admin', 'write', 'maintain'].includes(permission)) { return skip(`"${ctx.actor}" does not have write access to the repository.`); }
        }
        if (ctx.prNumberFromComment && github) {
            ctx.pr = toPullRequest(await github.pull(ctx.prNumberFromComment), ctx.repo);
            decision = decide(ctx, inputs);
            if (decision.skip) { return skip(decision.skip); }
            // Le dépôt extrait par un événement « issue_comment » n'est pas la branche de la PR.
            if (ctx.task !== 'code-review' && ctx.task !== 'security') { return skip('From a pull request comment, only code-review and security are supported.'); }
        }

        // 2. Exécution.
        const prReview = !!ctx.pr && (ctx.task === 'code-review' || ctx.task === 'security');
        if (!prReview) {
            if (ctx.task === 'code-review') { return skip('Code review needs a pull request.'); }
            if (!fs.existsSync(path.join(root, '.git'))) { throw new ConfigError('Repository not found: add actions/checkout before this action.'); }
        }
        if (prReview) {
            if (!github) { throw new ConfigError('"github_token" is required for the review.'); }
            await connect();
            await reviewPullRequest(inputs, ctx.pr!, github, mindus, report);
        } else if (ctx.task === 'tests') {
            await testTask(inputs, root, mindus, report, deadline, connect);
        } else {
            await connect();
            if (MODIFYING.includes(ctx.task)) { patchPath = await developmentTask(inputs, ctx, root, mindus, github, report, deadline); }
            else { await analyzeRepository(inputs, ctx, root, mindus, report); }
        }
    } catch (e) {
        report.status = 'failed';
        report.summary = [report.summary, `Error: ${(e as Error).message}`].filter(Boolean).join('\n\n');
        actions.error((e as Error).message);
    }

    // 3. Rapport, quel que soit le résultat.
    Object.assign(report, { requests: mindus.requests, credits: mindus.credits, tokens: mindus.tokens });
    const markdown = toMarkdown(report);
    const reportPath = path.join(tempDir(), `mindus-forge-${report.taskId}.json`);
    fs.writeFileSync(reportPath, JSON.stringify({ ...report, tests: report.tests && { ...report.tests, output: report.tests.output.slice(-20_000) } }, null, 2));
    let testsLog = '';
    if (report.tests?.output) {
        testsLog = path.join(tempDir(), `mindus-forge-${report.taskId}-tests.log`);
        fs.writeFileSync(testsLog, report.tests.output);
    }
    actions.stepSummary(inputs.outputFormat === 'json' ? '```json\n' + fs.readFileSync(reportPath, 'utf8').replace(/```/g, "'''") + '\n```' : markdown);
    if (ctx.issue && !ctx.pr && github && inputs.publishComments) {
        await github.upsertComment(ctx.issue, '<!-- mindus-forge:issue -->', markdown).catch(e => actions.warning((e as Error).message));
    }
    if (inputs.report && (connected || (inputs.apiKey && report.tests))) {
        try {
            if (!await mindus.saveRun(toRun(report, ctx.runUrl))) { actions.info('Run tracking is not available on this Mindus Forge server.'); }
        } catch (e) { actions.warning(`Report not sent to Mindus Forge: ${(e as Error).message}`); }
    }
    for (const [k, v] of Object.entries({ status: report.status, task: report.task, findings_count: String(report.findings.length),
        tests_status: report.tests?.status ?? 'not_run', outcome: report.outcome ?? '', tests_log_path: testsLog, pr_url: report.prUrl ?? '', report_path: reportPath, patch_path: patchPath ?? '' })) {
        actions.setOutput(k, v);
    }
    actions.info(`Status: ${report.status} · ${report.findings.length} finding(s) · ${report.requests} request(s) · ${report.credits} credit(s)`);
    if (report.status === 'failed') { return 1; }
    const threshold = inputs.failOn === 'none' ? -1 : SEVERITIES.indexOf(inputs.failOn);
    if (report.findings.some(f => SEVERITIES.indexOf(f.severity) <= threshold)) {
        actions.error(`Findings of severity "${inputs.failOn}" or higher.`);
        return 1;
    }
    return 0;
}

if (require.main === module) {
    run().then(code => { process.exitCode = code; }, e => { actions.error((e as Error).message); process.exitCode = 1; });
}
