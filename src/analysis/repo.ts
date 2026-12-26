/** Index du dépôt extrait sur le runner : on ne transmet à l'IA que des extraits ciblés. */
import * as fs from 'fs';
import * as path from 'path';
import { isSensitivePath } from '../security/secrets';

const IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'vendor', '__pycache__', '.venv', 'venv', 'target', 'coverage', '.next']);
const LANGUAGES: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', py: 'Python', go: 'Go', rs: 'Rust',
    java: 'Java', kt: 'Kotlin', rb: 'Ruby', php: 'PHP', cs: 'C#', c: 'C', h: 'C', cpp: 'C++', swift: 'Swift', html: 'HTML', css: 'CSS', sql: 'SQL', sh: 'Shell', md: 'Markdown' };
export const CODE = /\.(tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|h|cpp|swift|sql|sh)$/i;
const MAX_FILES = 5000, MAX_BYTES = 200_000;

export function listFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
            if (out.length >= MAX_FILES) { return; }
            const rel = dir ? `${dir}/${e.name}` : e.name;
            if (e.isDirectory()) { if (!IGNORED.has(e.name)) { walk(rel); } }
            else if (e.isFile() && !isSensitivePath(rel)) { out.push(rel); }          // les liens symboliques sont ignorés
        }
    };
    walk('');
    return out.sort();
}

/** Contenu texte d'un fichier ordinaire et non sensible du dépôt, sinon null. */
export function readText(root: string, rel: string): string | null {
    try {
        const full = path.join(root, rel);
        const stat = fs.lstatSync(full);
        if (!stat.isFile() || stat.size > MAX_BYTES || isSensitivePath(rel) || !fs.realpathSync(full).startsWith(fs.realpathSync(root) + path.sep)) { return null; }
        const text = fs.readFileSync(full, 'utf8');
        return text.includes('\0') ? null : text;
    } catch { return null; }
}

export interface Overview { files: string[]; languages: [string, number][]; frameworks: string[]; dependencies: string[]; tests: string[]; ci: string[]; important: string[]; }

export function overview(root: string): Overview {
    const files = listFiles(root);
    const count = new Map<string, number>();
    for (const f of files) {
        const lang = LANGUAGES[path.extname(f).slice(1).toLowerCase()];
        if (lang) { count.set(lang, (count.get(lang) ?? 0) + 1); }
    }
    const deps: string[] = [];
    const pkg = readText(root, 'package.json');
    if (pkg) { try { const p = JSON.parse(pkg); deps.push(...Object.keys({ ...p.dependencies, ...p.devDependencies })); } catch { /* illisible */ } }
    const req = readText(root, 'requirements.txt');
    if (req) { deps.push(...req.split('\n').map(l => l.split(/[=<>~!\[; #]/)[0].trim()).filter(Boolean)); }
    const known: Record<string, string> = { react: 'React', next: 'Next.js', vue: 'Vue', express: 'Express', '@nestjs/core': 'NestJS', svelte: 'Svelte',
        flask: 'Flask', django: 'Django', fastapi: 'FastAPI' };
    const frameworks = [...new Set(deps.map(d => known[d.toLowerCase()]).filter(Boolean))];
    return {
        files, languages: [...count].sort((a, b) => b[1] - a[1]), frameworks, dependencies: deps.slice(0, 80),
        tests: files.filter(f => /(^|\/)(tests?|__tests__)\/|[._](test|spec)\.|(^|\/)test_[^/]+\.py$|_test\.go$/.test(f)),
        ci: files.filter(f => f.startsWith('.github/workflows/') || /^(\.gitlab-ci\.yml|Jenkinsfile|azure-pipelines\.yml)$/.test(f)),
        important: files.filter(f => /(^|\/)(README\.md|package\.json|pyproject\.toml|requirements\.txt|go\.mod|Cargo\.toml|Dockerfile)$|(^|\/)(main|index|app|server)\.[a-z]+$/i.test(f)).slice(0, 30),
    };
}

export function describe(o: Overview, maxChars = 6000): string {
    return [`Files: ${o.files.length}`, `Languages: ${o.languages.map(([l, n]) => `${l} (${n})`).join(', ') || 'unknown'}`,
        `Frameworks: ${o.frameworks.join(', ') || 'none detected'}`, `Dependencies: ${o.dependencies.join(', ') || 'none'}`,
        `Tests: ${o.tests.slice(0, 20).join(', ') || 'none found'}`, `CI: ${o.ci.join(', ') || 'none'}`, `Key files: ${o.important.join(', ')}`,
        `Tree:\n${o.files.slice(0, 300).join('\n')}`].join('\n').slice(0, maxChars);
}

export function search(root: string, query: string, limit = 40): string[] {
    const q = query.toLowerCase(), hits: string[] = [];
    if (!q) { return hits; }
    for (const file of listFiles(root)) {
        const text = readText(root, file);
        if (!text) { continue; }
        for (const [i, line] of text.split('\n').entries()) {
            if (line.toLowerCase().includes(q)) { hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 160)}`); }
            if (hits.length >= limit) { return hits; }
        }
    }
    return hits;
}
