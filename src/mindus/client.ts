/** API Mindus Forge : clé, quotas et crédits sont ceux du compte. Aucune facturation parallèle. */
import { HttpError, request, sleep } from '../utils/http';
import { redact } from '../security/secrets';

export interface Model { id: string; is_free?: boolean; is_available?: boolean;
    api_limits?: { chat_enabled?: boolean; max_input_tokens?: number; max_output_tokens?: number; min_credits_per_request?: number }; }
export interface Message { role: 'user' | 'assistant'; content: string; }
export class BudgetError extends Error {}

const WAITABLE = ['RATE_LIMITED', 'MODEL_RATE_LIMITED', 'TOO_MANY_CONCURRENT_REQUESTS', 'SERVER_BUSY'];

export class Mindus {
    requests = 0; credits = 0; tokens = 0; model = '';
    private limits = { input: 6000, output: 1024 };

    constructor(private readonly url: string, private readonly key: string,
        private readonly budget: { maxRequests: number; maxCredits: number; deadline: number },
        private readonly wait: (ms: number) => Promise<void> = sleep) {}

    private async call(method: string, path: string, body?: unknown, timeoutMs = 90_000): Promise<any> {
        let res;
        res = await request(`${this.url}/api/v1${path}`, { method, body, timeoutMs, headers: {
            Authorization: `Bearer ${this.key}`, Accept: 'application/json', 'Content-Type': 'application/json',
            'User-Agent': 'mindus-forge-github-action' } });
        if (res.status >= 200 && res.status < 300 && res.data?.success) { return res.data.data; }
        const code = String(res.data?.code ?? '');
        const messages: Record<number, string> = { 401: 'Invalid or revoked Mindus Forge API key.', 402: 'Insufficient credits.',
            403: 'Access denied (key scopes, subscription or model).', 429: 'Request limit reached.' };
        throw new HttpError(res.status, `${messages[res.status] ?? `Mindus Forge : HTTP ${res.status}`} ${redact(String(res.data?.error ?? '')).slice(0, 300)}`.trim(),
            code, Number(res.headers.get('retry-after')) || 0);
    }

    /** Nouvelles tentatives : limites passagères et pannes. Jamais après un délai dépassé sur un POST (double débit possible). */
    private async retrying(method: string, path: string, body?: unknown): Promise<any> {
        for (let attempt = 0; ; attempt++) {
            try { return await this.call(method, path, body); }
            catch (e) {
                const err = e as HttpError;
                const limited = err.status === 429 && WAITABLE.includes(err.code);
                const down = [502, 503, 504].includes(err.status) || (err.code === 'NETWORK');
                const delay = err.retryAfter ? err.retryAfter * 1000 : 1000 * 2 ** attempt;
                // Quota par minute : plusieurs attentes successives sont normales.
                if (attempt >= (limited ? 8 : 3) || !(limited || down) || delay > 65_000 || Date.now() + delay >= this.budget.deadline) { throw e; }
                await this.wait(delay);
            }
        }
    }

    /** Choisit le modèle. « auto » ne sélectionne jamais un modèle payant. */
    async selectModel(wanted: string): Promise<string> {
        const data = await this.retrying('GET', '/models');
        const usable: Model[] = (data.models ?? []).filter((m: Model) => m.is_available !== false && m.api_limits?.chat_enabled !== false);
        const model = wanted === 'auto'
            ? usable.find(m => m.id === data.default_id && m.is_free) ?? usable.find(m => m.is_free)
            : usable.find(m => m.id === wanted);
        if (!model) {
            throw new Error(wanted === 'auto' ? 'No free model available: set "model" (uses credits).'
                : `Model "${wanted}" is not available. Available: ${usable.map(m => m.id).join(', ')}`);
        }
        this.model = model.id;
        this.limits = { input: model.api_limits?.max_input_tokens ?? 6000, output: Math.min(model.api_limits?.max_output_tokens ?? 1024, 2048) };
        return model.id;
    }

    /** Caractères utilisables dans les messages d'une requête (estimation prudente du serveur : 3 car./jeton). */
    inputChars(system: string): number { return Math.max(1500, Math.floor((this.limits.input - 300) * 2.9) - system.length); }

    async chat(system: string, messages: Message[]): Promise<string> {
        if (this.requests >= this.budget.maxRequests) { throw new BudgetError(`Budget reached: ${this.budget.maxRequests} requests (max_requests).`); }
        if (this.credits > 0 && this.credits >= this.budget.maxCredits) { throw new BudgetError(`Budget reached: ${this.credits} credits (max_credits).`); }
        if (Date.now() >= this.budget.deadline) { throw new BudgetError('Maximum duration reached (timeout_minutes).'); }
        this.requests++;
        const data = await this.retrying('POST', '/chat/completions', {
            system: system.slice(0, 4000), messages: messages.map(m => ({ role: m.role, content: redact(m.content) })),
            model: this.model || undefined, max_tokens: this.limits.output, temperature: 0.2 });
        this.credits += Number(data.billing?.credits_charged) || 0;
        this.tokens += Number(data.usage?.total_tokens) || 0;
        return String(data.content ?? '');
    }

    /** Suivi dans la plateforme. Retourne false si la fonction n'est pas déployée. */
    async saveRun(run: unknown): Promise<boolean> {
        try { await this.call('POST', '/github-agent/runs', run, 15_000); return true; }
        catch (e) { if ((e as HttpError).status === 404 || (e as HttpError).status === 405) { return false; } throw e; }
    }
}
