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
