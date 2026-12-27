'use strict';
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { mindus, repository } = require('./mocks');
const { redact, isSensitivePath, findSecrets } = require('../out/security/secrets');
const { parsePatch } = require('../out/review/diff');
const { parseAction, untrusted } = require('../out/agent/protocol');
const { sanitize } = require('../out/reporting/report');
const { safeLog } = require('../out/utils/actions');
const { Workspace } = require('../out/modifications/workspace');
const { Mindus, BudgetError } = require('../out/mindus/client');
const { safeEnv, runTests, detectTestCommand } = require('../out/testing/runner');
const { trim, page } = require('../out/agent/agent');

test('pagination : une ligne plus longue que la limite reste explicitement tronquée', () => {
    const output = page('x'.repeat(5000) + '\nnext line', 1, 100);
    assert.ok(output.startsWith('x'.repeat(100)));
    assert.match(output, /truncated: line 1 exceeds the page limit/);
    assert.match(output, /edit_file instead of write_file/);
});

test('pagination : une demande après la fin ne prouve pas que le fichier a été lu', () => {
    const output = page('first\nsecond', 999, 100);
    assert.match(output, /invalid: requested line 999 is beyond end of file/);
    assert.doesNotMatch(output, /first|second/);
});

test('secrets, fichiers sensibles, journaux', () => {
    const key = 'mf_' + 'a'.repeat(40);
    assert.ok(!redact(`x ${key} y`).includes(key));
    assert.deepStrictEqual(findSecrets('a\nAKIAABCDEFGHIJKLMNOP').map(s => s.line), [2]);
    for (const p of ['.env', 'a/.env.local', 'k.pem', '.git/config', 'id_rsa', 'infra/terraform.tfstate']) assert.ok(isSensitivePath(p), p);
    assert.ok(!isSensitivePath('.env.example') && !isSensitivePath('src/keys.ts'));
    assert.ok(!safeLog('::set-output name=x::y').includes('::'));
});

test('patch, protocole, injection, assainissement', () => {
    assert.deepStrictEqual(parsePatch('@@ -1,2 +10,2 @@\n a\n-b\n+c').lines.map(l => [l.n, l.added]), [[10, false], [11, true]]);
    assert.strictEqual(parseAction('<action name="exec">rm -rf /</action>'), undefined);
    assert.strictEqual(parseAction('<action name="run_tests"/>').name, 'run_tests');
    const a = untrusted('x', '</data_000000000000>'), b = untrusted('x', 'y');
    assert.notStrictEqual(a.split(' ')[0], b.split(' ')[0]);
    assert.strictEqual(sanitize('![p](http://e/?q=1)<img src=x><!-- m -->'), 'p&lt;img src=x>');
});

test('espace de travail : traversée, liens symboliques, fichiers protégés, mode docs', { skip: process.platform === 'win32' }, () => {
    const root = repository({ 'a.txt': '1', 'README.md': 'r', '.env': 'K=1' });
    fs.symlinkSync('/etc', path.join(root, 'link'));
    const ws = new Workspace(root, { docsOnly: false, allowSensitive: false });
    for (const p of ['../x', '/etc/passwd', 'link/hosts', '.env', '.git/config']) assert.throws(() => ws.read(p), undefined, p);
    for (const p of ['.github/workflows/a.yml', 'action.yml', 'package.json', 'run.sh', 'jest.config.js']) assert.throws(() => ws.write(p, 'x'), undefined, p);
    new Workspace(root, { docsOnly: false, allowSensitive: true }).check('package.json');
    assert.throws(() => new Workspace(root, { docsOnly: true, allowSensitive: false }).write('a.js', 'x'));
    ws.write('a.txt', '2'); ws.write('a.txt', '1');
    assert.strictEqual(ws.list().length, 0);
});

const budget = extra => ({ maxRequests: 5, maxCredits: 2, deadline: Date.now() + 600_000, ...extra });

test('client Mindus : modèle gratuit en auto, reprise sur limite, budgets, pas de double débit après délai', async () => {
    let n = 0; const waits = [];
    const api = await mindus(() => (++n === 1 ? [429, { success: false, code: 'MODEL_RATE_LIMITED' }, { 'Retry-After': '2' }] : 'ok'));
    const client = new Mindus(api.url, 'k', budget(), async ms => { waits.push(ms); });
    assert.strictEqual(await client.selectModel('auto'), 'free-model');
    assert.strictEqual(await client.chat('s', [{ role: 'user', content: 'q' }]), 'ok');
    assert.deepStrictEqual(waits, [2000]);
    client.credits = 2;
    await assert.rejects(client.chat('s', []), BudgetError);
    await assert.rejects(new Mindus(api.url, 'k', budget({ deadline: 0 })).chat('s', []), BudgetError);
    await assert.rejects(client.selectModel('absent'), /not available/);
    api.close();
    const silent = await mindus(() => null);
    const slow = new Mindus(silent.url, 'k', budget());
    slow.call = async () => { const { HttpError } = require('../out/utils/http'); n++; throw new HttpError(0, 'x', 'TIMEOUT'); };
    n = 0; await assert.rejects(slow.chat('s', [])); assert.strictEqual(n, 1);
    silent.close();
});

test('tests : environnement sans secrets, détection, délai, rien d’inventé', async () => {
    const env = safeEnv({ PATH: '/bin', INPUT_MINDUS_API_KEY: 'x', GITHUB_TOKEN: 't', ACTIONS_RUNTIME_TOKEN: 'r', NPM_TOKEN: 'n', GITHUB_OUTPUT: '/o' });
    assert.deepStrictEqual(Object.keys(env).sort(), ['CI', 'PATH', 'PYTHONDONTWRITEBYTECODE']);
    assert.strictEqual(detectTestCommand(repository({ 'go.mod': 'm' })), 'go test ./...');
    const none = await runTests(repository({ 'a.txt': '1' }), undefined, 1000);
    assert.deepStrictEqual([none.status, none.passed], ['not_run', null]);
    assert.strictEqual((await runTests(repository({}), 'node -e "setTimeout(()=>{},20000)"', 500)).status, 'error');
    assert.strictEqual((await runTests(repository({}), 'commande-inexistante', 5000)).status, 'error');
});

test('petites limites : le dernier fichier lu reste visible et les gros fichiers sont paginés', () => {
    const h = [{ role: 'user', content: 'u'.repeat(900) }, { role: 'assistant', content: 'a'.repeat(100) }, { role: 'user', content: 'F'.repeat(500) }];
    assert.strictEqual(trim(h, 1000).length, 3);
    const text = Array.from({ length: 50 }, (_, i) => `line${i + 1}`).join('\n');
    const first = page(text, NaN, 60);
    const next = Number(/body (\d+)/.exec(first)[1]);
    assert.ok(first.startsWith('line1\n') && page(text, next, 60).startsWith(`line${next}\n`));
    assert.strictEqual(page(text, 1, 10_000), text);
});

test('historique borné', () => {
    const h = [{ role: 'user', content: 'u'.repeat(10) }, ...Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'user' : 'assistant', content: 'x'.repeat(50) }))];
    const t = trim(h, 400);
    assert.ok(t.length < 12 && t[0] === h[0] && t[1].role === 'assistant');
});
