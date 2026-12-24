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
    for (const input of [null, [], { name: 'settings', api_key: 'secret' }, { custom_css: {} }, { font_scale: 0 }, { font_scale: NaN }, { chat_width: 200 }, { noShadows: 'maybe' }, { name: 123, custom_css: '' }]) {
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

test('legacy boolean representations are normalized without treating false strings as true', () => {
    const schema = { ...defaults, enableZenSliders: false, enableLabMode: false };
    for (const [input, expected] of [[false, false], [true, true], [0, false], [1, true], ['false', false], ['TRUE', true], [' 0 ', false], ['1', true], ['off', false], ['ON', true], ['no', false], ['yes', true]]) {
        const result = validateTheme({ enableZenSliders: input, enableLabMode: input }, schema);
        assert.equal(result.enableZenSliders, expected);
        assert.equal(result.enableLabMode, expected);
    }
});

test('known boolean types do not depend on the active theme using a string, number or null', () => {
    for (const current of [null, undefined, 0, 1, 'false', 'true', {}]) {
        const schema = { ...defaults, enableZenSliders: current };
        assert.equal(validateTheme({ enableZenSliders: false }, schema).enableZenSliders, false);
        assert.equal(validateTheme({ enableZenSliders: 'true' }, schema).enableZenSliders, true);
    }
});

test('null optional values use valid current values and omit invalid live values', () => {
    const schema = { ...defaults, enableZenSliders: true, enableLabMode: null, hotswap_enabled: {} };
    const result = validateTheme({ name: 'Nullable', enableZenSliders: null, enableLabMode: null, custom_css: '.a { color: pink; }' }, schema);
    assert.equal(result.enableZenSliders, true);
    assert.equal(Object.hasOwn(result, 'enableLabMode'), false);
    assert.equal(Object.hasOwn(result, 'hotswap_enabled'), false);
    assert.equal(result.custom_css, '.a { color: pink; }');
    assert.equal(schema.enableZenSliders, true);
});

test('known number fields accept finite decimal strings even with string live values', () => {
    const schema = { ...defaults, font_scale: '1', chat_width: null };
    const result = validateTheme({ font_scale: '0.8', chat_width: '70' }, schema);
    assert.equal(result.font_scale, 0.8);
    assert.equal(result.chat_width, 70);
    for (const value of ['', ' ', 'Infinity', 'NaN', 'abc', '0', '11']) {
        assert.throws(() => validateTheme({ font_scale: value }, schema));
    }
});

test('objects, arrays and ambiguous flags remain rejected for non-optional theme options', () => {
    const schema = { ...defaults, noShadows: false };
    for (const value of [[], {}, 2, -1, 'disabled?', '']) {
        assert.throws(() => validateTheme({ noShadows: value }, schema), /noShadows/);
    }
});

test('absent optional options normalize compatible current values without mutating them', () => {
    const schema = { ...defaults, enableZenSliders: 'false', enableLabMode: 1 };
    const result = validateTheme({ custom_css: '' }, schema);
    assert.equal(result.enableZenSliders, false);
    assert.equal(result.enableLabMode, true);
    assert.equal(schema.enableZenSliders, 'false');
    assert.equal(schema.enableLabMode, 1);
});

test('legacy fixtures pass through file and bundle parsing before batch saves', async () => {
    const schema = { ...defaults, enableZenSliders: null, enableLabMode: 'false' };
    const fixtures = [{ name: 'Legacy Blue', enableZenSliders: 0, enableLabMode: null, custom_css: '.x { color: blue; }' }, { name: 'Legacy Berry', enableZenSliders: 'false', enableLabMode: '0', custom_css: '.x { color: pink; }' }];
    const parsed = parseThemeFile(JSON.stringify(makeBundle(fixtures)), 'legacy-backup.json');
    const saved = [];
    const results = await runBatch(parsed, async theme => {
        saved.push(validateTheme(theme, schema));
    });
    assert.deepEqual(results.map(r => r.ok), [true, true]);
    assert.deepEqual(saved.map(t => t.enableZenSliders), [false, false]);
    assert.deepEqual(saved.map(t => t.custom_css), fixtures.map(t => t.custom_css));
});

test('unrecognized slider flags keep current flags and report correction without changing CSS', () => {
    const schema = { ...defaults, enableZenSliders: false, enableLabMode: true };
    for (const oldValue of ['', 'undefined', 'disabled?', 2, -1, {}, []]) {
        const warnings = [];
        const input = { name: 'Legacy', enableZenSliders: oldValue, enableLabMode: oldValue, custom_css: '.a { color: blue; }', main_text_color: '#abcdef' };
        const original = structuredClone(input);
        const result = validateTheme(input, schema, '', warning => warnings.push(warning));
        assert.equal(result.enableZenSliders, false);
        assert.equal(result.enableLabMode, true);
        assert.equal(result.custom_css, input.custom_css);
        assert.equal(result.main_text_color, input.main_text_color);
        assert.equal(warnings.length, 2);
        assert.match(warnings[0], /enableZenSliders.*현재 설정/);
        assert.deepEqual(input, original);
    }
});

test('bad current slider modes use false defaults and never propagate non-boolean values', () => {
    const schema = { ...defaults, enableZenSliders: {}, enableLabMode: undefined };
    const warnings = [];
    const result = validateTheme({ enableZenSliders: 'legacy', enableLabMode: [] }, schema, '', warning => warnings.push(warning));
    assert.equal(result.enableZenSliders, false);
    assert.equal(result.enableLabMode, false);
    assert.ok(warnings.every(text => text.includes('기본값(꺼짐)')));
    assert.equal(Object.hasOwn(result, 'warnings'), false);
});

test('supported slider values keep their requested meanings without correction notices', () => {
    const warnings = [];
    const result = validateTheme({ enableZenSliders: 'true', enableLabMode: 'false' }, { ...defaults, enableZenSliders: false, enableLabMode: true }, '', warning => warnings.push(warning));
    assert.equal(result.enableZenSliders, true);
    assert.equal(result.enableLabMode, false);
    assert.equal(warnings.length, 0);
});
