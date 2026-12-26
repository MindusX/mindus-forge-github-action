/** Branche dédiée, commit et Pull Request par l'API Git de GitHub (aucun jeton dans la configuration git du runner). */
import { GitHub } from '../github/client';
import { Context } from '../github/events';
import { HttpError } from '../utils/http';
import { Change } from './workspace';

export async function publishPullRequest(github: GitHub, ctx: Context, changes: Change[], title: string, body: string): Promise<string> {
    const base = ctx.pr ? ctx.pr.headRef : ctx.event === 'issue_comment' || ctx.event === 'issues' ? ctx.defaultBranch : ctx.refName || ctx.defaultBranch;
    const branch = ctx.issue ? `mindus-forge/issue-${ctx.issue}` : `mindus-forge/${ctx.task}-${ctx.runId}-${ctx.runAttempt}`;
    if (branch === base || branch === ctx.defaultBranch) { throw new Error('Refused: the working branch cannot be the target branch.'); }
    const ref = async (name: string): Promise<string | undefined> => {
        try { return (await github.call('GET', `/git/ref/heads/${name.split('/').map(encodeURIComponent).join('/')}`)).object.sha; }
        catch (e) { if ((e as HttpError).status === 404) { return undefined; } throw e; }
    };
    const existing = await ref(branch);
    const parent = existing ?? await ref(base);
    if (!parent) { throw new Error(`Branch "${base}" not found.`); }
    // Les fichiers doivent être identiques à ceux que l'agent a lus, sinon on écraserait un travail plus récent.
    for (const c of changes) {
        const remote = await github.fileContent(c.path, parent);
        if (remote !== c.before) { throw new Error(`"${c.path}" changed on "${existing ? branch : base}": publication cancelled.`); }
    }
    const tree = [];
    for (const c of changes) {
        const sha = c.after === null ? null : (await github.call('POST', '/git/blobs', { content: c.after, encoding: 'utf-8' })).sha;
        tree.push({ path: c.path, mode: c.executable ? '100755' : '100644', type: 'blob', sha });
    }
    const baseTree = (await github.call('GET', `/git/commits/${parent}`)).tree.sha;
    const newTree = (await github.call('POST', '/git/trees', { base_tree: baseTree, tree })).sha;
    const commit = (await github.call('POST', '/git/commits', { message: `${title}\n\n[mindus-forge]`, tree: newTree, parents: [parent] })).sha;
    if (existing) { await github.call('PATCH', `/git/refs/heads/${branch}`, { sha: commit, force: false }); }
    else { await github.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit }); }

    const owner = ctx.repo.split('/')[0];
    const open = await github.call<any[]>('GET', `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    if (open.length) { await github.call('PATCH', `/pulls/${open[0].number}`, { body }); return open[0].html_url; }
    try {
        return (await github.call('POST', '/pulls', { title, body, head: branch, base })).html_url;
    } catch (e) {
        if ((e as HttpError).status === 403) {
            throw new Error(`Branch "${branch}" was pushed, but the pull request was refused: enable "Allow GitHub Actions to create and approve pull requests" in the repository settings.`);
        }
        throw e;
    }
}
