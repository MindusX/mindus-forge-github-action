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

test('tag : seuls les noms de version sont acceptés ; aucun push forcé ni suppression', { skip }, () => {
    assert.strictEqual(run('Check the tag name').code, 0);
    for (const tag of ['v1', 'main', 'v1.0.0; echo x', '--force']) { assert.notStrictEqual(run('Check the tag name', { tag }).code, 0, tag); }
    assert.doesNotMatch(source, /git push[^\n]*(\s-f\b|--force|--delete|\s\+)|git tag[^\n]*\s-[fd]\b|release delete|--cleanup-tag/);
    assert.deepStrictEqual(workflow.permissions, { contents: 'write' });
});
