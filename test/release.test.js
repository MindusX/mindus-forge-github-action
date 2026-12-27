'use strict';
// Exécute les scripts de .github/workflows/release.yml avec un faux « gh » et un vrai dépôt git local.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const YAML = require('yaml');
const { tmp } = require('./mocks');

const source = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
const workflow = YAML.parse(source);
const script = name => workflow.jobs.release.steps.find(s => s.name === name).run;
const skip = process.platform === 'win32';

const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2), state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
const save = () => fs.writeFileSync(process.env.STATE, JSON.stringify(state));
const fail = m => { console.error(m); save(); process.exit(1); };
const value = flag => args[args.indexOf(flag) + 1];
state.calls.push(args.slice(0, 2).join(' '));
if (args[0] === 'api') { console.log('Generated notes'); }
else if (args[1] === 'view') {
    if (state.viewError) { fail(state.viewError); }
    if (!state.release) { fail('release not found'); }
    if (args.includes('--jq')) { console.log(String(state.release[value('--json')])); }
} else if (args[1] === 'create') {
    if (state.race) { state.release = { name: 'by hand', body: 'x', isDraft: false }; }
    if (state.release) { fail('HTTP 422: Validation Failed (Release.tag_name already exists)'); }
    state.release = { name: value('--title'), body: 'Generated notes', isDraft: false };
} else if (args[1] === 'edit') {
    if (args.includes('--title')) { state.release.name = value('--title'); }
    if (args.includes('--notes-file')) { state.release.body = fs.readFileSync(value('--notes-file'), 'utf8').trim(); }
}
save();
`;

function run(name, { cwd = tmp(), tag = 'v1.1.0', state = {} } = {}) {
    const dir = tmp(), file = path.join(dir, 'state.json'), summary = path.join(dir, 'summary');
    fs.writeFileSync(path.join(dir, 'gh'), FAKE_GH, { mode: 0o755 });
    fs.writeFileSync(file, JSON.stringify({ calls: [], ...state }));
    const r = spawnSync('bash', ['-e', '-c', script(name)], { cwd, encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`,
        HOME: dir, STATE: file, TAG: tag, GITHUB_REPOSITORY: 'octo/demo', GITHUB_STEP_SUMMARY: summary } });
    return { code: r.status, log: r.stdout + r.stderr, state: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

const releaseRun = state => run('GitHub release', { state });

test('release : créée quand elle n’existe pas', { skip }, () => {
    const r = releaseRun({});
    assert.strictEqual(r.code, 0, r.log);
    assert.deepStrictEqual(r.state.release, { name: 'v1.1.0', body: 'Generated notes', isDraft: false });
});

test('release : existante et complète, rien n’est modifié', { skip }, () => {
    const release = { name: 'My title', body: 'Written by hand', isDraft: false };
    const r = releaseRun({ release });
    assert.strictEqual(r.code, 0, r.log);
    assert.deepStrictEqual(r.state.release, release);
    assert.ok(!r.state.calls.some(c => /create|edit/.test(c)));
});

test('release : titre et notes vides complétés, brouillon signalé sans être publié', { skip }, () => {
    const r = releaseRun({ release: { name: '', body: ' \n', isDraft: true } });
    assert.strictEqual(r.code, 0, r.log);
    assert.deepStrictEqual(r.state.release, { name: 'v1.1.0', body: 'Generated notes', isDraft: true });
    assert.match(r.log, /still a draft/);
});

test('release : une erreur d’accès n’est pas prise pour une release absente', { skip }, () => {
    const r = releaseRun({ viewError: 'HTTP 401: Bad credentials' });
    assert.notStrictEqual(r.code, 0);
    assert.ok(!r.state.calls.includes('release create'));
});

test('release : créée par quelqu’un d’autre pendant l’exécution', { skip }, () => {
    const r = releaseRun({ race: true });
    assert.strictEqual(r.code, 0, r.log);
    assert.strictEqual(r.state.release.name, 'by hand');
});

test('tag majeur : créé, conservé, jamais déplacé de force', { skip }, () => {
    const origin = tmp(), cwd = tmp();
    const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'tag.gpgsign=false',
        '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git(origin, 'init', '--bare', '-q'); git(cwd, 'init', '-q'); git(cwd, 'remote', 'add', 'origin', origin);
    const commit = tag => { git(cwd, 'commit', '--allow-empty', '-qm', tag); git(cwd, 'tag', '-a', tag, '-m', tag); git(cwd, 'push', '-q', 'origin', tag); return git(cwd, 'rev-parse', 'HEAD'); };
    const major = () => git(origin, 'rev-parse', 'refs/tags/v1^{commit}');

    const first = commit('v1.0.0');
    let r = run('Major version tag', { cwd, tag: 'v1.0.0' });
    assert.strictEqual(r.code, 0, r.log);
    assert.strictEqual(major(), first);
    r = run('Major version tag', { cwd, tag: 'v1.0.0' });
    assert.match(r.log, /already points to/);
    commit('v1.1.0');
    r = run('Major version tag', { cwd });
    assert.strictEqual(r.code, 0, r.log);
    assert.match(r.log, /::warning::v1 does not point to v1\.1\.0/);
    assert.strictEqual(major(), first);
    git(origin, 'tag', '-d', 'v1');                                            // v1 annoté déjà au bon endroit
    git(cwd, 'tag', '-a', 'v1', '-m', 'v1', 'v1.1.0^{commit}'); git(cwd, 'push', '-q', 'origin', 'v1');
    assert.match(run('Major version tag', { cwd }).log, /already points to/);
});

const steps = workflow.jobs.release.steps;
const step = name => steps.find(s => s.name === name);
/** Évalue les seules expressions ${{ … }} utilisées par les étapes, comme le ferait GitHub. */
const evaluate = (value, context) => String(value).replace(/\$\{\{\s*([\w.]+)\s*\}\}/g, (_, key) => {
    assert.ok(key in context, `expression non prévue : ${key}`);
    return context[key];
});
const environment = (name, context) => Object.fromEntries(Object.entries(step(name).env || {}).map(([k, v]) => [k, evaluate(v, context)]));

function resolve(context) {
    const dir = tmp(), output = path.join(dir, 'output');
    const r = spawnSync('bash', ['-e', '-c', script('Resolve the tag')], { cwd: dir, encoding: 'utf8',
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...environment('Resolve the tag', context) } });
    const tag = fs.existsSync(output) ? /^tag=(.*)$/m.exec(fs.readFileSync(output, 'utf8'))?.[1] : undefined;
    return { code: r.status, log: r.stdout + r.stderr, tag };
}

const push = ref => ({ 'github.event_name': 'push', 'github.ref_name': ref, 'inputs.tag': '' });
const manual = input => ({ 'github.event_name': 'workflow_dispatch', 'github.ref_name': 'main', 'inputs.tag': input });

test('tag : poussée d’un tag et lancement manuel depuis main', { skip }, () => {
    for (const context of [push('v1.1.0'), manual('v1.1.0'), manual('  v1.1.0 '), manual('v1.1.0\r\n'), manual('V1.1.0'), manual('v.1.1.0'), manual('V.1.1.0')]) {
        const r = resolve(context);
        assert.deepStrictEqual([r.code, r.tag], [0, 'v1.1.0'], `${JSON.stringify(context)} ${r.log}`);
    }
});

test('tag : les autres valeurs sont refusées et affichées', { skip }, () => {
    for (const context of [push('main'), manual(''), manual('1.1.0'), manual('v1'), manual('main'), manual('v1 .1.0'), manual('v..1.1.0'),
        manual('v1.0.0; echo x'), manual('--force'), manual('v1.0.0\n::warning::x')]) {
        const r = resolve(context);
        assert.notStrictEqual(r.code, 0, JSON.stringify(context));
        assert.strictEqual(r.tag, undefined);
        assert.match(r.log, /::error::Expected a version tag such as v1\.2\.3, received /);
        assert.doesNotMatch(r.log, /^::warning/m);                               // la saisie ne crée pas de commande
    }
});

test('tag : toutes les étapes utilisent la même valeur résolue', () => {
    assert.strictEqual(workflow.env, undefined);
    assert.strictEqual(steps[0].name, 'Resolve the tag');                        // résolu avant tout usage
    const users = steps.slice(1).filter(s => /\$\{?TAG\b/.test(s.run || ''));
    assert.deepStrictEqual(users.map(s => s.name), ['Tag matches package.json', 'GitHub release', 'Major version tag']);
    for (const s of users) { assert.strictEqual(s.env.TAG, '${{ steps.tag.outputs.tag }}', s.name); }
    assert.strictEqual(steps.find(s => String(s.uses).startsWith('actions/checkout')).with.ref, 'refs/tags/${{ steps.tag.outputs.tag }}');
});

test('release : la valeur résolue d’un lancement manuel arrive jusqu’à la release', { skip }, () => {
    const context = { 'steps.tag.outputs.tag': resolve(manual(' v1.1.0 ')).tag, 'github.token': 'x' };
    const r = run('GitHub release', { tag: environment('GitHub release', context).TAG });
    assert.strictEqual(r.code, 0, r.log);
    assert.strictEqual(r.state.release.name, 'v1.1.0');
});

test('tags : aucun push forcé ni suppression, permissions et concurrence conservées', () => {
    assert.doesNotMatch(source, /git push[^\n]*(\s-f\b|--force|--delete|\s\+)|git tag[^\n]*\s-[fd]\b|release delete|--cleanup-tag/);
    assert.deepStrictEqual(workflow.permissions, { contents: 'write' });
    assert.strictEqual(workflow.concurrency['cancel-in-progress'], false);
});
