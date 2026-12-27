/** Traduit l'événement GitHub en une tâche. Le contenu (titres, commentaires) reste une donnée non fiable. */
import * as fs from 'fs';
import { ConfigError, Inputs, Task, TASKS } from '../config/inputs';

export interface PullRequest { number: number; headSha: string; headRef: string; baseRef: string; isFork: boolean; }
export interface Context {
    event: string; repo: string; task: Task; prompt: string; pr?: PullRequest; issue?: number; prNumberFromComment?: number;
    actor: string; senderIsBot: boolean; headMessage: string; ref: string; refName: string; defaultBranch: string;
    runId: string; runAttempt: string; runUrl?: string; ignored?: string;
}

const COMMAND = /^\/mindus(?:[ \t]+([a-z-]+))?[ \t]*([\s\S]*)$/;

export function toPullRequest(pr: any, repo: string): PullRequest {
    return { number: pr.number, headSha: pr.head.sha, headRef: pr.head.ref, baseRef: pr.base.ref,
        isFork: pr.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase() };
}

export function readContext(inputs: Inputs, env: NodeJS.ProcessEnv = process.env): Context {
    const event = env.GITHUB_EVENT_NAME ?? '';
    const repo = env.GITHUB_REPOSITORY ?? '';
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { throw new ConfigError('GITHUB_REPOSITORY absent ou invalide.'); }
    let payload: any = {};
    if (env.GITHUB_EVENT_PATH) { payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); }
    const runId = env.GITHUB_RUN_ID ?? '0';
    const ctx: Context = {
        event, repo, task: 'code-review', prompt: inputs.prompt, actor: payload.sender?.login ?? env.GITHUB_ACTOR ?? '',
        senderIsBot: payload.sender?.type === 'Bot', headMessage: payload.head_commit?.message ?? '',
        ref: env.GITHUB_REF ?? '', refName: env.GITHUB_REF_NAME ?? '', defaultBranch: payload.repository?.default_branch ?? 'main',
        runId, runAttempt: env.GITHUB_RUN_ATTEMPT ?? '1',
        runUrl: env.GITHUB_SERVER_URL === 'https://github.com' ? `https://github.com/${repo}/actions/runs/${runId}` : undefined,
    };
    let auto: Task | undefined;
    if (event === 'pull_request' || event === 'pull_request_target') {
        ctx.pr = toPullRequest(payload.pull_request, repo);
        auto = 'code-review';
    } else if (event === 'push') {
        auto = 'tests';
        if (payload.deleted) { ctx.ignored = 'Branch deletion.'; }
    } else if (event === 'schedule') {
        auto = 'analyze';
    } else if (event === 'issue_comment') {
        const match = COMMAND.exec(String(payload.comment?.body ?? '').trim());
        if (payload.action !== 'created' || !match) {
            ctx.ignored = 'Comment without a /mindus command.';
        } else {
            const word = match[1] as Task | 'review' | 'fix' | undefined;
            const named = word === 'review' ? 'code-review' : word === 'fix' ? 'bug-fix' : word;
            const known = TASKS.find(t => t === named);
            ctx.issue = payload.issue.number;
            if (payload.issue.pull_request) { ctx.prNumberFromComment = payload.issue.number; }
            auto = known ?? (payload.issue.pull_request ? 'code-review' : 'develop');
            ctx.prompt = [known || !word ? match[2] : `${word} ${match[2]}`, inputs.prompt].filter(Boolean).join('\n').slice(0, 8000)
                || (payload.issue.pull_request ? '' : `${payload.issue.title}\n\n${payload.issue.body ?? ''}`.slice(0, 8000));
        }
    } else if (event === 'issues') {
        if (payload.action !== 'labeled' || payload.label?.name !== 'mindus-agent') {
            ctx.ignored = 'Issue event without the "mindus-agent" label being added.';
        } else {
            ctx.issue = payload.issue.number;
            auto = payload.issue.labels?.some((l: any) => l.name === 'bug') ? 'bug-fix' : 'develop';
            ctx.prompt = `${inputs.prompt}\nIssue: ${payload.issue.title}\n\n${payload.issue.body ?? ''}`.trim().slice(0, 8000);
        }
    } else if (event !== 'workflow_dispatch') {
        ctx.ignored = `Unsupported event: ${event || '(unknown)'}.`;
    }
    const task = inputs.task === 'auto' ? auto : inputs.task;
    if (!task && !ctx.ignored) { throw new ConfigError('Set the "task" input for this event.'); }
    ctx.task = task ?? 'code-review';
    return ctx;
}
