import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, storageKey, uniqueName, validateTheme, parseThemeFile, makeBundle, runBatch } from '../core.js';

const defaults = { name: '', main_text_color: '#fff', custom_css: '', font_scale: 1, chat_width: 50, noShadows: false };

test('standard theme preserves CSS and fills omitted settings without touching defaults', () => {
    const theme = validateTheme({ name: '봄', custom_css: '.mes { color: pink; }', noShadows: true }, defaults);
    assert.equal(theme.main_text_color, '#fff');
    assert.equal(theme.custom_css, '.mes { color: pink; }');
    assert.equal(theme.noShadows, true);
    assert.equal(defaults.noShadows, false);
});

test('unrelated files, malformed values and unsafe numeric values are rejected', () => {
    for (const input of [null, [], { name: 'settings', api_key: 'secret' }, { custom_css: {} }, { font_scale: 0 }, { font_scale: NaN }, { chat_width: 200 }, { noShadows: 'false' }, { name: 123, custom_css: '' }]) {
        assert.throws(() => validateTheme(input, defaults));
    }
});

test('prototype keys and unrelated settings cannot enter imported theme', () => {
    const input = JSON.parse('{"name":"X","custom_css":"","__proto__":{"polluted":true},"api_key":"secret","constructor":{"x":1}}');
    const theme = validateTheme(input, defaults);
    assert.equal(Object.hasOwn(theme, '__proto__'), false);
    assert.equal(Object.hasOwn(theme, 'constructor'), false);
    assert.equal(Object.hasOwn(theme, 'api_key'), false);
    assert.equal({}.polluted, undefined);
});

test('BOM input, filename fallback and invalid JSON', () => {
    assert.equal(parseThemeFile('\uFEFF{"custom_css":""}', 'fallback.json').length, 1);
    assert.equal(validateTheme({ custom_css: '' }, defaults, 'fallback').name, 'fallback');
    assert.throws(() => parseThemeFile('{broken', 'a.json'), /JSON/);
    assert.throws(() => parseThemeFile('[]', 'a.json'));
});

test('bundle roundtrip preserves all selected original themes', () => {
    const themes = [{ name: 'A', custom_css: '' }, { name: 'B', main_text_color: '#abc', future_field: 123 }];
    assert.deepEqual(parseThemeFile(JSON.stringify(makeBundle(themes)), 'backup.json'), themes);
    assert.throws(() => parseThemeFile(JSON.stringify({ ...makeBundle(themes), version: 2 }), 'x'));
});

test('same batch duplicates and case collisions never overwrite', () => {
    const occupied = new Set([storageKey('봄'), storageKey('봄 (2)'), storageKey('DARK')]);
    assert.equal(uniqueName('봄', occupied), '봄 (3)');
    assert.equal(uniqueName('봄', occupied), '봄 (4)');
    assert.equal(uniqueName('dark', occupied), 'dark (2)');
});

test('legacy slash names cannot be silently overwritten after server sanitization', () => {
    assert.equal(storageKey('A/B'), storageKey('AB'));
    assert.equal(uniqueName('AB', new Set([storageKey('A/B')])), 'AB (2)');
});

test('path components, reserved names and long unicode names stay file-safe', () => {
    assert.equal(cleanName('../a/b:*?'), '..ab');
    assert.equal(cleanName('CON'), '새 테마');
    const name = uniqueName('봄🌸'.repeat(300), new Set());
    assert.ok(new TextEncoder().encode(`${name}.json`).length < 255);
    assert.equal(name.includes('\uFFFD'), false);
});

test('a failed save does not prevent later files from saving, writes stay sequential', async () => {
    const saved = [];
    const progress = [];
    const results = await runBatch(['good', 'bad', 'last'], async name => {
        saved.push(name);
        if (name === 'bad') throw new Error('HTTP 500');
        return name;
    }, (n, total) => progress.push([n, total]));
    assert.deepEqual(saved, ['good', 'bad', 'last']);
    assert.deepEqual(results.map(r => r.ok), [true, false, true]);
    assert.equal(results[1].error, 'HTTP 500');
    assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
});

test('oversized bundles are rejected before writes', () => {
    assert.throws(() => parseThemeFile(JSON.stringify(makeBundle(Array(501).fill({ name: 'A' }))), 'x'));
});
