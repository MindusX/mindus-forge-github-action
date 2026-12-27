/** Agent borné : une action par réponse, outils limités, arrêt sur budget, durée ou nombre d'itérations. */
import { Inputs } from '../config/inputs';
import { describe, overview, search } from '../analysis/repo';
import { BudgetError, Message, Mindus } from '../mindus/client';
import { Workspace } from '../modifications/workspace';
import { TestResult } from '../reporting/report';
import { digest, runTests } from '../testing/runner';
import { info } from '../utils/actions';
import { AGENT_PROTOCOL, parseAction, parseEdits, system, untrusted } from './protocol';

export interface AgentResult {
    completed: boolean; summary: string; plan: string; reads: string[]; tests?: TestResult; baseline?: TestResult;
    stopReason?: string; limited?: boolean; blocked: string[];
}

const GOALS: Record<string, string> = {
    'bug-fix': 'Find the root cause of the reported bug, make a targeted fix, verify it.',
    develop: 'Implement the requested development task.',
    docs: 'Write or improve documentation from what the code really does. Only documentation files can be modified.',
};

/** Garde la demande initiale et les échanges les plus récents qui tiennent dans la limite du modèle. */
export function trim(history: Message[], budget: number): Message[] {
    const [first, ...rest] = history;
    const kept: Message[] = [];
    let used = first.content.length;
    for (let i = rest.length - 1; i >= 0 && kept.length < 36; i--) {
        if (used + rest[i].content.length > budget && kept.length >= 2) { break; }   // le dernier échange est toujours gardé
        used += rest[i].content.length;
        kept.unshift(rest[i]);
    }
    while (kept.length && kept[0].role !== 'assistant') { kept.shift(); }
    return [first, ...kept];
}

/** Extrait d'un fichier à partir d'une ligne ; signale ce qui manque pour que le modèle demande la suite. */
export function page(text: string, from: number, size: number): string {
    const lines = text.split('\n');
    const requested = Math.max(1, from || 1);
    if (requested > lines.length) {
        return `[invalid: requested line ${requested} is beyond end of file (${lines.length} lines); read_file again from line 1]`;
    }
    const start = requested;
    if (lines[start - 1].length > size) {
        return `${lines[start - 1].slice(0, size)}\n[truncated: line ${start} exceeds the page limit; use edit_file instead of write_file to preserve the rest]`;
    }
    const out: string[] = [];
    let used = 0, next = start;
    for (; next <= lines.length && (used + lines[next - 1].length < size || !out.length); next++) {
        out.push(lines[next - 1]);
        used += lines[next - 1].length + 1;
    }
    const chunk = out.join('\n').slice(0, size);
    return next <= lines.length
        ? `${chunk}\n[truncated: lines ${start}-${next - 1} of ${lines.length} shown; read_file again with body ${next} for the rest]`
        : chunk;
}

export async function runAgent(inputs: Inputs, task: string, prompt: string, mindus: Mindus, ws: Workspace, deadline: number): Promise<AgentResult> {
    const test = () => runTests(ws.root, inputs.testCommand, Math.max(1000, deadline - Date.now()));
    const sys = system(inputs, `${GOALS[task]}\n${AGENT_PROTOCOL}`);
    const budget = mindus.inputChars(sys);
    // La demande (≤ 45 %), le journal (≤ 8 %), la dernière réponse (≤ 17 %) et le dernier résultat (≤ 28 %) tiennent ensemble.
    const share = (part: number) => Math.floor(budget * part);
    const limit = share(0.28);
    const result: AgentResult = { completed: false, summary: '', plan: '', reads: [], blocked: [] };
    let invalid = 0, rejectedFinish = -1, changeCount = 0;
    const seen = new Map<string, number>();                                   // dernière ligne montrée de chaque fichier
    let failing = '';
    if (inputs.runTests) {                                                    // état AVANT toute modification
        result.baseline = await test();
        info(`Tests before changes: ${result.baseline.status}`);
        if (result.baseline.status === 'failed') { failing = untrusted('tests before any change (failing)', digest(result.baseline.output, share(0.12))); }
    }
    const room = share(failing ? 0.13 : 0.25);                                // les échecs de départ prennent la place de l'aperçu
    const first = [`Task: ${task}`, untrusted('task description', prompt.slice(0, share(0.2))),
        untrusted('repository overview', describe(overview(ws.root), room).slice(0, room)), failing].filter(Boolean).join('\n');
    const history: Message[] = [{ role: 'user', content: first }];
    /** Journal compact : les anciens échanges sont oubliés (petite limite), pas l'avancement. */
    const ledger = () => [result.plan && `Plan: ${result.plan}`, result.reads.length && `Already read: ${[...new Set(result.reads)].join(', ')}`,
        ws.list().length && `Already changed: ${ws.list().map(c => c.path + (c.after === null ? ' (deleted)' : '')).join(', ')}`]
        .filter(Boolean).join('\n').slice(0, share(0.08));

    for (let i = 0; i < inputs.maxIterations; i++) {
        let reply: string;
        const notes = ledger();
        history[0] = { role: 'user', content: notes ? `${first}\n${untrusted('progress so far', notes)}` : first };
        try { reply = await mindus.chat(sys, trim(history, budget)); }
        catch (e) {
            if (!(e instanceof BudgetError) && i === 0) { throw e; }
            result.stopReason = (e as Error).message;
            result.limited = e instanceof BudgetError || /limit|quota|credits/i.test(result.stopReason);
            return result;
        }
        history.push({ role: 'assistant', content: reply.slice(0, share(0.17)) || '(empty)' });
        const action = parseAction(reply);
        if (!action) {
            if (++invalid >= 3) { result.stopReason = 'The model did not follow the action protocol.'; return result; }
            history.push({ role: 'user', content: /<action\s/.test(reply) && !/<\/action>|\/>/.test(reply)
                ? 'Your answer was cut before </action>. Nothing was applied. Send a smaller change: edit_file, or write_file for the first part then append_file.'
                : 'Reply with exactly one <action>.' });
            continue;
        }
        invalid = 0;
        info(`Agent ${i + 1}/${inputs.maxIterations} : ${action.name} ${action.path ?? ''}`);
        let out: string;
        try {
            switch (action.name) {
                case 'plan': result.plan = action.body; out = 'Plan recorded. Continue.'; break;
                case 'finish': {
                    if (inputs.runTests && ws.list().length) {
                        result.tests ??= await test();
                        // Un « finish » avec des tests en échec est renvoyé au modèle tant qu'il continue à corriger.
                        if (result.tests.status === 'failed' && rejectedFinish !== changeCount) {
                            rejectedFinish = changeCount;
                            out = `NOT finished: the tests fail. Fix the cause, then finish.\n${digest(result.tests.output, limit - 200)}`;
                            break;
                        }
                    }
                    result.completed = true; result.summary = action.body; return result;
                }
                case 'list_files': out = overview(ws.root).files.join('\n'); break;
                case 'search': out = search(ws.root, action.body.trim()).join('\n') || 'No match.'; break;
                case 'read_file': {
                    const clean = ws.check(action.path ?? ''), from = parseInt(action.body, 10) || 1;
                    out = page(ws.read(clean), from, limit - 200);
                    result.reads.push(clean);
                    const cut = /\[truncated: lines \d+-(\d+) of/.exec(out);
                    if (!out.includes('[invalid:') && from <= (seen.get(clean) ?? 0) + 1) {
                        seen.set(clean, Math.max(seen.get(clean) ?? 0, out.includes('[truncated:') ? (cut ? Number(cut[1]) : from - 1) : Infinity));
                    }
                    break;
                }
                case 'write_file': {
                    const clean = ws.check(action.path ?? '');
                    ws.writable(clean);                                               // fichier protégé : le dire tout de suite
                    // Remplacer un fichier jamais lu en entier effacerait du code à l'aveugle.
                    if (ws.exists(clean) && seen.get(clean) !== Infinity) {
                        throw new Error(`Read all of ${clean} with read_file (every page) before replacing it, or use edit_file.`);
                    }
                    ws.write(clean, action.body.endsWith('\n') ? action.body : action.body + '\n');
                    seen.set(clean, Infinity); out = 'Written.';
                    break;
                }
                case 'append_file': {
                    ws.append(action.path ?? '', action.body.endsWith('\n') ? action.body : action.body + '\n');
                    const lines = ws.read(action.path!).split('\n');
                    out = `Appended. The file now has ${lines.length - 1} lines and ends with:\n${lines.slice(-6).join('\n')}`;
                    break;
                }
                case 'rename_file': {
                    const from = action.path ?? '', to = action.body.trim();
                    ws.rename(from, to);
                    seen.set(ws.check(to), seen.get(ws.check(from)) ?? 0);
                    const stem = from.split('/').pop()!.replace(/\.[^.]+$/, '');
                    out = `Renamed. Update the references to "${stem}":\n${search(ws.root, stem).join('\n') || 'none found'}`;
                    break;
                }
                case 'edit_file': ws.edit(action.path ?? '', parseEdits(action.body)); out = 'Edited.'; break;
                case 'delete_file': ws.delete(action.path ?? ''); out = 'Deleted.'; break;
                case 'test_log': {
                    const last = result.tests ?? result.baseline;
                    out = last ? page(last.output, parseInt(action.body, 10), limit - 200) : 'No test has been run.';
                    break;
                }
                default:                                                                 // run_tests
                    if (!inputs.runTests) { out = 'Test execution is disabled for this workflow (run_tests: false).'; break; }
                    result.tests = await test();
                    out = `${result.tests.status}\n${digest(result.tests.output, limit - 100)}`;
            }
            if (['write_file', 'append_file', 'edit_file', 'delete_file', 'rename_file'].includes(action.name)) { result.tests = undefined; changeCount++; }
        } catch (e) {
            const message = (e as Error).message;
            if (/^(Protected file|Modification forbidden)/.test(message)) { result.blocked.push(message); }
            out = `ERROR: ${message}`;
        }
        history.push({ role: 'user', content: untrusted(`result of ${action.name}`, out.slice(0, limit)) });   // read_file est déjà paginé
    }
    result.stopReason = `Iteration limit reached (${inputs.maxIterations}).`;
    result.limited = true;
    return result;
}
