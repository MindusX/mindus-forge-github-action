/** Détection et masquage des secrets ; fichiers qui ne doivent jamais être lus ni envoyés à l'IA. */

const PATTERNS: [string, RegExp][] = [
    ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
    ['Mindus Forge key', /\bmf_[A-Za-z0-9_-]{20,}/g],
    ['Jeton GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g],
    ['API key (sk-)', /\bsk-[A-Za-z0-9_-]{20,}/g],
    ['AWS key', /\bAKIA[0-9A-Z]{16}\b/g],
    ['Google key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
    ['Jeton Slack', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
    ['Stripe key', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g],
    ['URL avec mot de passe', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"$]{3,}@[^\s'"]+/gi],
    ['Mot de passe ou secret en dur', /\b(?:password|passwd|secret|api_?key|access_?token)["']?\s*[:=]\s*["'](?![^"']*(?:\$\{|<|example|changeme|xxx))[^"'\s]{8,}["']/gi],
];

const extra = new Set<string>();
/** Valeurs connues (clé Mindus, jeton GitHub) à masquer quelle que soit leur forme. */
export const registerSecret = (value: string): void => { if (value && value.length >= 8) { extra.add(value); } };

export function redact(text: string): string {
    let out = text;
    for (const value of extra) { out = out.split(value).join('[REDACTED]'); }
    for (const [, re] of PATTERNS) { out = out.replace(re, '[REDACTED]'); }
    return out;
}

/** Secrets repérés localement : on signale le type et la ligne, jamais la valeur. */
export function findSecrets(text: string): { kind: string; line: number }[] {
    const found: { kind: string; line: number }[] = [];
    for (const [kind, re] of PATTERNS) {
        for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
            found.push({ kind, line: text.slice(0, m.index).split('\n').length });
        }
    }
    return found;
}

const SENSITIVE = [/(^|\/)\.env(\.(?!example$|sample$|template$)[^/]*)?$/i, /(^|\/)\.git(\/|$)/, /\.(pem|key|p12|pfx|jks|keystore)$/i,
    /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/, /(^|\/)\.(npmrc|pypirc|netrc|git-credentials)$/i, /(^|\/)(credentials|secrets?)(\.(json|ya?ml|toml|ini|env))?$/i,
    /(^|\/)\.(aws|ssh|gnupg|docker|kube)(\/|$)/i, /\.tfstate(\.backup)?$/i];
export const isSensitivePath = (rel: string): boolean => SENSITIVE.some(re => re.test(rel));
