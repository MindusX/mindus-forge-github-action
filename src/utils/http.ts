/** fetch avec délai maximal. Les redirections sont refusées pour ne pas renvoyer un jeton ailleurs. */
export class HttpError extends Error {
    constructor(readonly status: number, message: string, readonly code = '', readonly retryAfter = 0) { super(message); }
}
export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export async function request(url: string, init: { method?: string; headers: Record<string, string>; body?: unknown; timeoutMs: number }):
    Promise<{ status: number; data: any; headers: Headers }> {
    let response: Response;
    let text: string;
    try {
        response = await fetch(url, { method: init.method ?? 'GET', headers: init.headers, redirect: 'error',
            body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(init.timeoutMs) });
        text = await response.text();
    } catch (e) {
        const name = (e as Error).name;
        throw new HttpError(0, `Network: ${name === 'TimeoutError' ? 'timed out' : (e as Error).message}`, name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK');
    }
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { status: response.status, data, headers: response.headers };
}
