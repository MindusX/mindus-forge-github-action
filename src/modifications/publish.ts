/** Branche dédiée, commit et Pull Request par l'API Git de GitHub (aucun jeton dans la configuration git du runner). */
import { GitHub } from '../github/client';
import { Checkout } from '../github/checkout';
import { Context } from '../github/events';
import { HttpError } from '../utils/http';
import { merge3, sameText, usesCrlf, withEol } from '../utils/merge';
import { Change } from './workspace';

const START = '<!-- mindus-forge:start -->', END = '<!-- mindus-forge:end -->';

export interface Publication { url: string; base: string; branch: string; conflicts: string[]; merged: string[]; }

/** Branche visée : PR en cours, entrée « target_branch », sinon la branche extraite. Jamais « main » par défaut. */
export function targetBranch(ctx: Context, checkout: Checkout, override: string): string {
    if (ctx.pr) { return ctx.pr.headRef; }
    const fromEvent = ctx.event === 'issues' || ctx.event === 'issue_comment' ? ctx.defaultBranch : ctx.ref.startsWith('refs/heads/') ? ctx.refName : '';
    const branch = override || checkout.branch || fromEvent;
    if (!branch) { throw new Error('Cannot determine the target branch (detached checkout): set the "target_branch" input.'); }
    return branch;
}

const encodeRef = (name: string) => name.split('/').map(encodeURIComponent).join('/');

export async function publishPullRequest(github: GitHub, ctx: Context, checkout: Checkout, base: string, changes: Change[],
    title: string, body: string, draft: boolean): Promise<Publication> {
    let branch = ctx.issue ? `mindus-forge/issue-${ctx.issue}` : `mindus-forge/${ctx.task}-${ctx.runId}-${ctx.runAttempt}`;
    if (branch === base || branch === ctx.defaultBranch) { throw new Error('Refused: the working branch cannot be the target branch.'); }
    const ref = async (name: string): Promise<string | undefined> => {
        try { return (await github.call('GET', `/git/ref/heads/${encodeRef(name)}`)).object.sha; }
        catch (e) { if ((e as HttpError).status === 404) { return undefined; } throw e; }
    };
    const commitOn = async (parent: string, files: Change[]): Promise<string> => {
        const tree = [];
        for (const c of files) {
            const sha = c.after === null ? null : (await github.call('POST', '/git/blobs', { content: c.after, encoding: 'utf-8' })).sha;
            tree.push({ path: c.path, mode: c.executable ? '100755' : '100644', type: 'blob', sha });
        }
        const baseTree = (await github.call('GET', `/git/commits/${parent}`)).tree.sha;
        const newTree = (await github.call('POST', '/git/trees', { base_tree: baseTree, tree })).sha;
        return (await github.call('POST', '/git/commits', { message: `${title}\n\n[mindus-forge]`, tree: newTree, parents: [parent] })).sha;
    };

    let conflicts: string[] = [], merged: string[] = [];
    for (let attempt = 0; ; attempt++) {
        const existing = await ref(branch);
        const baseHead = await ref(base);
        if (!baseHead) { throw new Error(`Branch "${base}" not found on GitHub. Push it first, or set "target_branch".`); }
        const parent = existing ?? baseHead;
        const toCommit: Change[] = [];
        conflicts = []; merged = [];
        for (const c of changes) {
            const current = await github.fileContent(c.path, parent);
            if (sameText(current, c.after)) { continue; }                          // déjà présent sur la branche
            if (sameText(current, c.before)) {                                      // personne d'autre ne l'a changé
                toCommit.push(c.after === null || current === null ? c : { ...c, after: withEol(c.after, usesCrlf(current)) });
                continue;
            }
            const result = current !== null && c.before !== null && c.after !== null ? merge3(c.before, c.after, current) : undefined;
            if (result === undefined) { conflicts.push(c.path); }
            else { merged.push(c.path); toCommit.push({ ...c, after: result }); }
        }

        if (conflicts.length) {
            // Résolution sûre : une branche partant du commit INITIAL. GitHub montre alors le conflit, rien n'est écrasé.
            const clean = checkout.sha && (await Promise.all(changes.map(async c =>
                sameText(await github.fileContent(c.path, checkout.sha!), c.before)))).every(Boolean);
            if (!clean) {
                throw new Error(`Conflict on ${conflicts.map(p => `"${p}"`).join(', ')} between the agent's changes and "${existing ? branch : base}" ` +
                    `(initial commit ${checkout.sha?.slice(0, 7) ?? 'unknown'}, current ${parent.slice(0, 7)}). ` +
                    'The files were changed remotely, or by an earlier workflow step without being committed. Nothing was published: apply the patch manually.');
            }
            branch = `${branch}-conflict-${ctx.runId}`;
            await github.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: await commitOn(checkout.sha!, changes) });
            break;
        }
        if (!toCommit.length) {
            if (existing) { break; }
            throw new Error(`Nothing to publish: "${base}" already contains these changes.`);
        }
        const commit = await commitOn(parent, toCommit);
        try {
            if (existing) { await github.call('PATCH', `/git/refs/heads/${encodeRef(branch)}`, { sha: commit, force: false }); }
            else { await github.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit }); }
            break;
        } catch (e) {                                                              // branche avancée entre-temps
            if ((e as HttpError).status !== 422 || attempt >= 2) { throw e; }
        }
    }

    const notes = [conflicts.length ? `> ⚠️ **Merge conflict to resolve**: ${conflicts.map(p => `\`${p}\``).join(', ')} changed on \`${base}\` during the run.` : '',
        merged.length ? `Changes made by others were preserved and merged in: ${merged.map(p => `\`${p}\``).join(', ')}.` : ''].filter(Boolean).join('\n\n');
    const section = [START, notes, body, END].filter(Boolean).join('\n\n');
    const owner = ctx.repo.split('/')[0];
    const open = await github.call<any[]>('GET', `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
    if (open.length) {                                                             // le texte humain autour est conservé
        const old = String(open[0].body ?? '');
        const from = old.indexOf(START), to = old.indexOf(END);
        const next = from >= 0 && to > from ? old.slice(0, from) + section + old.slice(to + END.length) : [old, section].filter(Boolean).join('\n\n');
        await github.call('PATCH', `/pulls/${open[0].number}`, { body: next.slice(0, 65_000) });
        return { url: open[0].html_url, base, branch, conflicts, merged };
    }
    const create = async (asDraft: boolean): Promise<string> =>
        (await github.call('POST', '/pulls', { title, body: section, head: branch, base, draft: asDraft })).html_url;
    try {
        const wantDraft = draft || conflicts.length > 0;
        const url = await create(wantDraft).catch(e => {                           // brouillons indisponibles sur certains dépôts
            if (wantDraft && (e as HttpError).status === 422) { return create(false); }
            throw e;
        });
        return { url, base, branch, conflicts, merged };
    } catch (e) {
        if ((e as HttpError).status === 403) {
            throw new Error(`Branch "${branch}" was pushed, but the pull request was refused: enable "Allow GitHub Actions to create and approve pull requests" in the repository settings.`);
        }
        throw e;
    }
}
