/** Qui a le droit de déclencher quoi. Aucune de ces règles ne dépend du contenu analysé ni de l'IA. */
import { Context } from '../github/events';
import { Inputs, MODIFYING } from '../config/inputs';

export interface Decision { skip?: string; fork: boolean; needsPermission: boolean; }

export function decide(ctx: Context, inputs: Inputs): Decision {
    const fork = !!ctx.pr?.isFork;
    const commandEvent = ctx.event === 'issue_comment' || ctx.event === 'issues';
    const decision: Decision = { fork, needsPermission: commandEvent || (MODIFYING.includes(ctx.task) && !!ctx.pr) };
    if (ctx.ignored) { return { ...decision, skip: ctx.ignored }; }
    // Anti-boucle : les bots et les commits de l'agent ne relancent rien.
    if ((commandEvent || ctx.event === 'push') && ctx.senderIsBot) { return { ...decision, skip: 'Event emitted by a bot (loop protection).' }; }
    if (ctx.event === 'push' && ctx.headMessage.includes('[mindus-forge]')) { return { ...decision, skip: 'Commit created by the agent (loop protection).' }; }
    if (fork) {
        if (!inputs.allowForkReview) {
            return { ...decision, skip: 'Pull request from a fork: nothing is processed with secrets (see docs/SECURITY.md).' };
        }
        if (ctx.task !== 'code-review' && ctx.task !== 'security') {
            return { ...decision, skip: 'On a fork, only read-only code review and security analysis (through the API) are allowed.' };
        }
    }
    return decision;
}
