/** Agent borné : une action par réponse, outils limités, arrêt sur budget, durée ou nombre d'itérations. */
import { Inputs } from '../config/inputs';
import { describe, overview, search } from '../analysis/repo';
import { BudgetError, Message, Mindus } from '../mindus/client';
import { Workspace } from '../modifications/workspace';
import { TestResult } from '../reporting/report';
import { runTests } from '../testing/runner';
import { info } from '../utils/actions';
import { AGENT_PROTOCOL, parseAction, parseEdits, system, untrusted } from './protocol';

export interface AgentResult { completed: boolean; summary: string; plan: string; reads: string[]; tests?: TestResult; stopReason?: string; }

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
    const start = Math.min(Math.max(1, from || 1), lines.length);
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
    const sys = system(inputs, `${GOALS[task]}\n${AGENT_PROTOCOL}`);
    const budget = mindus.inputChars(sys);
    // La demande (≤ 45 %), la dernière réponse (≤ 20 %) et le dernier résultat (≤ 30 %) tiennent ensemble dans la limite.
    const share = (part: number) => Math.floor(budget * part);
    const limit = share(0.3);
    const request = `Task: ${task}\n${untrusted('task description', prompt.slice(0, share(0.2)))}\n` +
        untrusted('repository overview', describe(overview(ws.root), share(0.25)).slice(0, share(0.25)));
    const history: Message[] = [{ role: 'user', content: request }];
    const result: AgentResult = { completed: false, summary: '', plan: '', reads: [] };
    let invalid = 0;

    for (let i = 0; i < inputs.maxIterations; i++) {
        let reply: string;
        try { reply = await mindus.chat(sys, trim(history, budget)); }
        catch (e) {
            if (!(e instanceof BudgetError) && i === 0) { throw e; }
            result.stopReason = (e as Error).message;
            return result;
        }
        history.push({ role: 'assistant', content: reply.slice(0, share(0.2)) || '(empty)' });
        const action = parseAction(reply);
        if (!action) {
            if (++invalid >= 2) { result.stopReason = 'The model did not follow the action protocol.'; return result; }
            history.push({ role: 'user', content: 'Reply with exactly one <action>.' });
            continue;
        }
        info(`Agent ${i + 1}/${inputs.maxIterations} : ${action.name} ${action.path ?? ''}`);
        let out: string;
        try {
            switch (action.name) {
                case 'plan': result.plan = action.body; out = 'Plan recorded. Continue.'; break;
                case 'finish': result.completed = true; result.summary = action.body; return result;
                case 'list_files': out = overview(ws.root).files.join('\n'); break;
                case 'search': out = search(ws.root, action.body.trim()).join('\n') || 'No match.'; break;
                case 'read_file': out = page(ws.read(action.path ?? ''), parseInt(action.body, 10), limit - 200); result.reads.push(ws.check(action.path!)); break;
                case 'write_file': ws.write(action.path ?? '', action.body.endsWith('\n') ? action.body : action.body + '\n'); result.tests = undefined; out = 'Written.'; break;
                case 'edit_file': ws.edit(action.path ?? '', parseEdits(action.body)); result.tests = undefined; out = 'Edited.'; break;
                case 'delete_file': ws.delete(action.path ?? ''); result.tests = undefined; out = 'Deleted.'; break;
                default:                                                                 // run_tests
                    if (!inputs.runTests) { out = 'Test execution is disabled for this workflow (run_tests: false).'; break; }
                    result.tests = await runTests(ws.root, inputs.testCommand, Math.max(1000, deadline - Date.now()));
                    out = `${result.tests.status}\n${result.tests.output}`;
            }
        } catch (e) { out = `ERROR: ${(e as Error).message}`; }
        history.push({ role: 'user', content: untrusted(`result of ${action.name}`, out.slice(0, limit)) });   // read_file est déjà paginé
    }
    result.stopReason = `Iteration limit reached (${inputs.maxIterations}).`;
    return result;
}
