/** Interface avec le runner GitHub Actions, sans dépendance. */
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { redact } from '../security/secrets';

/** Le texte d'un dépôt ne doit jamais être interprété comme une commande du runner (« ::… »). */
export const safeLog = (text: string): string => redact(text).replace(/::/g, ': :').replace(/\r/g, '');

export const info = (text: string): void => { process.stdout.write(safeLog(text) + '\n'); };
const annotate = (kind: string, text: string) => process.stdout.write(`::${kind}::${safeLog(text).replace(/%/g, '%25').replace(/\n/g, '%0A')}\n`);
export const warning = (text: string): void => { annotate('warning', text); };
export const error = (text: string): void => { annotate('error', text); };
export const mask = (secret: string): void => {
    if (secret) { process.stdout.write(`::add-mask::${secret.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}\n`); }
};

function appendFileCommand(variable: string, content: string): void {
    const file = process.env[variable];
    if (file) { fs.appendFileSync(file, content); }
}
export function setOutput(name: string, value: string): void {
    const delimiter = `ghadelim_${randomUUID()}`;
    appendFileCommand('GITHUB_OUTPUT', `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}
export const stepSummary = (markdown: string): void => appendFileCommand('GITHUB_STEP_SUMMARY', markdown.slice(0, 900_000) + '\n');
