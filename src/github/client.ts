/** API REST GitHub (sous-ensemble utilisé). */
import { HttpError, request, sleep } from '../utils/http';

export interface PrFile { filename: string; status: string; patch?: string; additions: number; deletions: number; }

export class GitHub {
    constructor(private readonly token: string, private readonly repo: string,
        private readonly base = process.env.GITHUB_API_URL || 'https://api.github.com') {}

    async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            let res;
            try {
                res = await request(`${this.base}/repos/${this.repo}${path}`, { method, body, timeoutMs: 30_000, headers: {
                    Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
                    'User-Agent': 'mindus-forge-github-action', 'Content-Type': 'application/json' } });
            } catch (e) {
                if (method === 'GET' && attempt < 2) { await sleep(500 * (attempt + 1)); continue; }
                throw e;
            }
            if (res.status < 300) { return res.data as T; }
            if (method === 'GET' && res.status >= 500 && attempt < 2) { await sleep(500 * (attempt + 1)); continue; }
            const hint = res.status === 403 || res.status === 404 ? ' (check the "permissions" block of the workflow)' : '';
            throw new HttpError(res.status, `GitHub ${method} ${path.split('?')[0]} : HTTP ${res.status} ${res.data?.message ?? ''}${hint}`);
        }
    }

    private async paginate<T>(path: string, maxPages = 3): Promise<T[]> {
        const all: T[] = [];
        for (let page = 1; page <= maxPages; page++) {
            const items = await this.call<T[]>('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
            all.push(...items);
            if (items.length < 100) { break; }
        }
        return all;
    }

    pull(n: number) { return this.call('GET', `/pulls/${n}`); }
    pullFiles(n: number) { return this.paginate<PrFile>(`/pulls/${n}/files`); }
    reviewComments(n: number) { return this.paginate<{ body: string }>(`/pulls/${n}/comments`, 5); }
    issueComments(n: number) { return this.paginate<{ id: number; body: string; user?: { type?: string } }>(`/issues/${n}/comments`, 5); }

    async permission(user: string): Promise<string> {
        try { return (await this.call('GET', `/collaborators/${encodeURIComponent(user)}/permission`)).permission; }
        catch (e) { if ((e as HttpError).status === 404) { return 'none'; } throw e; }
    }

    async fileContent(path: string, ref: string): Promise<string | null> {
        try {
            const r = await this.call('GET', `/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`);
            if (!r || Array.isArray(r)) { return null; }
            if (r.encoding === 'base64') { return Buffer.from(r.content, 'base64').toString('utf8'); }
            // Au-delà de 1 Mo, l'API « contents » ne renvoie pas le contenu : lecture du blob.
            return r.sha ? Buffer.from((await this.call('GET', `/git/blobs/${r.sha}`)).content, 'base64').toString('utf8') : null;
        } catch (e) { if ((e as HttpError).status === 404) { return null; } throw e; }
    }

    /** Commentaire unique par marqueur : mis à jour au lieu d'être répété. */
    async upsertComment(n: number, marker: string, body: string): Promise<void> {
        const existing = (await this.issueComments(n)).find(c => c.body?.startsWith(marker) && c.user?.type === 'Bot');
        const full = `${marker}\n${body}`.slice(0, 65_000);
        if (existing) { await this.call('PATCH', `/issues/comments/${existing.id}`, { body: full }); }
        else { await this.call('POST', `/issues/${n}/comments`, { body: full }); }
    }
}
