import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';

// Execute the production module with host imports injected. No browser or live ST data.
const source = (await readFile(new URL('../index.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
function runtime(extra = {}) {
    const eventSource = new EventEmitter();
    const context = vm.createContext({
        console, AbortSignal, eventSource,
        event_types: { SETTINGS_LOADED: 'loaded', SETTINGS_UPDATED: 'saved' },
        settingsReady: false,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test-token' }),
        power_user: { theme: 'A' },
        getContext: () => ({ isGenerating: () => false }),
        ...extra,
    });
    vm.runInContext(source, context);
    return context;
}

test('readThemes uses existing account API and filters invalid entries', async () => {
    let called;
    const ctx = runtime({ fetch: async (url, options) => {
        called = { url, options };
        return { ok: true, json: async () => ({ themes: [{ name: 'A' }, null, { bad: 1 }] }) };
    } });
    assert.deepEqual(JSON.parse(JSON.stringify(await ctx.readThemes())), [{ name: 'A' }]);
    assert.equal(called.url, '/api/settings/get');
    assert.equal(called.options.headers['X-CSRF-Token'], 'test-token');
    assert.equal(called.options.method, 'POST');
    assert.equal(called.options.cache, 'no-store');
});

test('HTTP failure and uncertain network outcomes reject without silent retries', async () => {
    let count = 0;
    let ctx = runtime({ fetch: async () => { count++; return { ok: false, status: 500 }; } });
    await assert.rejects(ctx.post('/api/themes/save', { name: 'A' }), /500/);
    assert.equal(count, 1);
    ctx = runtime({ fetch: async () => { throw new Error('network'); } });
    await assert.rejects(ctx.post('/api/themes/delete', { name: 'A' }), /응답을 확인하지/);
});

test('flushSettings requires the real success event and always releases listener', async () => {
    const ctx = runtime();
    ctx.saveSettings = async () => ctx.eventSource.emit('saved');
    await ctx.flushSettings();
    assert.equal(ctx.eventSource.listenerCount('saved'), 0);
    ctx.saveSettings = async () => {};
    await assert.rejects(ctx.flushSettings(), /저장하지 못/);
    assert.equal(ctx.eventSource.listenerCount('saved'), 0);
});

test('nativeApply matches exact names including selector characters and dispatches ST change', () => {
    const name = 'A " [특수] <이름>';
    let selected;
    let changed = 0;
    const ctx = runtime({ document: { getElementById: () => ({ options: [{ value: name }] }) } });
    ctx.$ = () => ({ val: value => { selected = value; return { trigger: event => { assert.equal(event, 'change'); changed++; ctx.power_user.theme = selected; } }; } });
    ctx.nativeApply(name);
    assert.equal(changed, 1);
    assert.equal(ctx.power_user.theme, name);
    assert.throws(() => ctx.nativeApply('missing'), /갱신 후/);
});

test('reload is blocked during generation, message editing, and failed settings save', async () => {
    let ctx = runtime({ getContext: () => ({ isGenerating: () => true }) });
    await assert.rejects(ctx.reloadManager(), /생성이 끝난/);
    ctx = runtime({ document: { querySelector: () => ({}) } });
    await assert.rejects(ctx.reloadManager(), /수정 중인/);
    ctx = runtime({ document: { querySelector: () => null }, saveSettings: async () => {} });
    await assert.rejects(ctx.reloadManager(), /저장하지 못/);
});

test('reload persists UI state and input draft only after settings save succeeds', async () => {
    let receipt;
    let reloaded = false;
    const ctx = runtime({
        document: { querySelector: () => null, getElementById: () => ({ value: '작성 중인 메시지' }) },
        getContext: () => ({ isGenerating: () => false, getCurrentChatId: () => 'chat-1' }),
        sessionStorage: { setItem: (key, value) => { receipt = { key, value: JSON.parse(value) }; } },
        location: { reload: () => { reloaded = true; } },
    });
    ctx.saveSettings = async () => ctx.eventSource.emit('saved');
    await ctx.reloadManager('검색', '새 테마');
    assert.equal(reloaded, true);
    assert.equal(receipt.value.apply, '새 테마');
    assert.equal(receipt.value.query, '검색');
    assert.equal(receipt.value.draft, '작성 중인 메시지');
    assert.equal(receipt.value.chatId, 'chat-1');
});

// Model the native file input and its async change handler. The real upstream
// importTheme/saveTheme handlers are also exercised separately before release.
function importRuntime(handler) {
    class TestFile {
        constructor(parts, name, options) { this.content = parts.join(''); this.name = name; this.type = options.type; }
        async text() { return this.content; }
    }
    class TestTransfer {
        files = [];
        items = { add: file => this.files.push(file) };
    }
    const input = { value: 'old', files: [] };
    const select = { value: 'A', options: [{ value: 'A' }] };
    let saves = 0;
    const ctx = runtime({
        File: TestFile, DataTransfer: TestTransfer,
        document: { getElementById: id => id === 'themes' ? select : input },
        saveSettingsDebounced: () => { saves++; },
    });
    ctx.$ = node => ({
        triggerHandler: event => { assert.equal(node, input); assert.equal(event, 'change'); return handler(ctx, input, select); },
        val: value => ({ trigger: () => { ctx.power_user.theme = value; } }),
    });
    return { ctx, input, select, saves: () => saves };
}

test('native import waits for registration, preserves raw fields and immediately applies without reload', async () => {
    let finish;
    let payload;
    const { ctx, input, select, saves } = importRuntime(async (ctx, input, select) => {
        payload = JSON.parse(await input.files[0].text());
        await new Promise(resolve => { finish = resolve; });
        ctx.power_user.theme = payload.name;
        select.value = payload.name;
        select.options.push({ value: payload.name });
    });
    ctx.power_user.custom_css = '.unsaved {}';
    let completed = false;
    const importing = ctx.nativeImport({ name: '새 테마', enableZenSliders: 'false', future_option: { raw: true } }).then(() => { completed = true; });
    await Promise.resolve();
    assert.equal(completed, false);
    assert.equal(payload.enableZenSliders, 'false');
    assert.deepEqual(payload.future_option, { raw: true });
    assert.equal(Object.hasOwn(payload, 'custom_css'), false);
    finish();
    await importing;
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(ctx.power_user.custom_css, '.unsaved {}');
    assert.equal(select.value, 'A');
    assert.equal(input.value, '');
    assert.equal(saves(), 1);
    assert.equal(vm.runInContext('dirty', ctx), false);
    ctx.nativeApply('새 테마');
    assert.equal(ctx.power_user.theme, '새 테마');
});

test('native caught errors or cancelled confirmation are not reported as imported', async () => {
    const { ctx, input, select } = importRuntime(async () => {});
    await assert.rejects(ctx.nativeImport({ name: '취소' }), /취소되었거나 실패/);
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(select.value, 'A');
    assert.equal(input.value, '');
    assert.equal(vm.runInContext('reservedNames.has("취소")', ctx), true);
});

test('native thrown errors restore selection and do not overwrite custom settings', async () => {
    const { ctx, input, select } = importRuntime(async (ctx, input, select) => {
        ctx.power_user.theme = 'B'; select.value = 'B';
        throw new Error('save failed');
    });
    await assert.rejects(ctx.nativeImport({ name: 'B' }), /save failed/);
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(select.value, 'A');
    assert.equal(input.value, '');
});

test('native bridge rejects missing async handler and existing exact names without direct API fallback', async () => {
    let calls = 0;
    const { ctx } = importRuntime(() => { calls++; });
    await assert.rejects(ctx.nativeImport({ name: 'A' }), /같은 이름/);
    assert.equal(calls, 0);
    await assert.rejects(ctx.nativeImport({ name: 'B' }), /완료를 확인하지/);
    assert.equal(calls, 1);
    ctx.DataTransfer = undefined;
    await assert.rejects(ctx.nativeImport({ name: 'C' }), /연결하지 못/);
});

test('bulk native imports finish sequentially and continue after a failed file', async () => {
    const { runBatch } = await import('../core.js');
    let active = 0;
    let peak = 0;
    const { ctx, select } = importRuntime(async (ctx, input, select) => {
        active++; peak = Math.max(peak, active);
        const theme = JSON.parse(await input.files[0].text());
        await Promise.resolve();
        active--;
        if (theme.name !== 'bad') select.options.push({ value: theme.name });
    });
    const results = await runBatch([{ name: 'B' }, { name: 'bad' }, { name: 'C' }], theme => ctx.nativeImport(theme));
    assert.deepEqual(results.map(r => r.ok), [true, false, true]);
    assert.equal(peak, 1);
    assert.deepEqual(select.options.map(o => o.value), ['A', 'B', 'C']);
    assert.equal(ctx.power_user.theme, 'A');
});
