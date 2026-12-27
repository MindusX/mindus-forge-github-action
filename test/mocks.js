'use strict';
// Faux GitHub et faux Mindus Forge (HTTP local) et dépôt de test jetable.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function serve(handler) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            let body = '';
            req.on('data', c => { body += c; });
            req.on('end', () => {
                const r = handler({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined });
                if (r === null) { return; }                                         // simule une absence de réponse
                const [status, data, headers] = r;
                res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
                res.end(data === undefined ? '' : JSON.stringify(data));
            });
        });
        server.unref();                                    // un test en échec ne bloque pas le processus
        server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } }));
    });
}

const ok = data => [200, { success: true, data }];
const MODEL = { id: 'free-model', is_free: true, is_available: true, api_limits: { chat_enabled: true, max_input_tokens: 12000, max_output_tokens: 2048 } };

/** replies : chaînes renvoyées dans l'ordre, ou fonction(corps) -> [statut, données, en-têtes]. */
async function mindus(replies, { runs = true } = {}) {
    const state = { chats: [], runs: [], auth: [] };
    const server = await serve(req => {
        state.auth.push(req.headers.authorization);
        if (req.url === '/api/v1/models') { return ok({ models: [MODEL, { id: 'paid', is_free: false }], default_id: 'paid' }); }
        if (req.url === '/api/v1/github-agent/runs') { if (!runs) { return [404, { success: false }]; } state.runs.push(req.body); return ok({ id: 1 }); }
        state.chats.push(req.body);
        const next = typeof replies === 'function' ? replies(req.body) : replies.shift();
        return typeof next === 'string' ? ok({ content: next, billing: { credits_charged: 0 }, usage: { total_tokens: 100 } }) : next;
    });
    return { ...server, state };
}

/** refs : contenu par branche ou sha { 'nom': { fichier: texte } } ; sinon « contents » pour toutes. */
async function github({ files = [], contents = {}, refs = {}, permission = 'write', branches = { main: 'base-sha' }, open = [], refuse = {} } = {}) {
    const state = { calls: [], reviews: [], comments: [], reviewComments: [], pulls: [], blobs: [], trees: [], commits: [], refs: [], patched: [] };
    const server = await serve(({ method, url, body }) => {
        const p = url.replace(/^\/repos\/octo\/demo/, '');
        state.calls.push(`${method} ${p}`);
        if (/^\/collaborators\//.test(p)) { return [200, { permission }]; }
        if (/^\/pulls\/7\/files/.test(p)) { return [200, files]; }
        if (/^\/pulls\/7\/comments/.test(p)) { return [200, state.reviewComments]; }
        if (p === '/pulls/7/reviews') { state.reviews.push(body); state.reviewComments.push(...body.comments); return [200, {}]; }
        if (/^\/issues\/\d+\/comments/.test(p)) {
            if (method === 'GET') { return [200, state.comments]; }
            state.comments.push({ id: state.comments.length + 1, body: body.body, user: { type: 'Bot' } }); return [201, {}];
        }
        if (/^\/issues\/comments\//.test(p)) { state.comments[Number(p.split('/').pop()) - 1].body = body.body; return [200, {}]; }
        if (p.startsWith('/contents/')) {
            const file = decodeURIComponent(p.slice(10).split('?')[0]);
            const ref = decodeURIComponent(p.split('?ref=')[1] ?? '');
            const name = Object.keys(branches).find(b => branches[b] === ref);
            const at = refs[ref] ?? refs[name] ?? contents;
            return file in at ? [200, { encoding: 'base64', content: Buffer.from(at[file]).toString('base64') }] : [404, {}];
        }
        if (p.startsWith('/git/ref/heads/')) { const sha = branches[decodeURIComponent(p.slice(15))]; return sha ? [200, { object: { sha } }] : [404, {}]; }
        if (p === '/git/blobs') { state.blobs.push(body); return [201, { sha: `blob${state.blobs.length}` }]; }
        if (p.startsWith('/git/commits/')) { return [200, { tree: { sha: 'tree0' } }]; }
        if (p === '/git/trees') { state.trees.push(body); return [201, { sha: 'tree1' }]; }
        if (p === '/git/commits') { state.commits.push(body); return [201, { sha: 'commit1' }]; }
        if (p === '/git/refs') { state.refs.push(body); return [201, {}]; }
        if (p.startsWith('/git/refs/heads/')) {
            if (refuse.update > 0) { refuse.update--; return [422, { message: 'Update is not a fast forward' }]; }
            state.patched.push({ path: p, body }); return [200, {}];
        }
        if (/^\/pulls\/\d+$/.test(p) && method === 'PATCH') { state.patched.push({ path: p, body }); return [200, {}]; }
        if (p.startsWith('/pulls?')) { return [200, open]; }
        if (p === '/pulls') {
            if (refuse.pulls) { return [refuse.pulls, { message: 'refused' }]; }
            state.pulls.push(body); return [201, { html_url: 'https://github.com/octo/demo/pull/9' }];
        }
        return [404, { message: 'Not Found' }];
    });
    return { ...server, state };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mfgh-'));
function repository(files) {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, '.git'));
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), content);
    }
    return dir;
}

/** Lance le bundle de production comme le ferait le runner. */
function runAction({ event, payload = {}, inputs = {}, workspace, api, gh, extraEnv = {} }) {
    const temp = tmp();
    fs.writeFileSync(path.join(temp, 'event.json'), JSON.stringify(payload));
    const env = { PATH: process.env.PATH, HOME: temp, RUNNER_TEMP: temp, GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: path.join(temp, 'event.json'),
        GITHUB_REPOSITORY: 'octo/demo', GITHUB_RUN_ID: '1234567', GITHUB_RUN_ATTEMPT: '1', GITHUB_REF_NAME: 'main', GITHUB_REF: 'refs/heads/main', GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_WORKSPACE: workspace || temp, GITHUB_OUTPUT: path.join(temp, 'output'), GITHUB_STEP_SUMMARY: path.join(temp, 'summary'),
        GITHUB_API_URL: gh ? gh.url : 'http://127.0.0.1:1', ...extraEnv };
    const all = { mindus_api_key: 'mf_' + 'k'.repeat(40), github_token: 'ghs_' + 't'.repeat(36), mindus_api_url: api ? api.url : 'http://127.0.0.1:1', ...inputs };
    for (const [k, v] of Object.entries(all)) { env[`INPUT_${k.toUpperCase()}`] = v; }
    return new Promise(resolve => {
        execFile(process.execPath, [path.join(__dirname, '../dist/index.js')], { env, timeout: 30_000 }, (err, stdout, stderr) => {
            const read = f => (fs.existsSync(path.join(temp, f)) ? fs.readFileSync(path.join(temp, f), 'utf8') : '');
            const outputs = Object.fromEntries([...read('output').matchAll(/^(\w+)<<(\S+)\n([\s\S]*?)\n\2$/gm)].map(m => [m[1], m[3]]));
            resolve({ code: err ? err.code : 0, log: stdout + stderr, outputs, summary: read('summary') });
        });
    });
}

module.exports = { serve, ok, mindus, github, repository, runAction, tmp };
