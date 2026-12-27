/** Branche et commit réellement extraits sur le runner, lus dans .git sans exécuter git (dépôt non fiable). */
import * as fs from 'fs';
import * as path from 'path';

export interface Checkout { branch?: string; sha?: string; }

export function readCheckout(root: string): Checkout {
    const read = (file: string): string | undefined => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return undefined; } };
    let dir = path.join(root, '.git');
    const pointer = read(dir);                                             // « gitdir: … » (worktree, sous-module)
    if (pointer?.startsWith('gitdir: ')) { dir = path.resolve(root, pointer.slice(8)); }
    const head = read(path.join(dir, 'HEAD'));
    if (!head) { return {}; }
    if (/^[0-9a-f]{40}$/i.test(head)) { return { sha: head }; }            // HEAD détaché
    const ref = /^ref: (refs\/heads\/(.+))$/.exec(head);
    if (!ref || ref[1].includes('..')) { return {}; }
    const common = read(path.join(dir, 'commondir'));
    const refs = common ? path.resolve(dir, common) : dir;
    const sha = read(path.join(refs, ref[1]))
        ?? read(path.join(refs, 'packed-refs'))?.split('\n').find(l => l.endsWith(` ${ref[1]}`))?.split(' ')[0];
    return { branch: ref[2], sha };
}
