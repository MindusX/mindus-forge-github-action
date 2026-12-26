/** Lecture des patchs GitHub : numéros de ligne côté nouveau fichier. */
export interface PatchLine { n: number; added: boolean; text: string; }

export function parsePatch(patch: string): { lines: PatchLine[]; annotated: string } {
    const lines: PatchLine[] = [];
    const out: string[] = [];
    let n = 0, inHunk = false;
    for (const raw of patch.split('\n')) {
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
        if (hunk) { n = Number(hunk[1]); inHunk = true; out.push(raw); continue; }
        if (!inHunk || raw.startsWith('\\')) { continue; }
        if (raw.startsWith('-')) { out.push(`     - ${raw.slice(1)}`); continue; }
        const added = raw.startsWith('+');
        lines.push({ n, added, text: raw.slice(1) });
        out.push(`${String(n).padStart(4)} ${added ? '+' : ' '} ${raw.slice(1)}`);
        n++;
    }
    return { lines, annotated: out.join('\n') };
}
