'use strict';
// Vérifie action.yml, la cohérence des entrées avec le code et le bundle. Usage : node scripts/validate.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const YAML = require('yaml');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const action = YAML.parse(read('action.yml'));
assert.ok(action.name && action.description, 'name et description');
assert.strictEqual(action.runs.using, 'node24');
assert.ok(fs.existsSync(path.join(root, action.runs.main)), 'bundle présent');
const used = [...read('src/config/inputs.ts').matchAll(/(?:raw|int|bool)\('([a-z_]+)'|choice\('([a-z_]+)'/g)].map(m => m[1] || m[2]);
assert.deepStrictEqual(Object.keys(action.inputs).sort(), [...new Set(used)].sort(), 'entrées déclarées = entrées lues');
for (const [name, input] of Object.entries(action.inputs)) { assert.ok(input.description, name); }
for (const dir of ['examples', '.github/workflows']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
        const wf = YAML.parse(read(`${dir}/${f}`));
        assert.ok(wf.jobs && wf.on, `${f} : « on » et « jobs »`);
        for (const job of Object.values(wf.jobs)) {
            for (const step of job.steps.filter(s => String(s.uses || '').startsWith('MindusX/'))) {
                for (const key of Object.keys(step.with || {})) { assert.ok(action.inputs[key], `${f} : entrée inconnue ${key}`); }
            }
        }
    }
}
console.log('action.yml, exemples et bundle : OK');
