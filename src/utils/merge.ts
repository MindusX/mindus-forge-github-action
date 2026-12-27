/** Fusion à trois voies, ligne par ligne : applique les changements de l'agent sans effacer ceux des autres. */

export const toLf = (text: string): string => text.replace(/\r\n/g, '\n');
export const usesCrlf = (text: string): boolean => text.includes('\r\n');
export const withEol = (text: string, crlf: boolean): string => (crlf ? toLf(text).replace(/\n/g, '\r\n') : toLf(text));
export const sameText = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : toLf(a) === toLf(b));

interface Hunk { start: number; end: number; lines: string[]; }

/** Différences de `base` vers `next`. undefined si le calcul serait trop coûteux. */
function hunks(base: string[], next: string[]): Hunk[] | undefined {
    let head = 0;
    while (head < base.length && head < next.length && base[head] === next[head]) { head++; }
    let tail = 0;
    while (tail < base.length - head && tail < next.length - head && base[base.length - 1 - tail] === next[next.length - 1 - tail]) { tail++; }
    const a = base.slice(head, base.length - tail), b = next.slice(head, next.length - tail);
    if ((a.length + 1) * (b.length + 1) > 30_000_000) { return undefined; }
    const width = b.length + 1;
    const lcs = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
        }
    }
    const out: Hunk[] = [];
    let i = 0, j = 0, open: Hunk | undefined;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) { open = undefined; i++; j++; continue; }
        if (!open) { open = { start: head + i, end: head + i, lines: [] }; out.push(open); }
        if (j >= b.length || (i < a.length && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) { i++; open.end = head + i; }
        else { open.lines.push(b[j]); j++; }
    }
    return out;
}

/** Contenu fusionné, ou undefined si les deux côtés ont changé les mêmes lignes (ou des lignes voisines). */
export function merge3(base: string, ours: string, theirs: string): string | undefined {
    const baseLines = toLf(base).split('\n');
    const a = hunks(baseLines, toLf(ours).split('\n')), b = hunks(baseLines, toLf(theirs).split('\n'));
    if (!a || !b) { return undefined; }
    const all = [...a];
    for (const h of b) {
        const clash = a.find(x => x.start <= h.end && h.start <= x.end);
        if (!clash) { all.push(h); }
        else if (clash.start !== h.start || clash.end !== h.end || clash.lines.join('\n') !== h.lines.join('\n')) { return undefined; }
    }
    all.sort((x, y) => y.start - x.start || y.end - x.end);
    const out = [...baseLines];
    for (const h of all) { out.splice(h.start, h.end - h.start, ...h.lines); }
    return withEol(out.join('\n'), usesCrlf(theirs));
}
