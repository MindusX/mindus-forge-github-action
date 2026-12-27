/** Détection et exécution des tests. La commande vient du dépôt ou du workflow, jamais de l'IA. */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { TestResult } from '../reporting/report';
import { redact } from '../security/secrets';
import { listFiles } from '../analysis/repo';

/** Le code testé est non fiable : aucune variable contenant un secret ou un canal du runner. */
export function safeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    const blocked = /^(INPUT_|ACTIONS_|MINDUS|STATE_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|PRIVATE_KEY|^GITHUB_(ENV|OUTPUT|PATH|STEP_SUMMARY|STATE|EVENT_PATH)$/i;
    // Pas de .pyc : une correction de même taille, dans la même seconde, ne serait pas prise en compte.
    return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !blocked.test(k))), CI: 'true', PYTHONDONTWRITEBYTECODE: '1' };
}

export function exec(command: string, cwd: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; output: string; timedOut: boolean }> {
    return new Promise(resolve => {
        const posix = process.platform !== 'win32';
        const child = spawn(command, { cwd, shell: true, env: safeEnv(), detached: posix, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', output = '', timedOut = false;
        const keep = (s: string) => s.slice(-2_000_000);
        child.stdout.on('data', d => { stdout = keep(stdout + d); output = keep(output + d); });
        child.stderr.on('data', d => { output = keep(output + d); });
        const kill = () => { try { if (posix) { process.kill(-child.pid!, 'SIGKILL'); } else { child.kill(); } } catch { /* déjà terminé */ } };
        const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
        child.on('error', e => { clearTimeout(timer); resolve({ code: null, stdout, output: e.message, timedOut }); });
        child.on('close', code => { clearTimeout(timer); if (posix) { kill(); } resolve({ code, stdout, output, timedOut }); });
    });
}

export function detectTestCommand(root: string): string | undefined {
    const has = (f: string) => fs.existsSync(path.join(root, f));
    if (has('package.json')) {
        try {
            const script = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts?.test;
            if (script && !script.includes('no test specified')) { return has('pnpm-lock.yaml') ? 'pnpm test' : has('yarn.lock') ? 'yarn test' : 'npm test'; }
        } catch { /* illisible */ }
    }
    const files = listFiles(root);
    if (files.some(f => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f))) {
        const pytest = has('pytest.ini') || has('conftest.py') || ['pyproject.toml', 'requirements.txt', 'setup.cfg'].some(f => has(f) && /pytest/.test(fs.readFileSync(path.join(root, f), 'utf8')));
        const python = process.platform === 'win32' ? 'python' : 'python3';
        return pytest ? `${python} -m pytest -q` : `${python} -m unittest discover`;
    }
    if (has('go.mod')) { return 'go test ./...'; }
    if (has('Cargo.toml')) { return 'cargo test'; }
    return undefined;
}

const count = (text: string, ...patterns: RegExp[]): number | null => {
    for (const re of patterns) {
        const all = [...text.matchAll(re)];
        if (all.length) { return all.reduce((n, m) => n + Number(m[1]), 0); }
    }
    return null;
};

/** Résumé d'une sortie longue : les lignes d'erreur puis la FIN (c'est là que sont les échecs). */
export function digest(output: string, max: number): string {
    if (output.length <= max) { return output; }
    const signal = output.split('\n').filter(l => /^(FAILED|ERROR|E\s|not ok|✗|✖|Traceback)|Error:|Exception:|assert|:\d+: /i.test(l)).join('\n');
    const head = signal.slice(0, Math.floor(max * 0.35));
    return `${head}\n[... full log: action test_log ...]\n${output.slice(-(max - head.length - 40))}`;
}

export async function runTests(root: string, command: string | undefined, timeoutMs: number): Promise<TestResult> {
    const cmd = command || detectTestCommand(root);
    if (!cmd) { return { status: 'not_run', command: '', passed: null, failed: null, output: 'No test command detected.' }; }
    const r = await exec(cmd, root, timeoutMs);
    const output = redact(r.output).slice(-500_000);
    let passed = count(r.output, /^(?:# |ℹ )pass (\d+)/gm, /(\d+) passed/g, /(\d+) passing/g);
    let failed = count(r.output, /^(?:# |ℹ )fail (\d+)/gm, /(\d+) failed/g, /(\d+) failing/g, /failures=(\d+)/g);
    const ran = /^Ran (\d+) tests?/m.exec(r.output);
    if (ran && passed === null && r.code === 0) { passed = Number(ran[1]); failed = 0; }
    // Outil de test absent ou aucun test collecté : problème d'environnement, pas un bug à « corriger » dans le code.
    const broken = r.code !== 0 && (/No module named ['"]?pytest\b/.test(r.output) || (/pytest/.test(cmd) && r.code === 5));
    const status = r.timedOut || r.code === null || r.code === 126 || r.code === 127 || broken ? 'error' : r.code === 0 ? 'passed' : 'failed';
    return { status, command: cmd, passed, failed, output: r.timedOut ? `Timed out.\n${output}` : output };
}
