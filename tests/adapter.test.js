import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as core from '../core.js';
import { EventEmitter } from 'node:events';

// Execute the production module with host imports injected. No browser or live ST data.
const source = (await readFile(new URL('../index.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
function runtime(extra = {}) {
    const eventSource = new EventEmitter();
    const context = vm.createContext({
        console, AbortSignal, eventSource, ...core,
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

function deleteRuntime(handler) {
    const button = {};
    const select = { value: 'A', options: ['A', 'B', 'C'].map(value => ({ value })) };
    const cssInput = { type: 'textarea', value: '.unsaved {}' };
    let appearance = cssInput.value;
    const ctx = runtime({
        event_types: { SETTINGS_LOADED: 'loaded', SETTINGS_UPDATED: 'saved', POPUP_OPENED: 'popup' },
        POPUP_TYPE: { CONFIRM: 1 }, saveSettingsDebounced() {},
        document: { getElementById: id => ({ themes: select, 'ui-preset-delete-button': button, customCSS: cssInput })[id] },
        power_user: { theme: 'A', custom_css: cssInput.value, unrelated: { keep: true } },
    });
    ctx.getThemeObject = name => ({ name, custom_css: ctx.power_user.custom_css });
    ctx.$ = node => ({
        triggerHandler: event => {
            if (node === button) { assert.equal(event, 'click'); return handler(ctx, select); }
            assert.equal(node, cssInput); assert.equal(event, 'input');
            appearance = cssInput.value; ctx.power_user.custom_css = cssInput.value;
        },
        val: value => { node.value = value; },
    });
    function popup(name, kind = 'theme', type = 1) {
        let confirmed = 0;
        return {
            type, dlg: { style: {} },
            content: { querySelector: () => kind === 'theme' ? { parentElement: { querySelector: () => ({ textContent: `"${name}"` }) } } : null },
            async completeAffirmative() { confirmed++; },
            confirmations: () => confirmed,
        };
    }
    return { ctx, select, popup, cssInput, appearance: () => appearance };
}

test('native deletion waits for completion, synchronizes selection and preserves unsaved CSS', async () => {
    let finish;
    let captured;
    const harness = deleteRuntime(async (ctx, select) => {
        captured = ctx.power_user.theme;
        const confirmation = harness.popup(captured);
        ctx.eventSource.emit('popup', confirmation);
        assert.equal(confirmation.confirmations(), 1);
        await new Promise(resolve => { finish = resolve; });
        select.options = select.options.filter(o => o.value !== captured);
        ctx.power_user.theme = 'C'; ctx.power_user.custom_css = '.native fallback {}';
    });
    const { ctx, select } = harness;
    vm.runInContext('reservedNames.add("B")', ctx);
    const pending = ctx.nativeDelete('B');
    assert.equal(captured, 'B');
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(select.options.length, 3);
    finish(); await pending;
    assert.deepEqual(select.options.map(o => o.value), ['A', 'C']);
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(ctx.power_user.custom_css, '.unsaved {}');
    assert.equal(harness.appearance(), '.unsaved {}');
    assert.equal(select.value, 'A');
    assert.equal(ctx.power_user.unrelated.keep, true);
    assert.equal(ctx.eventSource.listenerCount('popup'), 0);
    assert.equal(vm.runInContext('reservedNames.has("B")', ctx), false);
    assert.equal(vm.runInContext('dirty', ctx), false);
});

test('batch approval only confirms one matching native deletion popup and ignores unrelated dialogs', async () => {
    const harness = deleteRuntime(async (ctx, select) => {
        const unrelated = [harness.popup('B', 'import'), harness.popup('C'), harness.popup('B', 'theme', 2)];
        unrelated.forEach(p => ctx.eventSource.emit('popup', p));
        unrelated.forEach(p => assert.equal(p.confirmations(), 0));
        const first = harness.popup('B'); const second = harness.popup('B');
        ctx.eventSource.emit('popup', first); ctx.eventSource.emit('popup', second);
        assert.equal(first.confirmations(), 1); assert.equal(second.confirmations(), 0);
        select.options = select.options.filter(o => o.value !== 'B');
    });
    await harness.ctx.nativeDelete('B');
    const later = harness.popup('B'); harness.ctx.eventSource.emit('popup', later);
    assert.equal(later.confirmations(), 0);
});

test('failed or cancelled native deletion keeps target and always releases temporary listener', async () => {
    for (const throws of [false, true]) {
        const { ctx, select } = deleteRuntime(async () => { if (throws) throw new Error('network failed'); });
        await assert.rejects(ctx.nativeDelete('B'), throws ? /network failed/ : /취소되었거나 실패/);
        assert.deepEqual(select.options.map(o => o.value), ['A', 'B', 'C']);
        assert.equal(ctx.power_user.theme, 'A');
        assert.equal(ctx.eventSource.listenerCount('popup'), 0);
        assert.equal(vm.runInContext('dirty', ctx), false);
    }
});

test('native deletion preflight protects current/last/missing themes and unavailable host integration', async () => {
    let calls = 0;
    const { ctx, select } = deleteRuntime(() => { calls++; });
    await assert.rejects(ctx.nativeDelete('A'), /남길 테마/);
    await assert.rejects(ctx.nativeDelete('missing'), /기본 목록/);
    select.options = [{ value: 'B' }];
    await assert.rejects(ctx.nativeDelete('B'), /남길 테마/);
    delete ctx.event_types.POPUP_OPENED;
    await assert.rejects(ctx.nativeDelete('B'), /연결하지 못/);
    assert.equal(calls, 0);
});

test('missing async native delete handler rejects and restores the active name', async () => {
    const { ctx } = deleteRuntime(() => undefined);
    await assert.rejects(ctx.nativeDelete('B'), /완료를 확인하지/);
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(ctx.eventSource.listenerCount('popup'), 0);
});

test('partial batch deletion continues after failure and successful names are immediately reusable', async () => {
    const { runBatch, uniqueName, storageKey } = await import('../core.js');
    const { ctx, select } = deleteRuntime(async (ctx, select) => {
        const name = ctx.power_user.theme;
        if (name !== 'B') select.options = select.options.filter(o => o.value !== name);
    });
    const results = await runBatch(['B', 'C'], name => ctx.nativeDelete(name));
    assert.deepEqual(results.map(r => r.ok), [false, true]);
    const occupied = new Set(select.options.map(o => storageKey(o.value)));
    assert.equal(uniqueName('C', occupied), 'C');
    assert.equal(ctx.power_user.theme, 'A');
});

test('theme snapshot restores live colors and controls without changing unrelated settings', () => {
    const events = [];
    const elements = {
        'main-text-color-picker': { setAttribute: (key, value) => events.push(['color', key, value]), dispatchEvent: e => events.push(['color-event', e.detail.rgba]) },
        customCSS: { type: 'textarea' }, font_scale: { type: 'range' },
        waifuMode: { type: 'checkbox' }, enableZenSliders: { type: 'checkbox' }, media_display: { type: 'select-one' },
    };
    const ctx = runtime({
        power_user: { theme: 'A', custom_css: 'fallback', main_text_color: '#000', font_scale: 1, waifuMode: false, enableZenSliders: false, media_display: 'gallery', unrelated: 42 },
        document: { getElementById: id => elements[id] },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        $: node => ({ val: v => { node.value = v; }, prop: (k,v) => { node[k] = v; }, triggerHandler: (type, data) => events.push(['control', type, data.forced]) }),
    });
    ctx.restoreThemeSnapshot({ name: 'A', custom_css: '.unsaved{}', main_text_color: '#abc', font_scale: 1.3, waifuMode: true, enableZenSliders: 'false', media_display: 'list' });
    assert.equal(ctx.power_user.theme, 'A');
    assert.equal(ctx.power_user.unrelated, 42);
    assert.equal(ctx.power_user.enableZenSliders, 'false');
    assert.equal(elements.customCSS.value, '.unsaved{}');
    assert.equal(elements.font_scale.value, 1.3);
    assert.equal(elements.waifuMode.checked, true);
    assert.equal(elements.media_display.value, 'list');
    assert.deepEqual(events.filter(e => e[0] === 'color-event'), [['color-event', '#abc']]);
    assert.equal(events.filter(e => e[0] === 'control').length, 3);
});

// Exercise the production batch coordinator with an approved target list.
function deletionCoordinator() {
    const start = source.indexOf('    async function deleteSelected() {');
    const end = source.indexOf('\n    }', start) + 6;
    const order = [];
    const data = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    const ctx = runtime({
        themes: data, selected: new Set(['A', 'B']), status: {},
        document: { getElementById: () => ({ options: data.map(t => ({ value: t.name })) }) },
    });
    vm.runInContext(source.slice(start, end), ctx);
    ctx.el = () => ({ append() {} });
    ctx.confirm = async () => true;
    ctx.load = async () => {};
    ctx.downloadBundle = targets => order.push(['backup', ...targets.map(t => t.name)]);
    ctx.nativeApply = name => { order.push(['apply', name]); ctx.power_user.theme = name; };
    ctx.flushSettings = async () => { order.push(['save']); };
    ctx.nativeDelete = async name => { order.push(['delete', name]); };
    ctx.showReport = () => {};
    return { ctx, order };
}

test('deleting the active theme applies and saves a retained theme once before the approved batch', async () => {
    const { runBatch } = await import('../core.js');
    const { ctx, order } = deletionCoordinator(); ctx.runBatch = runBatch;
    await ctx.deleteSelected();
    assert.deepEqual(order, [['backup', 'A', 'B'], ['apply', 'C'], ['save'], ['delete', 'A'], ['delete', 'B']]);
    assert.equal(ctx.power_user.theme, 'C');
    assert.equal(ctx.selected.size, 0);
});

test('cancelled batch or failed fallback save never invokes native deletion', async () => {
    const { runBatch } = await import('../core.js');
    let { ctx, order } = deletionCoordinator(); ctx.runBatch = runBatch;
    ctx.confirm = async () => false;
    await ctx.deleteSelected(); assert.deepEqual(order, []);
    ({ ctx, order } = deletionCoordinator()); ctx.runBatch = runBatch;
    ctx.flushSettings = async () => { throw new Error('settings failed'); };
    await assert.rejects(ctx.deleteSelected(), /settings failed/);
    assert.equal(order.some(item => item[0] === 'delete'), false);
});

test('theme cache reads once across repeated opens, including an empty collection', async () => {
    for (const themes of [[{ name: 'B' }, { name: 'A' }], []]) {
        let reads = 0;
        const ctx = runtime({ fetch: async () => { reads++; return { ok: true, json: async () => ({ themes }) }; } });
        const first = await ctx.getThemeList();
        assert.equal(await ctx.getThemeList(), first);
        assert.equal(await ctx.getThemeList(), first);
        assert.equal(reads, 1);
        assert.deepEqual(Array.from(first, t => t.name), themes.map(t => t.name).sort());
    }
});

test('manual refresh updates cached content and subsequent opens reuse it', async () => {
    let themes = [{ name: 'A' }]; let reads = 0;
    const ctx = runtime({ fetch: async () => { reads++; return { ok: true, json: async () => ({ themes }) }; } });
    await ctx.getThemeList();
    themes = [{ name: 'B', custom_css: '.updated{}' }];
    const refreshed = await ctx.getThemeList(true);
    assert.equal(refreshed[0].name, 'B');
    assert.equal(refreshed[0].custom_css, '.updated{}');
    assert.equal(await ctx.getThemeList(), refreshed);
    assert.equal(reads, 2);
});

test('concurrent reads are shared and a failed request can be retried', async () => {
    let finish; let reads = 0;
    const ctx = runtime({ fetch: () => { reads++; return new Promise(resolve => { finish = resolve; }); } });
    const a = ctx.getThemeList(); const b = ctx.getThemeList();
    assert.equal(reads, 1);
    finish({ ok: false, status: 503 });
    await Promise.all([assert.rejects(a, /503/), assert.rejects(b, /503/)]);
    const c = ctx.getThemeList();
    finish({ ok: true, json: async () => ({ themes: [{ name: 'A' }] }) });
    assert.equal((await c)[0].name, 'A');
    assert.equal(reads, 2);
});

test('cache invalidation prevents a late pre-mutation read from replacing the current list', async () => {
    const pending = [];
    const ctx = runtime({ fetch: () => new Promise(resolve => pending.push(resolve)) });
    const old = ctx.getThemeList();
    ctx.invalidateThemeCache();
    const fresh = ctx.getThemeList();
    pending[1]({ ok: true, json: async () => ({ themes: [{ name: 'new' }] }) });
    await fresh;
    pending[0]({ ok: true, json: async () => ({ themes: [{ name: 'old' }] }) });
    await old;
    assert.equal((await ctx.getThemeList())[0].name, 'new');
});

test('settings reload discards the previous session cache', async () => {
    let name = 'first account'; let reads = 0;
    const ctx = runtime({ fetch: async () => { reads++; return { ok: true, json: async () => ({ themes: [{ name }] }) }; } });
    await ctx.getThemeList();
    // Avoid mounting the UI in this host-only test; keep the real cache listener.
    for (const handler of ctx.eventSource.listeners('loaded')) if (handler.name === 'mount') ctx.eventSource.removeListener('loaded', handler);
    name = 'second account'; ctx.eventSource.emit('loaded');
    assert.equal((await ctx.getThemeList())[0].name, 'second account');
    assert.equal(reads, 2);
});

test('native import and deletion invalidate cached files even when the host operation fails', async () => {
    const imported = importRuntime(async () => {});
    vm.runInContext('cachedThemes = [{name:"A"}]', imported.ctx);
    await assert.rejects(imported.ctx.nativeImport({ name: 'B' }));
    assert.equal(vm.runInContext('cachedThemes', imported.ctx), null);
    const deleted = deleteRuntime(async () => {});
    vm.runInContext('cachedThemes = [{name:"A"},{name:"B"}]', deleted.ctx);
    await assert.rejects(deleted.ctx.nativeDelete('B'));
    assert.equal(vm.runInContext('cachedThemes', deleted.ctx), null);
});

test('reopening the real manager immediately renders the cache without a loading request or swatches', async () => {
    class Node {
        constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; }
        append(...nodes) { this.children.push(...nodes); }
        replaceChildren(...nodes) { this.children = nodes; }
        setAttribute(key, value) { this.attrs[key] = value; }
        addEventListener(name, action) { this.listeners[name] = action; }
        querySelectorAll() { return this.children.flatMap(child => [child, ...child.querySelectorAll()]); }
    }
    let popup; let close; let reads = 0;
    let serverThemes = [{ name: 'Pink', custom_css: 'body{color:pink}' }];
    const ctx = runtime({
        document: { createElement: tag => new Node(tag) },
        Option: class extends Node { constructor(label, value) { super('option'); this.value = value; } },
        POPUP_TYPE: { TEXT: 1 },
        Popup: class {
            constructor(root) { this.root = root; this.dlg = { classList: { add() {} } }; popup = this; }
            show() { return new Promise(resolve => { close = resolve; }); }
        },
        $: () => ({ on() {}, off() {} }),
        fetch: async () => { reads++; return { ok: true, json: async () => ({ themes: serverThemes }) }; },
    });
    const first = ctx.openManager();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(popup.root.querySelectorAll().some(n => n.className === 'tm-theme-name' && n.textContent === 'Pink'), true);
    close(); await first;
    const second = ctx.openManager();
    const nodes = popup.root.querySelectorAll();
    assert.equal(reads, 1);
    assert.equal(nodes.some(n => n.className === 'tm-theme-name' && n.textContent === 'Pink'), true);
    assert.equal(nodes.some(n => n.className === 'tm-palette'), false);
    assert.equal(nodes.find(n => n.className === 'tm-status').textContent.includes('불러오는 중'), false);
    assert.equal(popup.root.attrs['aria-busy'], 'false');
    const checkbox = nodes.find(n => n.attrs['aria-label'] === 'Pink 선택');
    checkbox.checked = true; checkbox.listeners.change();
    const list = nodes.find(n => n.className === 'tm-list'); list.scrollTop = 80;
    serverThemes = [{ name: 'Pink' }, { name: 'Added from native menu' }];
    await ctx.getThemeList(true);
    let updatedNodes = popup.root.querySelectorAll();
    assert.equal(updatedNodes.some(n => n.textContent === 'Added from native menu'), true);
    assert.equal(updatedNodes.find(n => n.attrs['aria-label'] === 'Pink 선택').checked, true);
    assert.equal(list.scrollTop, 80);
    serverThemes = [{ name: 'Added from native menu' }];
    await ctx.getThemeList(true);
    updatedNodes = popup.root.querySelectorAll();
    assert.equal(updatedNodes.some(n => n.attrs['aria-label'] === 'Pink 선택'), false);
    assert.match(updatedNodes.find(n => n.className === 'tm-count').textContent, /0개 선택/);
    close(); await second;
});

function nativeSyncRuntime() {
    let select = { options: [{ value: 'A' }] };
    let server = [{ name: 'A' }]; let reads = 0; let fail = false;
    const observers = []; const timers = new Map(); const updates = [];
    let timerId = 0;
    const ctx = runtime({
        document: { getElementById: () => select },
        MutationObserver: class {
            constructor(callback) { this.callback = callback; observers.push(this); }
            observe(target, options) { this.target = target; this.options = options; }
            disconnect() { this.disconnected = true; }
            takeRecords() { return []; }
        },
        setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
        clearTimeout: id => timers.delete(id),
        console: { ...console, warn() {} },
        fetch: async () => { reads++; return { ok: !fail, status: fail ? 500 : 200, json: async () => ({ themes: server }) }; },
    });
    ctx.recordUpdate = (themes, error) => updates.push(error ? 'error' : Array.from(themes, t => t.name));
    vm.runInContext('refreshCachedView = recordUpdate', ctx);
    ctx.watchNativeThemes();
    return {
        ctx, observers, timers, updates, reads: () => reads,
        mutate(names) { select.options = names.map(value => ({ value })); server = names.map(name => ({ name })); observers.at(-1).callback(); },
        replaceSelect() { select = { options: [{ value: 'new select' }] }; },
        fail(value) { fail = value; },
        async flush() { for (const [id, callback] of [...timers]) { timers.delete(id); await callback(); } },
    };
}

test('successful native add/delete automatically refresh the cache and notify the open manager', async () => {
    const h = nativeSyncRuntime();
    assert.equal(h.reads(), 0);
    await h.ctx.getThemeList();
    h.mutate(['A', 'Imported']);
    assert.equal(h.timers.size, 1);
    await h.flush();
    assert.deepEqual(Array.from(await h.ctx.getThemeList(), t => t.name), ['A', 'Imported']);
    assert.equal(h.reads(), 2);
    assert.deepEqual(h.updates.at(-1), ['A', 'Imported']);
    h.mutate(['Imported']); await h.flush();
    assert.deepEqual(h.updates.at(-1), ['Imported']);
    assert.equal(h.reads(), 3);
    assert.equal(h.timers.size, 0);
});

test('selection changes, identical option rebuilds, and cancelled native operations cause no reads', async () => {
    const h = nativeSyncRuntime();
    await h.ctx.getThemeList();
    h.mutate(['A']); h.observers[0].callback();
    await h.flush();
    assert.equal(h.reads(), 1);
    assert.deepEqual(Array.from(h.observers[0].options.attributeFilter), ['value']);
});

test('rapid native mutations coalesce and opening before the timer shares the same fetch', async () => {
    const h = nativeSyncRuntime();
    await h.ctx.getThemeList();
    h.mutate(['A', 'B']); h.mutate(['A', 'B', 'C']); h.mutate(['B', 'C']);
    assert.equal(h.timers.size, 1);
    await h.ctx.getThemeList();
    await h.flush();
    assert.equal(h.reads(), 2);
    assert.deepEqual(h.updates.at(-1), ['B', 'C']);
});

test('manager batch mutations do not start per-file background reads or delayed duplicate reads', async () => {
    const h = nativeSyncRuntime();
    await h.ctx.getThemeList();
    for (const names of [['A', 'B'], ['A', 'B', 'C']]) {
        h.ctx.beginManagedThemeWrite();
        h.ctx.invalidateThemeCache();
        h.mutate(names);
        h.ctx.endManagedThemeWrite();
        h.observers[0].callback();
    }
    await h.flush();
    assert.equal(h.reads(), 1);
    await h.ctx.getThemeList();
    assert.equal(h.reads(), 2);
    assert.equal(h.timers.size, 0);
});

test('automatic refresh failures stay retryable without a polling loop', async () => {
    const h = nativeSyncRuntime();
    await h.ctx.getThemeList(); h.fail(true);
    h.mutate(['A', 'B']); await h.flush();
    assert.equal(h.updates.at(-1), 'error');
    assert.equal(h.timers.size, 0);
    h.fail(false);
    assert.equal((await h.ctx.getThemeList()).length, 2);
    assert.equal(h.reads(), 3);
});

test('native observer installation is idempotent and disconnects a replaced selector', () => {
    const h = nativeSyncRuntime(); h.ctx.watchNativeThemes();
    assert.equal(h.observers.length, 1);
    h.replaceSelect(); h.ctx.watchNativeThemes();
    assert.equal(h.observers.length, 2);
    assert.equal(h.observers[0].disconnected, true);
    assert.equal(h.reads(), 0);
});
