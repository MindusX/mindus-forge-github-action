/** Modifications de fichiers proposées par l'IA, confinées au dépôt et suivies pour la publication. */
import * as fs from 'fs';
import * as path from 'path';
import { isSensitivePath } from '../security/secrets';
import { toLf, usesCrlf, withEol } from '../utils/merge';

export interface Change { path: string; before: string | null; after: string | null; executable: boolean; }

const NEVER = /^(\.git|\.github)(\/|$)|(^|\/)action\.ya?ml$|(^|\/)(node_modules)\//i;
/** Fichiers qui changent ce qui s'exécute : refusés sans « allow_sensitive_changes ». */
export const NEEDS_APPROVAL = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|Dockerfile[^/]*|docker-compose[^/]*|Makefile|requirements[^/]*\.txt|pyproject\.toml|setup\.(py|cfg)|conftest\.py|go\.(mod|sum)|Cargo\.(toml|lock)|Jenkinsfile|\.gitlab-ci\.yml|\.gitmodules|\.gitattributes)$|\.(sh|ps1|bat|cmd)$|(^|\/)[^/]+\.config\.[cm]?[jt]s$/i;

export class Workspace {
    private readonly changes = new Map<string, Change>();
    constructor(readonly root: string, private readonly options: { docsOnly: boolean; allowSensitive: boolean }) {}

    /** Chemin relatif validé : pas d'absolu, pas de « .. », pas de lien symbolique. */
    check(rel: string): string {
        const clean = path.posix.normalize(String(rel).replace(/\\/g, '/'));
        if (!rel || clean.startsWith('..') || clean.startsWith('/') || clean === '.' || /^[A-Za-z]:|[\0\n]/.test(clean)) { throw new Error(`Path refused: ${rel}`); }
        if (isSensitivePath(clean)) { throw new Error(`Sensitive file: ${clean}`); }
        let current = this.root;
        for (const part of clean.split('/')) {
            current = path.join(current, part);
            let stat: fs.Stats;
            try { stat = fs.lstatSync(current); } catch { break; }
            if (stat.isSymbolicLink()) { throw new Error(`Symbolic link refused: ${clean}`); }
        }
        return clean;
    }

    writable(rel: string): string {
        const clean = this.check(rel);
        if (NEVER.test(clean)) { throw new Error(`Modification forbidden: ${clean}`); }
        if (this.options.docsOnly && !/\.(md|mdx|rst|txt)$|^docs\//i.test(clean)) { throw new Error(`Task "docs": only documentation files can be changed (${clean}).`); }
        if (!this.options.allowSensitive && NEEDS_APPROVAL.test(clean)) { throw new Error(`Protected file: ${clean} (requires "allow_sensitive_changes").`); }
        return clean;
    }

    read(rel: string): string {
        const clean = this.check(rel);
        const bytes = fs.readFileSync(path.join(this.root, clean));
        const text = bytes.toString('utf8');
        // Un fichier non UTF-8 serait corrompu à la réécriture.
        if (text.length > 200_000 || text.includes('\0') || !Buffer.from(text, 'utf8').equals(bytes)) { throw new Error(`File too large or binary: ${clean}`); }
        return text;
    }

    private apply(rel: string, after: string | null): void {
        const full = path.join(this.root, rel);
        const exists = fs.existsSync(full);
        const executable = exists && process.platform !== 'win32' && !!(fs.statSync(full).mode & 0o111);
        const before = this.changes.has(rel) ? this.changes.get(rel)!.before : exists ? fs.readFileSync(full, 'utf8') : null;
        if (this.changes.size >= 100 && !this.changes.has(rel)) { throw new Error('Too many modified files (100 maximum).'); }
        const hidden = (t: string | null) => (t ?? '').split('[REDACTED]').length;
        if (after !== null && hidden(after) > hidden(before)) {
            throw new Error(`Refused: the new content of ${rel} contains "[REDACTED]", a value hidden from you. Use edit_file on lines that do not contain it.`);
        }
        if (after === null) { fs.rmSync(full); }
        else { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, after); }
        if (before === after) { this.changes.delete(rel); } else { this.changes.set(rel, { path: rel, before, after, executable }); }
    }

    write(rel: string, content: string): void {
        if (content.length > 200_000) { throw new Error('Content too large.'); }
        const clean = this.writable(rel);
        const crlf = this.exists(clean) && usesCrlf(this.read(clean));
        this.apply(clean, withEol(content, crlf));
    }
    exists(rel: string): boolean { return fs.existsSync(path.join(this.root, this.check(rel))); }
    append(rel: string, content: string): void {
        const clean = this.writable(rel);
        const text = this.read(clean);
        this.write(clean, toLf(text) + content);
    }
    /** Renomme un fichier (publié comme suppression + création). La destination ne doit pas exister. */
    rename(from: string, to: string): void {
        const source = this.writable(from), target = this.writable(to.trim());
        const text = this.read(source);
        if (this.exists(target)) { throw new Error(`Destination already exists: ${target}`); }
        const mode = fs.statSync(path.join(this.root, source)).mode;
        this.apply(target, text);
        fs.chmodSync(path.join(this.root, target), mode);
        const change = this.changes.get(target);
        if (change) { change.executable = !!(mode & 0o111); }
        this.apply(source, null);
    }
    edit(rel: string, edits: { search: string; replace: string }[]): void {
        const clean = this.writable(rel);
        const original = this.read(clean);
        let text = toLf(original);
        if (!edits.length) { throw new Error('No valid SEARCH/REPLACE block.'); }
        for (const e of edits) {
            let search = toLf(e.search);
            let first = text.indexOf(search);
            if (search && first < 0) {                                              // tolère les espaces de fin de ligne
                const wanted = search.split('\n').map(l => l.trimEnd()), lines = text.split('\n');
                const hits = lines.map((_, i) => i).filter(i => wanted.every((w, k) => lines[i + k]?.trimEnd() === w));
                if (hits.length === 1) {
                    search = lines.slice(hits[0], hits[0] + wanted.length).join('\n');
                    first = lines.slice(0, hits[0]).join('\n').length + (hits[0] ? 1 : 0);
                }
            }
            if (!search || first < 0) { throw new Error(`SEARCH text not found in ${clean}. Read the file again and copy the text exactly.`); }
            if (text.indexOf(search, first + 1) >= 0) { throw new Error(`Ambiguous SEARCH text in ${clean}. Include more surrounding lines.`); }
            text = text.slice(0, first) + toLf(e.replace) + text.slice(first + search.length);
        }
        this.apply(clean, withEol(text, usesCrlf(original)));
    }
    delete(rel: string): void {
        const clean = this.writable(rel);
        this.read(clean);
        this.apply(clean, null);
    }

    list(): Change[] { return [...this.changes.values()]; }

    /** Correctif lisible (différence minimale par fichier). */
    patch(): string {
        return this.list().map(c => {
            const a = c.before === null ? [] : c.before.replace(/\n$/, '').split('\n'), b = c.after === null ? [] : c.after.replace(/\n$/, '').split('\n');
            let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) { s++; }
            let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) { e++; }
            const from = Math.max(0, s - 3), tailA = Math.min(a.length, a.length - e + 3), tailB = Math.min(b.length, b.length - e + 3);
            const hunk = [...a.slice(from, s).map(l => ' ' + l), ...a.slice(s, a.length - e).map(l => '-' + l), ...b.slice(s, b.length - e).map(l => '+' + l),
                ...a.slice(a.length - e, tailA).map(l => ' ' + l)];
            return `--- ${c.before === null ? '/dev/null' : 'a/' + c.path}\n+++ ${c.after === null ? '/dev/null' : 'b/' + c.path}\n` +
                `@@ -${a.length ? from + 1 : 0},${tailA - from} +${b.length ? from + 1 : 0},${tailB - from} @@\n${hunk.join('\n')}\n`;
        }).join('');
    }
}
