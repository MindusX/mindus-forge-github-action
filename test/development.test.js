'use strict';
// Développement : modifications de fichiers, branches, conflits, tests en échec puis corrigés, publication.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { mindus, github, repository, runAction } = require('./mocks');
const { merge3 } = require('../out/utils/merge');
const { Workspace } = require('../out/modifications/workspace');
const { publishPullRequest, targetBranch } = require('../out/modifications/publish');
const { readCheckout } = require('../out/github/checkout');
const { GitHub } = require('../out/github/client');
const { digest, runTests } = require('../out/testing/runner');

const SHA = 'a'.repeat(40);
const BUGGY = 'def total(prices):\n    return sum(prices) - 1\n';
const FIXED = 'def total(prices):\n    return sum(prices)\n';
const BRANCH = 'test/mindus-forge-bug-detection';
const dispatch = { sender: { login: 'alice', type: 'User' }, repository: { default_branch: 'main' } };
const act = (name, file, body) => `<action name="${name}"${file ? ` path="${file}"` : ''}${body === undefined ? '/>' : `>\n${body}\n</action>`}`;
const edit = (file, search, replace) => act('edit_file', file, `<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`);

function checkout(files, branch = BRANCH, sha = SHA) {
    const root = repository(files);
    fs.writeFileSync(path.join(root, '.git/HEAD'), `ref: refs/heads/${branch}\n`);
    fs.mkdirSync(path.join(root, '.git/refs/heads', path.dirname(branch)), { recursive: true });
    fs.writeFileSync(path.join(root, '.git/refs/heads', branch), sha + '\n');
    return root;
}
const workspace = (files, options = {}) => new Workspace(repository(files), { docsOnly: false, allowSensitive: false, ...options });
const run = (repo, api, gh, inputs = {}, extraEnv) => runAction({ event: 'workflow_dispatch', payload: dispatch, workspace: repo, api, gh, extraEnv,
    inputs: { task: 'bug-fix', prompt: 'fix total', create_pull_request: 'true', ...inputs } });
const remote = (main, work) => ({ branches: { main: 'main-sha', [BRANCH]: 'head-sha' },
    refs: { main: { 'pricings.py': main }, [BRANCH]: { 'pricings.py': work }, [SHA]: { 'pricings.py': BUGGY } } });
const fixIt = () => [act('read_file', 'pricings.py'), edit('pricings.py', '    return sum(prices) - 1', '    return sum(prices)'), act('finish', null, 'fixed')];

test('régression « pricings.py changed on main » : la branche extraite est la cible, même si le workflow part de main', async () => {
    const repo = checkout({ 'pricings.py': BUGGY });
    const api = await mindus(fixIt()), gh = await github(remote('# autre version sur main\n', BUGGY));
    const r = await run(repo, api, gh);                                    // GITHUB_REF = refs/heads/main
    assert.strictEqual(r.code, 0, r.log + r.summary);
    assert.doesNotMatch(r.log, /changed on|publication cancelled/i);
    assert.strictEqual(gh.state.pulls[0].base, BRANCH);
    assert.strictEqual(gh.state.commits[0].parents[0], 'head-sha');
    assert.strictEqual(gh.state.blobs[0].content, FIXED);
    assert.strictEqual(r.outputs.outcome, 'completed_untested');
});

test('détection de branche : .git, références empaquetées, HEAD détaché, jamais main par défaut', () => {
    assert.deepStrictEqual(readCheckout(checkout({})), { branch: BRANCH, sha: SHA });
    const packed = repository({});
    fs.writeFileSync(path.join(packed, '.git/HEAD'), 'ref: refs/heads/x\n');
    fs.writeFileSync(path.join(packed, '.git/packed-refs'), `${SHA} refs/heads/x\n`);
    assert.deepStrictEqual(readCheckout(packed), { branch: 'x', sha: SHA });
    const ctx = { event: 'workflow_dispatch', ref: 'refs/heads/dev', refName: 'dev', defaultBranch: 'main' };
    assert.strictEqual(targetBranch(ctx, { branch: 'feature' }, ''), 'feature');
    assert.strictEqual(targetBranch(ctx, { branch: 'feature' }, 'release'), 'release');
    assert.strictEqual(targetBranch(ctx, { sha: SHA }, ''), 'dev');
    assert.strictEqual(targetBranch({ ...ctx, pr: { headRef: 'pr-branch' } }, {}, ''), 'pr-branch');
    assert.throws(() => targetBranch({ ...ctx, ref: 'refs/tags/v1', refName: 'v1' }, { sha: SHA }, ''), /target_branch/);
});

test('fusion à trois voies : changements distincts fusionnés, mêmes lignes en conflit', () => {
    const base = 'a\nb\nc\nd\ne\n';
    assert.strictEqual(merge3(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n'), 'A\nb\nc\nd\nE\n');
    assert.strictEqual(merge3(base, 'a\nb\nX\nd\ne\n', 'a\nb\nX\nd\ne\n'), 'a\nb\nX\nd\ne\n');
    assert.strictEqual(merge3(base, 'a\nb\nX\nd\ne\n', 'a\nb\nY\nd\ne\n'), undefined);
    assert.strictEqual(merge3(base, 'a\nb\nc\nd\ne\nnew\n', 'top\na\nb\nc\nd\ne\n'), 'top\na\nb\nc\nd\ne\nnew\n');
});

const change = (p, before, after) => ({ path: p, before, after, executable: false });
const ctx = { repo: 'octo/demo', task: 'bug-fix', runId: '5', runAttempt: '1', defaultBranch: 'main' };
const publish = (gh, changes, context = ctx, sha = SHA) =>
    publishPullRequest(new GitHub('t', 'octo/demo', gh.url), context, { branch: BRANCH, sha }, BRANCH, changes, 'T', 'Body', false);

test('modification externe réelle : préservée par fusion', async () => {
    const before = 'a\nb\nc\nd\ne\n';
    const gh = await github({ branches: { [BRANCH]: 'head' }, refs: { [BRANCH]: { f: 'a\nb\nc\nd\nEXTERNE\n' } } });
    const out = await publish(gh, [change('f', before, 'AGENT\nb\nc\nd\ne\n')]);
    assert.strictEqual(gh.state.blobs[0].content, 'AGENT\nb\nc\nd\nEXTERNE\n');
    assert.deepStrictEqual([out.merged, out.conflicts], [['f'], []]);
});

test('vrai conflit : PR depuis le commit initial, rien n’est écrasé ; sans commit initial, rien n’est publié', async () => {
    const options = () => ({ branches: { [BRANCH]: 'head' }, refs: { [BRANCH]: { f: 'externe\n' }, [SHA]: { f: 'avant\n' } } });
    const gh = await github(options());
    const out = await publish(gh, [change('f', 'avant\n', 'agent\n')]);
    assert.deepStrictEqual(out.conflicts, ['f']);
    assert.strictEqual(gh.state.commits[0].parents[0], SHA);
    assert.match(gh.state.refs[0].ref, /-conflict-5$/);
    assert.strictEqual(gh.state.patched.length, 0);
    assert.match(gh.state.pulls[0].body, /Merge conflict/);
    const none = await github(options());
    await assert.rejects(publish(none, [change('f', 'avant\n', 'agent\n')], ctx, null), /Conflict on "f"/);
    assert.strictEqual(none.state.refs.length + none.state.pulls.length, 0);
});

test('PR existante : commit ajouté sans forçage, texte humain conservé, nouvel essai si la branche avance', async () => {
    const gh = await github({ contents: { f: 'old\n' }, branches: { [BRANCH]: 'head', 'mindus-forge/issue-3': 'wip' }, refuse: { update: 1 },
        open: [{ number: 4, html_url: 'u', body: 'Note humaine\n<!-- mindus-forge:start -->\nancien\n<!-- mindus-forge:end -->\nFin' }] });
    await publish(gh, [change('f', 'old\n', 'new\n')], { ...ctx, issue: 3 });
    const [ref, pr] = gh.state.patched;
    assert.strictEqual(ref.body.force, false);
    assert.strictEqual(gh.state.commits.length, 2);
    assert.ok(pr.body.body.startsWith('Note humaine') && pr.body.body.endsWith('Fin') && pr.body.body.includes('Body') && !pr.body.body.includes('ancien'));
});

test('échec de publication : signalé comme tel, correctif conservé', async () => {
    const repo = checkout({ 'pricings.py': BUGGY });
    const api = await mindus(fixIt()), gh = await github({ ...remote(BUGGY, BUGGY), refuse: { pulls: 403 } });
    const r = await run(repo, api, gh);
    assert.strictEqual(r.code, 1);
    assert.deepStrictEqual([r.outputs.status, r.outputs.outcome], ['failed', 'publication_failed']);
    assert.match(r.summary, /Allow GitHub Actions/);
    assert.match(fs.readFileSync(r.outputs.patch_path, 'utf8'), /\+    return sum\(prices\)/);
});

test('fichiers : remplacement complet, CRLF, espaces de fin, renommage, ajout, secret masqué jamais écrit', () => {
    const ws = workspace({ 'w.py': 'a = 1\r\nb = 2  \r\n', 'old.py': 'x\n', 's.py': 'password = "hunter2hunter2"\nz = 1\n', 'latin.txt': 'x' });
    ws.edit('w.py', [{ search: 'a = 1\nb = 2', replace: 'a = 3\nb = 4' }]);
    assert.strictEqual(fs.readFileSync(path.join(ws.root, 'w.py'), 'utf8'), 'a = 3\r\nb = 4  \r\n');
    ws.edit('w.py', [{ search: 'a = 3   \nb = 4', replace: 'a = 5\nb = 6' }]);
    ws.write('w.py', 'tout\nnouveau\n');
    assert.strictEqual(ws.read('w.py'), 'tout\r\nnouveau\r\n');
    ws.rename('old.py', 'pkg/new.py'); ws.append('pkg/new.py', 'y\n');
    assert.strictEqual(ws.read('pkg/new.py'), 'x\ny\n');
    assert.throws(() => ws.rename('s.py', 'w.py'), /already exists/);
    assert.throws(() => ws.write('s.py', 'password = [REDACTED]\nz = 2\n'), /hidden from you/);
    ws.edit('s.py', [{ search: 'z = 1', replace: 'z = 2' }]);
    assert.match(ws.read('s.py'), /hunter2hunter2"\nz = 2/);
    fs.writeFileSync(path.join(ws.root, 'latin.txt'), Buffer.from([0x63, 0xe9]));
    assert.throws(() => ws.write('latin.txt', 'x'), /binary/);
    assert.deepStrictEqual(ws.list().map(c => [c.path, c.after === null]).sort(), [['old.py', true], ['pkg/new.py', false], ['s.py', false], ['w.py', false]]);
});

// Projet Python minimal exécuté réellement (unittest, sans dépendance).
const python = () => ({ 'pricings.py': BUGGY, 'cart.py': 'from pricings import total\n',
    'test_cart.py': 'import unittest\nfrom cart import total\nclass T(unittest.TestCase):\n    def test_total(self):\n        self.assertEqual(total([2, 3]), 5)\n' });
const tests = { run_tests: 'true', test_command: 'python3 -B -m unittest -q' };

test('tests en échec puis corrigés ; finish refusé tant qu’ils échouent ; plusieurs fichiers, renommage et imports', { skip: process.platform === 'win32' }, async () => {
    const replies = [act('read_file', 'pricings.py'), edit('pricings.py', '- 1', '- 2'), act('finish', null, 'done'),
        edit('pricings.py', '- 2', ''), act('rename_file', 'pricings.py', 'prices.py'), act('read_file', 'cart.py'),
        act('write_file', 'cart.py', 'from prices import total'), act('write_file', 'notes.py', 'OK = True'), act('finish', null, 'fixed and renamed')];
    const api = await mindus(replies);
    const r = await run(repository(python()), api, undefined, { ...tests, create_pull_request: 'false' });
    assert.strictEqual(r.code, 0, r.log + r.summary);
    assert.deepStrictEqual([r.outputs.outcome, r.outputs.tests_status], ['completed', 'passed']);
    assert.match(JSON.stringify(api.state.chats[3].messages), /NOT finished: the tests fail/);
    assert.match(r.summary, /Tests before the changes: failed/);
    const patch = fs.readFileSync(r.outputs.patch_path, 'utf8');
    for (const file of ['a/pricings.py', 'b/prices.py', 'b/cart.py', 'b/notes.py']) { assert.ok(patch.includes(file), file); }
});

test('erreur d’exécution des tests : résultat incomplet, jamais déclaré terminé', { skip: process.platform === 'win32' }, async () => {
    const api = await mindus([act('read_file', 'pricings.py'), edit('pricings.py', '- 1', '- 2'), act('finish', null, 'done')]);
    const r = await run(repository(python()), api, undefined, {
        run_tests: 'true', test_command: 'node -e "process.exit(127)"', create_pull_request: 'false'
    });
    assert.strictEqual(r.code, 0, r.log + r.summary);
    assert.deepStrictEqual([r.outputs.status, r.outputs.outcome, r.outputs.tests_status], ['partial', 'incomplete', 'error']);
    assert.match(r.summary, /Tests do not pass with these changes/);
});

test('tests toujours en échec : jamais de succès, sortie complète fournie', { skip: process.platform === 'win32' }, async () => {
    const api = await mindus([act('read_file', 'pricings.py'), edit('pricings.py', '- 1', '- 2'), act('finish', null, 'a'), act('finish', null, 'b')]);
    const r = await run(repository(python()), api, undefined, { ...tests, create_pull_request: 'false' });
    assert.strictEqual(r.code, 1);
    assert.deepStrictEqual([r.outputs.status, r.outputs.outcome], ['failed', 'tests_failed']);
    assert.match(fs.readFileSync(r.outputs.tests_log_path, 'utf8'), /AssertionError[\s\S]*FAILED/);
    assert.match(r.summary, /AssertionError/);
});

test('limite d’itérations, réponse coupée, remplacement à l’aveugle refusé, fichier protégé signalé', async () => {
    const big = Array.from({ length: 900 }, (_, i) => `v${i} = ${i}`).join('\n') + '\n';
    const api = await mindus(['<action name="write_file" path="big.py">\ncoupé', act('write_file', 'big.py', 'x'), act('write_file', 'package.json', '{}'),
        act('write_file', 'new.py', 'ok = 1'), act('append_file', 'new.py', 'ok = 2'), act('plan', null, 'more')]);
    const r = await run(repository({ 'big.py': big, 'package.json': '{}' }), api, undefined, { create_pull_request: 'false', max_iterations: '6' });
    assert.deepStrictEqual([r.outputs.status, r.outputs.outcome], ['partial', 'limit_reached'], r.log);
    const sent = JSON.stringify(api.state.chats.map(c => c.messages.at(-1)));
    assert.match(sent, /cut before/); assert.match(sent, /Read all of big\.py/);
    assert.match(r.summary, /allow_sensitive_changes/);
    assert.match(fs.readFileSync(r.outputs.patch_path, 'utf8'), /\+ok = 1\n\+ok = 2/);
});

test('gros fichier lu en entier puis remplacé', async () => {
    const big = Array.from({ length: 900 }, (_, i) => `v${i} = ${i}`).join('\n');
    const replies = [];
    const api = await mindus(body => {
        const last = body.messages.at(-1).content;
        const next = /read_file again with body (\d+)/.exec(last);
        if (body.messages.length === 1) { return act('read_file', 'big.py'); }
        if (next) { return act('read_file', 'big.py', next[1]); }
        if (!replies.length) { replies.push(1); return act('write_file', 'big.py', 'replaced = True'); }
        return act('finish', null, 'replaced');
    });
    const r = await run(repository({ 'big.py': big }), api, undefined, { create_pull_request: 'false' });
    assert.strictEqual(r.outputs.outcome, 'completed_untested', r.log);
    assert.strictEqual(r.outputs.status, 'partial');
    assert.match(fs.readFileSync(r.outputs.patch_path, 'utf8'), /\+replaced = True/);
});

test('lecture hors limites : ne permet jamais le remplacement complet à l’aveugle', async () => {
    const api = await mindus([
        act('read_file', 'file.py', '999'),
        act('write_file', 'file.py', 'replaced = True'),
        act('finish', null, 'done')
    ]);
    const r = await run(repository({ 'file.py': 'original = True\n' }), api, undefined, {
        create_pull_request: 'false', max_iterations: '3'
    });
    assert.deepStrictEqual([r.outputs.status, r.outputs.outcome], ['partial', 'incomplete']);
    const replies = JSON.stringify(api.state.chats.map(c => c.messages.at(-1).content));
    assert.match(replies, /invalid: requested line 999 is beyond end of file/);
    assert.match(replies, /Read all of file\.py/);
});

test('sortie de tests résumée par la fin ; pytest absent = erreur d’environnement', async () => {
    const out = 'x\n'.repeat(5000) + 'AssertionError: 4 != 5\nFAILED (failures=1)\n';
    const short = digest(out, 500);
    assert.ok(short.length <= 560 && short.includes('AssertionError') && short.endsWith('FAILED (failures=1)\n'));
    const r = await runTests(repository({}), `node -e "console.error('No module named pytest');process.exit(1)"`, 5000);
    assert.strictEqual(r.status, 'error');
});

test('tests Python : une correction de même taille et de même date est bien prise en compte', async () => {
    const { runTests } = require('../out/testing/runner');
    const root = repository({ 'm.py': 'V = 1 + 1\n' });
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const command = `${python} -c "import m, sys; sys.exit(0 if m.V == 0 else 1)"`;
    const file = path.join(root, 'm.py'), { atime, mtime } = fs.statSync(file);
    assert.strictEqual((await runTests(root, command, 20_000)).status, 'failed');
    fs.writeFileSync(file, 'V = 1 - 1\n');
    fs.utimesSync(file, atime, mtime);
    assert.strictEqual((await runTests(root, command, 20_000)).status, 'passed');
});
