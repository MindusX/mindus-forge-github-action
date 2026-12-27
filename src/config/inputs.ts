/** Entrées de l'Action (variables INPUT_*), validées. */

export const TASKS = ['code-review', 'security', 'quality', 'tests', 'bug-fix', 'develop', 'docs', 'explain', 'analyze'] as const;
export type Task = typeof TASKS[number];
export const MODIFYING: Task[] = ['bug-fix', 'develop', 'docs'];
export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type Severity = typeof SEVERITIES[number];

export class ConfigError extends Error {}

export interface Inputs {
    apiKey: string; githubToken: string; apiUrl: string; task: Task | 'auto'; prompt: string; model: string;
    reviewLevel: 'basic' | 'standard' | 'comprehensive'; language: string; instructions: string;
    maxIterations: number; maxRequests: number; maxCredits: number; timeoutMinutes: number;
    runTests: boolean; testCommand: string; targetBranch: string; createPr: boolean; allowSensitive: boolean; allowForkReview: boolean;
    publishComments: boolean; report: boolean; failOn: Severity | 'none'; outputFormat: 'markdown' | 'json';
}

export function readInputs(env: NodeJS.ProcessEnv = process.env): Inputs {
    const raw = (name: string, fallback = '') => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim() || fallback;
    const choice = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => {
        const v = raw(name, fallback) as T;
        if (!allowed.includes(v)) { throw new ConfigError(`Invalid input "${name}": "${v}". Allowed: ${allowed.join(', ')}.`); }
        return v;
    };
    const int = (name: string, fallback: number, min: number, max: number) => {
        const v = Number(raw(name, String(fallback)));
        if (!Number.isInteger(v) || v < min || v > max) { throw new ConfigError(`Input "${name}": expected an integer between ${min} and ${max}.`); }
        return v;
    };
    const bool = (name: string, fallback: boolean) => choice(name, ['true', 'false'] as const, fallback ? 'true' : 'false') === 'true';

    const apiUrl = raw('mindus_api_url', 'https://forge.indpns.com').replace(/\/+$/, '');
    let url: URL;
    try { url = new URL(apiUrl); } catch { throw new ConfigError('"mindus_api_url" is not a URL.'); }
    if (url.username || url.password || (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname))) {
        throw new ConfigError('"mindus_api_url" must use HTTPS, without credentials.');
    }
    const prompt = raw('prompt'), instructions = raw('custom_instructions');
    if (prompt.length > 8000 || instructions.length > 2000) { throw new ConfigError('"prompt" (8000) or "custom_instructions" (2000) is too long.'); }
    return {
        apiKey: raw('mindus_api_key'), githubToken: raw('github_token'), apiUrl, prompt, instructions,
        task: choice('task', ['auto', ...TASKS] as const, 'auto'),
        model: raw('model', 'auto'),
        reviewLevel: choice('review_level', ['basic', 'standard', 'comprehensive'] as const, 'standard'),
        language: raw('language', 'en').slice(0, 30),
        maxIterations: int('max_iterations', 20, 1, 60), maxRequests: int('max_requests', 25, 1, 100),
        maxCredits: int('max_credits', 20, 0, 100000), timeoutMinutes: int('timeout_minutes', 20, 1, 60),
        runTests: bool('run_tests', false), testCommand: raw('test_command'), targetBranch: raw('target_branch'), createPr: bool('create_pull_request', false),
        allowSensitive: bool('allow_sensitive_changes', false), allowForkReview: bool('allow_fork_review', false),
        publishComments: bool('publish_comments', true), report: bool('report_to_mindus', true),
        failOn: choice('fail_on_severity', ['none', ...SEVERITIES] as const, 'none'),
        outputFormat: choice('output_format', ['markdown', 'json'] as const, 'markdown'),
    };
}
