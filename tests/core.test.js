import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, storageKey, uniqueName, prepareTheme, needsImportConfirmation, parseThemeFile, makeBundle, runBatch } from '../core.js';

const defaults = { name: '', main_text_color: '#fff', custom_css: '', font_scale: 1, chat_width: 50, noShadows: false, enableZenSliders: false, enableLabMode: false };

test('ordinary import preserves provided settings and fills missing fields without changing defaults', () => {
    const result = prepareTheme({ name: '봄', custom_css: '.mes { color: pink; }', noShadows: true }, defaults);
    assert.equal(result.name, '봄');
    assert.equal(result.custom_css, '.mes { color: pink; }');
    assert.equal(result.main_text_color, '#fff');
    assert.equal(result.noShadows, true);
    assert.equal(defaults.noShadows, false);
});

test('only an object and a usable theme name are required', () => {
    for (const value of [null, [], false, 'text', {}, { name: '' }, { name: '  ' }, { name: 123 }]) {
        assert.throws(() => prepareTheme(value, defaults));
    }
    assert.deepEqual(prepareTheme({ name: '이름만 있는 테마' }, defaults), { ...defaults, name: '이름만 있는 테마' });
});

test('slider fields retain their exact imported values without type checks or correction', () => {
    for (const value of [false, true, 0, 1, 2, -1, 'false', '0', 'undefined', '', null, [], { legacy: true }]) {
        const result = prepareTheme({ name: 'Legacy', enableZenSliders: value, enableLabMode: value }, defaults);
        assert.deepEqual(result.enableZenSliders, value);
        assert.deepEqual(result.enableLabMode, value);
    }
});

test('all known settings retain raw values even when different from the current theme', () => {
    const input = { name: 'Raw values', font_scale: '0', chat_width: 200, noShadows: 'maybe', main_text_color: null, custom_css: '.a { color: blue; }' };
    const original = structuredClone(input);
    const current = { ...defaults, enableZenSliders: 'false', enableLabMode: null };
    const result = prepareTheme(input, current);
    for (const key of Object.keys(input)) assert.deepEqual(result[key], input[key]);
    assert.equal(result.enableZenSliders, 'false');
    assert.equal(result.enableLabMode, null);
    assert.deepEqual(input, original);
    assert.equal(current.font_scale, 1);
});

test('unrecognized fields are ignored like native import and prototype keys cannot be assigned', () => {
    const input = JSON.parse('{"name":"X","custom_css":"","__proto__":{"polluted":true},"api_key":"secret","constructor":{"x":1}}');
    const result = prepareTheme(input, defaults);
    assert.equal(Object.hasOwn(result, '__proto__'), false);
    assert.equal(Object.hasOwn(result, 'constructor'), false);
    assert.equal(Object.hasOwn(result, 'api_key'), false);
    assert.equal({}.polluted, undefined);
});

test('CSS confirmation matches native @import handling without warning on ordinary url()', () => {
    assert.equal(needsImportConfirmation({ custom_css: '@import url("font.css");' }), true);
    assert.equal(needsImportConfirmation({ custom_css: 'body { background: url("bg.png"); }' }), false);
    assert.equal(needsImportConfirmation({ custom_css: null }), false);
    assert.equal(needsImportConfirmation({}), false);
});

test('BOM JSON is readable while invalid JSON and non-object files fail', () => {
    assert.equal(parseThemeFile('\uFEFF{"name":"테마","custom_css":""}').length, 1);
    assert.throws(() => parseThemeFile('{broken'), /JSON/);
    assert.throws(() => parseThemeFile('[]'));
});

test('backup roundtrip preserves original values and has no arbitrary 500-theme limit', () => {
    const themes = Array.from({ length: 501 }, (_, i) => ({ name: `테마 ${i}`, enableZenSliders: null, custom_css: '' }));
    assert.deepEqual(parseThemeFile(JSON.stringify(makeBundle(themes))), themes);
    assert.throws(() => parseThemeFile(JSON.stringify({ ...makeBundle(themes), version: 2 })));
});

test('same-batch and existing case-insensitive duplicates receive unique names', () => {
    const occupied = new Set([storageKey('봄'), storageKey('봄 (2)'), storageKey('DARK')]);
    assert.equal(uniqueName('봄', occupied), '봄 (3)');
    assert.equal(uniqueName('봄', occupied), '봄 (4)');
    assert.equal(uniqueName('dark', occupied), 'dark (2)');
});

test('legacy slash names cannot silently overwrite the same server filename', () => {
    assert.equal(storageKey('A/B'), storageKey('AB'));
    assert.equal(uniqueName('AB', new Set([storageKey('A/B')])), 'AB (2)');
});

test('names remain compatible with the server filesystem including long unicode names', () => {
    assert.equal(cleanName('../a/b:*?'), '..ab');
    assert.equal(cleanName('CON'), '새 테마');
    const name = uniqueName('봄🌸'.repeat(300), new Set());
    assert.ok(new TextEncoder().encode(`${name}.json`).length < 255);
    assert.equal(name.includes('\uFFFD'), false);
});

test('batch keeps processing good files after a malformed JSON file', async () => {
    const files = ['{"name":"Legacy Blue","enableZenSliders":"undefined"}', '{bad', '{"name":"Legacy Berry","enableZenSliders":null}'];
    const saved = [];
    const progress = [];
    const results = await runBatch(files, async text => {
        for (const parsed of parseThemeFile(text)) saved.push(prepareTheme(parsed, defaults));
    }, (n, total) => progress.push([n, total]));
    assert.deepEqual(results.map(r => r.ok), [true, false, true]);
    assert.deepEqual(saved.map(t => t.enableZenSliders), ['undefined', null]);
    assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
});

test('failed server writes do not stop later writes or cause automatic retries', async () => {
    const attempted = [];
    const results = await runBatch(['good', 'bad', 'last'], async name => {
        attempted.push(name);
        if (name === 'bad') throw new Error('HTTP 500');
    });
    assert.deepEqual(attempted, ['good', 'bad', 'last']);
    assert.deepEqual(results.map(r => r.ok), [true, false, true]);
});
