import { getRequestHeaders, saveSettings, saveSettingsDebounced, eventSource, event_types, settingsReady } from '../../../../script.js';
import { power_user, getThemeObject } from '../../../power-user.js';
import { getContext } from '../../../extensions.js';
import { Popup, POPUP_TYPE, POPUP_RESULT, callGenericPopup } from '../../../popup.js';
import { nameKey, storageKey, uniqueName, prepareTheme, parseThemeFile, makeBundle, runBatch } from './core.js?v=1.0.8';

const REOPEN_KEY = 'theme-manager:reopen:v1';
let opened = false;
let dirty = false;
let refreshView = null;
// Session-only cache: opening the manager again does not reread every theme file.
let cachedThemes = null;
let themeListRequest = null;
let themeCacheRevision = 0;
let refreshCachedView = null;
let nativeThemeObserver = null;
let observedThemeSelect = null;
let observedThemeNames = '';
let nativeSyncTimer = null;
let managedThemeWrites = 0;
// A failed native import may leave a name in ST's private registry.
const reservedNames = new Set();

function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
}

function button(text, action, className = '') {
    const node = el('button', `tm-button ${className}`, text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
}

function notifyError(error) {
    console.error('[Theme Manager]', error);
    toastr.error(error instanceof Error ? error.message : String(error), '테마 매니저');
}

async function post(url, data) {
    let response;
    try {
        response = await fetch(url, {
            method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(data),
            cache: 'no-store', signal: AbortSignal.timeout(60000),
        });
    } catch {
        throw new Error('서버 응답을 확인하지 못했어요. 목록을 다시 확인해 주세요.');
    }
    if (!response.ok) throw new Error(`서버 오류 ${response.status}: 작업하지 못했어요.`);
    return response;
}

async function readThemes() {
    const response = await post('/api/settings/get', {});
    const data = await response.json();
    if (!Array.isArray(data.themes)) throw new Error('테마 목록을 읽지 못했어요.');
    return data.themes.filter(theme => theme && typeof theme.name === 'string');
}

function invalidateThemeCache() {
    cachedThemes = null;
    themeListRequest = null;
    themeCacheRevision++;
}

async function getThemeList(refresh = false) {
    if (!refresh && cachedThemes !== null) return cachedThemes;
    if (themeListRequest) return themeListRequest;
    const revision = themeCacheRevision;
    const request = readThemes().then(themes => {
        const sorted = themes.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
        // An older read must never repopulate the cache after a mutation/reset.
        if (revision !== themeCacheRevision) return getThemeList();
        cachedThemes = sorted;
        refreshCachedView?.(sorted);
        return sorted;
    }).finally(() => {
        if (themeListRequest === request) themeListRequest = null;
    });
    themeListRequest = request;
    return request;
}

function nativeThemeSignature(select) {
    return JSON.stringify(Array.from(select?.options || [], option => option.value).sort());
}

function watchNativeThemes() {
    const select = document.getElementById('themes');
    if (!select || typeof MutationObserver !== 'function' || observedThemeSelect === select) return;
    nativeThemeObserver?.disconnect();
    observedThemeSelect = select;
    observedThemeNames = nativeThemeSignature(select);
    nativeThemeObserver = new MutationObserver(() => {
        const names = nativeThemeSignature(select);
        if (names === observedThemeNames) return;
        observedThemeNames = names;
        // The manager already refreshes once after its entire import/delete batch.
        if (managedThemeWrites) return;
        invalidateThemeCache();
        if (nativeSyncTimer !== null) clearTimeout(nativeSyncTimer);
        nativeSyncTimer = setTimeout(async () => {
            nativeSyncTimer = null;
            if (managedThemeWrites) return;
            try { await getThemeList(); }
            catch (error) {
                console.warn('[Theme Manager] Automatic list refresh failed', error);
                refreshCachedView?.(null, error);
            }
        }, 150);
    });
    // Only successful native list mutations trigger reads. Selection/colour changes do not.
    nativeThemeObserver.observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['value'] });
}

function beginManagedThemeWrite() {
    managedThemeWrites++;
    if (nativeSyncTimer !== null) {
        clearTimeout(nativeSyncTimer);
        nativeSyncTimer = null;
    }
}

function endManagedThemeWrite() {
    // Consume any queued DOM records before releasing suppression of our own writes.
    nativeThemeObserver?.takeRecords();
    if (observedThemeSelect) observedThemeNames = nativeThemeSignature(observedThemeSelect);
    managedThemeWrites--;
}

function nativeApply(name) {
    const select = document.getElementById('themes');
    if (!select || !Array.from(select.options).some(option => option.value === name)) {
        throw new Error('목록 갱신 후 적용할 수 있어요.');
    }
    // Use ST's real theme handler: all theme controls and custom CSS stay in sync.
    $(select).val(name).trigger('change');
    if (power_user.theme !== name) throw new Error('테마 적용을 확인하지 못했어요.');
}

/** Use ST's existing async file handler so its private registry is updated too. */
async function nativeImport(theme) {
    const input = document.getElementById('ui_preset_import_file');
    const select = document.getElementById('themes');
    if (!input || !select || typeof DataTransfer !== 'function') {
        throw new Error('실리 기본 테마 가져오기를 연결하지 못했어요. 실리 버전을 확인해 주세요.');
    }
    if (Array.from(select.options).some(option => option.value === theme.name)) {
        throw new Error('같은 이름의 테마가 이미 있어요. 목록을 다시 읽어 주세요.');
    }
    const previousTheme = power_user.theme;
    const previousSelection = select.value;
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(theme)], `${theme.name}.json`, { type: 'application/json' }));
    beginManagedThemeWrite();
    try {
        invalidateThemeCache();
        input.files = transfer.files;
        // triggerHandler returns the native async handler's promise; dispatchEvent does not.
        const completion = $(input).triggerHandler('change');
        if (!completion || typeof completion.then !== 'function') {
            throw new Error('실리 기본 가져오기의 완료를 확인하지 못했어요. 목록을 확인해 주세요.');
        }
        await completion;
        // ST catches import errors itself. Only a newly added option confirms completion.
        if (!Array.from(select.options).some(option => option.value === theme.name)) {
            throw new Error('실리 기본 가져오기가 취소되었거나 실패했어요. 실리의 오류 안내를 확인해 주세요.');
        }
    } catch (error) {
        reservedNames.add(theme.name);
        dirty = true;
        throw error;
    } finally {
        endManagedThemeWrite();
        input.value = '';
        // Native saveTheme changes the selected name without applying the theme.
        // Preserve the current appearance, including unsaved custom CSS/settings.
        power_user.theme = previousTheme;
        select.value = previousSelection;
        saveSettingsDebounced();
    }
}

// Restore only theme controls changed by ST's automatic post-delete fallback.
// Use their normal handlers so unsaved CSS/colours and live settings stay in sync.
function restoreThemeSnapshot(snapshot) {
    const colors = {
        main_text_color: 'main-text', italics_text_color: 'italics', underline_text_color: 'underline',
        quote_text_color: 'quote', blur_tint_color: 'blur-tint', chat_tint_color: 'chat-tint',
        user_mes_blur_tint_color: 'user-mes-blur-tint', bot_mes_blur_tint_color: 'bot-mes-blur-tint',
        shadow_color: 'shadow', border_color: 'border',
    };
    const controls = {
        custom_css: ['customCSS', 'input'], chat_width: ['chat_width_slider', 'input'],
        font_scale: ['font_scale', 'input'], blur_strength: ['blur_strength', 'input'], shadow_width: ['shadow_width', 'input'],
        fast_ui_mode: ['fast_ui_mode', 'change'], waifuMode: ['waifuMode', 'change'],
        noShadows: ['noShadowsmode', 'change'], avatar_style: ['avatar_style', 'change'],
        chat_display: ['chat_display', 'change'], toastr_position: ['toastr_position', 'change'],
        timer_enabled: ['messageTimerEnabled', 'input'], timestamps_enabled: ['messageTimestampsEnabled', 'input'],
        timestamp_model_icon: ['messageModelIconEnabled', 'input'], message_token_count_enabled: ['messageTokensEnabled', 'input'],
        mesIDDisplay_enabled: ['mesIDDisplayEnabled', 'input'], hideChatAvatars_enabled: ['hideChatAvatarsEnabled', 'input'],
        expand_message_actions: ['expandMessageActions', 'input'], hotswap_enabled: ['hotswapEnabled', 'input'],
        bogus_folders: ['bogus_folders', 'input'], zoomed_avatar_magnification: ['zoomed_avatar_magnification', 'input'],
        reduced_motion: ['reduced_motion', 'input'], compact_input_area: ['compact_input_area', 'input'],
        show_swipe_num_all_messages: ['show_swipe_num_all_messages', 'input'],
        click_to_edit: ['click_to_edit', 'input'],
        // Native applyTheme only updates these values, without rebuilding sliders/reloading chat.
        enableZenSliders: ['enableZenSliders'], enableLabMode: ['enableLabMode'], media_display: ['media_display'],
    };
    const changed = Object.entries(snapshot).filter(([key, value]) => key !== 'name' && !Object.is(power_user[key], value));
    const { name, ...values } = snapshot;
    Object.assign(power_user, values);
    for (const [key, value] of changed) {
        if (colors[key]) {
            const picker = document.getElementById(`${colors[key]}-color-picker`);
            picker?.setAttribute('color', value);
            picker?.dispatchEvent(new CustomEvent('change', { detail: { rgba: value } }));
        } else if (controls[key]) {
            const [id, event] = controls[key];
            const control = document.getElementById(id);
            if (!control) continue;
            if (control.type === 'checkbox') $(control).prop('checked', value);
            else $(control).val(value);
            if (event) $(control).triggerHandler(event, { forced: true });
        }
    }
    // Keep the original values even if a UI handler normalizes its input.
    Object.assign(power_user, values);
}

/** Called only for a target already approved in the batch confirmation. */
async function nativeDelete(name) {
    const control = document.getElementById('ui-preset-delete-button');
    const select = document.getElementById('themes');
    if (!control || !select || !event_types.POPUP_OPENED) {
        throw new Error('실리 기본 테마 삭제를 연결하지 못했어요.');
    }
    if (!Array.from(select.options).some(option => option.value === name)) {
        throw new Error('삭제할 테마가 기본 목록에 없어요. 목록을 다시 확인해 주세요.');
    }
    if (power_user.theme === name || select.options.length < 2) {
        throw new Error('남길 테마를 먼저 적용해 주세요.');
    }
    const previousTheme = power_user.theme;
    const previousSelection = select.value;
    const snapshot = getThemeObject(previousTheme);
    const chat = document.getElementById('chat');
    const scrollTop = chat?.scrollTop;
    let confirmed = false;
    const onPopup = popup => {
        // Approve exactly one native confirmation for this already-approved name.
        // Unrelated dialogs and import warnings are never touched.
        if (confirmed || popup.type !== POPUP_TYPE.CONFIRM) return;
        const marker = popup.content?.querySelector('[data-i18n="Are you sure you want to delete the theme?"]');
        if (marker?.parentElement?.querySelector('b')?.textContent !== `"${name}"`) return;
        confirmed = true;
        popup.dlg.style.visibility = 'hidden';
        void popup.completeAffirmative().catch(notifyError);
    };
    eventSource.on(event_types.POPUP_OPENED, onPopup);
    beginManagedThemeWrite();
    try {
        // deleteTheme captures the name before its first await; no theme is applied here.
        invalidateThemeCache();
        power_user.theme = name;
        const completion = $(control).triggerHandler('click');
        power_user.theme = previousTheme;
        if (!completion || typeof completion.then !== 'function') {
            throw new Error('실리 기본 삭제의 완료를 확인하지 못했어요.');
        }
        await completion;
        if (Array.from(select.options).some(option => option.value === name)) {
            throw new Error('삭제가 취소되었거나 실패했어요. 실리의 오류 안내를 확인해 주세요.');
        }
        reservedNames.delete(name);
        dirty = reservedNames.size > 0;
    } finally {
        endManagedThemeWrite();
        eventSource.removeListener(event_types.POPUP_OPENED, onPopup);
        power_user.theme = previousTheme;
        try { restoreThemeSnapshot(snapshot); }
        finally {
            select.value = previousSelection;
            if (chat) chat.scrollTop = scrollTop;
            saveSettingsDebounced();
        }
    }
}

async function flushSettings() {
    let saved = false;
    const onSaved = () => { saved = true; };
    eventSource.on(event_types.SETTINGS_UPDATED, onSaved);
    try { await saveSettings(); }
    finally { eventSource.removeListener(event_types.SETTINGS_UPDATED, onSaved); }
    if (!saved) throw new Error('현재 설정을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
}

function generating() {
    const value = getContext().isGenerating;
    return typeof value === 'function' ? value() : Boolean(value);
}

function downloadBundle(themes, prefix = 'theme-backup') {
    const content = JSON.stringify(makeBundle(themes), null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const anchor = el('a');
    anchor.href = url;
    anchor.download = `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function confirm(content, okButton) {
    return await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', {
        okButton, cancelButton: '취소', allowVerticalScrolling: true,
    }) === POPUP_RESULT.AFFIRMATIVE;
}

async function reloadManager(query = '', apply = null) {
    if (generating()) throw new Error('답변 생성이 끝난 뒤 목록을 갱신해 주세요.');
    if (document.querySelector('.mes_edit_textarea')) throw new Error('수정 중인 메시지를 먼저 저장해 주세요.');
    await flushSettings();
    const context = getContext();
    const draft = document.getElementById('send_textarea')?.value || '';
    // Only transient UI state is kept here. No theme files are stored in settings.
    sessionStorage.setItem(REOPEN_KEY, JSON.stringify({
        at: Date.now(), query, apply, draft, chatId: context.getCurrentChatId?.(),
    }));
    location.reload();
}

async function openManager(initialQuery = '') {
    if (opened) return;
    opened = true;
    let themes = cachedThemes ?? [];
    let busy = false;
    let loaded = cachedThemes !== null;
    let selected = new Set();
    let popup;
    const root = el('section', 'tm-manager');
    root.setAttribute('aria-label', '테마 매니저');
    const heading = el('div', 'tm-heading');
    heading.append(el('h2', '', '테마 매니저'));
    const current = el('div', 'tm-current');
    const toolbar = el('div', 'tm-toolbar');
    const fileInput = el('input');
    fileInput.type = 'file'; fileInput.accept = '.json,application/json'; fileInput.multiple = true; fileInput.hidden = true;
    const importButton = button('＋ 여러 파일 불러오기', () => fileInput.click(), 'tm-primary');
    const refreshButton = button('목록 다시 읽기', () => void task(load));
    toolbar.append(importButton, refreshButton);
    const options = el('div', 'tm-options');
    const duplicateLabel = el('label', '', '같은 이름이 있으면');
    const duplicate = el('select');
    duplicate.setAttribute('aria-label', '같은 이름 처리');
    duplicate.append(new Option('번호 붙여 보관', 'rename'), new Option('건너뛰기', 'skip'));
    duplicateLabel.append(duplicate);
    options.append(duplicateLabel);
    const search = el('input', 'tm-search');
    search.type = 'search'; search.placeholder = '테마 이름 검색'; search.value = initialQuery;
    search.setAttribute('aria-label', '테마 이름 검색');
    const selectionBar = el('div', 'tm-selection-bar');
    const selectLabel = el('label', 'tm-check-label');
    const selectAll = el('input'); selectAll.type = 'checkbox';
    selectLabel.append(selectAll, el('span', '', '검색 결과 전체 선택'));
    const count = el('span', 'tm-count');
    selectionBar.append(selectLabel, count);
    const list = el('div', 'tm-list');
    list.setAttribute('role', 'list');
    const status = el('div', 'tm-status', loaded ? `${themes.length}개의 테마가 있어요.` : '테마를 불러오는 중…');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const report = el('details', 'tm-report'); report.hidden = true;
    const reportTitle = el('summary', '', '작업 결과 자세히');
    const reportList = el('ul'); report.append(reportTitle, reportList);
    const reloadBox = el('div', 'tm-reload');
    const reloadText = el('span', '', '불러오기에 실패한 이름의 내부 기록은 새로고침으로 정리할 수 있어요.');
    const reloadButton = button('저장 후 목록 갱신', () => void task(() => reloadManager(search.value)), 'tm-primary');
    reloadBox.append(reloadText, reloadButton);
    const footer = el('div', 'tm-footer');
    const clearButton = button('선택 해제', () => { selected.clear(); render(); });
    const exportButton = button('선택 백업', () => downloadBundle(themes.filter(t => selected.has(t.name))));
    const deleteButton = button('선택 삭제', () => void task(deleteSelected), 'tm-danger');
    footer.append(clearButton, exportButton, deleteButton);
    const footnote = el('p', 'tm-footnote', 'JSON 파일 여러 개를 선택할 수 있어요. 백업 JSON도 같은 버튼으로 복원해요.');
    root.append(heading, current, toolbar, options, search, selectionBar, list, status, report, reloadBox, footer, footnote, fileInput);

    function filtered() {
        const term = nameKey(search.value.trim());
        return themes.filter(theme => nameKey(theme.name).includes(term));
    }

    function render() {
        current.textContent = `현재 적용  ·  ${power_user.theme || '사용자 설정'}`;
        const visible = filtered();
        const scrollTop = list.scrollTop;
        count.textContent = `${visible.length} / ${themes.length}개 · ${selected.size}개 선택`;
        selectAll.checked = visible.length > 0 && visible.every(t => selected.has(t.name));
        selectAll.indeterminate = !selectAll.checked && visible.some(t => selected.has(t.name));
        list.replaceChildren();
        if (!visible.length) list.append(el('div', 'tm-empty', loaded ? (themes.length ? '검색 결과가 없어요.' : '저장된 테마가 없어요. JSON 파일을 불러와 주세요.') : '테마 목록을 불러오는 중…'));
        for (const theme of visible) {
            const row = el('div', `tm-row${theme.name === power_user.theme ? ' tm-active' : ''}`);
            row.setAttribute('role', 'listitem');
            const label = el('label', 'tm-row-label');
            const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.checked = selected.has(theme.name);
            checkbox.setAttribute('aria-label', `${theme.name} 선택`);
            checkbox.addEventListener('change', () => {
                checkbox.checked ? selected.add(theme.name) : selected.delete(theme.name);
                render();
            });
            const info = el('span', 'tm-theme-info');
            info.append(el('span', 'tm-theme-name', theme.name));
            const meta = theme.name === power_user.theme ? '사용 중' : '';
            if (meta) info.append(el('span', 'tm-theme-meta', meta));
            label.append(checkbox, info);
            const apply = button('적용', () => void task(async () => {
                nativeApply(theme.name);
                status.textContent = `${theme.name} 테마를 적용했어요.`;
            }));
            apply.setAttribute('aria-label', `${theme.name} 적용`);
            row.append(label, apply); list.append(row);
        }
        list.scrollTop = scrollTop;
        reloadBox.hidden = !dirty;
        root.querySelectorAll('button, input, select').forEach(node => { node.disabled = busy; });
        importButton.disabled = busy || !loaded;
        selectAll.disabled = busy || !visible.length;
        deleteButton.disabled = exportButton.disabled = clearButton.disabled = busy || !selected.size;
        deleteButton.textContent = selected.size ? `선택 삭제 (${selected.size})` : '선택 삭제';
        root.setAttribute('aria-busy', String(busy));
    }

    function adoptThemes(next, error = null) {
        if (busy) return;
        if (error) {
            status.textContent = '목록 자동 갱신에 실패했어요. 연결을 확인하고 목록 다시 읽기를 눌러 주세요.';
            return;
        }
        themes = next;
        selected = new Set([...selected].filter(name => themes.some(theme => theme.name === name)));
        loaded = true;
        if (report.hidden) status.textContent = `${themes.length}개의 테마가 있어요.`;
        render();
    }

    async function load(refresh = true) {
        themes = await getThemeList(refresh);
        selected = new Set([...selected].filter(name => themes.some(theme => theme.name === name)));
        loaded = true;
        status.textContent = `${themes.length}개의 테마를 불러왔어요.`;
    }

    async function task(action) {
        if (busy) return;
        busy = true; render();
        try { await action(); }
        catch (error) { status.textContent = error.message || String(error); notifyError(error); }
        finally {
            busy = false;
            if (cachedThemes !== null && cachedThemes !== themes) adoptThemes(cachedThemes);
            else render();
        }
    }

    function showReport(summary, rows) {
        status.textContent = summary;
        reportList.replaceChildren(...rows.map(text => el('li', '', text)));
        report.hidden = rows.length === 0;
        reportTitle.textContent = `작업 결과 자세히 (${rows.length})`;
    }

    async function importFiles(files) {
        if (!files.length) return;
        await load();
        const occupied = new Set([...themes.map(theme => theme.name), ...reservedNames].map(storageKey));
        const defaults = getThemeObject('');
        const candidates = [];
        const rows = [];
        let skipped = 0;
        let invalid = 0;
        for (const file of files) {
            try {
                const values = parseThemeFile(await file.text());
                for (const [index, value] of values.entries()) {
                    try {
                        const theme = prepareTheme(value, defaults);
                        if (duplicate.value === 'skip' && occupied.has(storageKey(theme.name))) {
                            skipped++; rows.push(`건너뜀 · ${file.name}: ${theme.name} (같은 이름)`); continue;
                        }
                        const previous = theme.name;
                        theme.name = uniqueName(theme.name, occupied);
                        // Keep raw fields for ST to process, including its own @import confirmation.
                        candidates.push({ theme: { ...value, name: theme.name }, source: file.name, renamed: previous !== theme.name });
                    } catch (error) { invalid++; rows.push(`실패 · ${file.name} [${index + 1}]: ${error.message}`); }
                }
            } catch (error) { invalid++; rows.push(`실패 · ${file.name}: ${error.message}`); }
        }
        const results = await runBatch(candidates, item => nativeImport(item.theme),
            (done, total) => { status.textContent = `테마 불러오는 중… ${done} / ${total}`; });
        results.forEach(result => {
            rows.push(`${result.ok ? '저장' : '실패'} · ${result.item.source} → ${result.item.theme.name}${result.ok ? (result.item.renamed ? ' (이름 중복으로 번호 추가)' : '') : `: ${result.error}`}`);
        });
        let verifyMessage = '';
        try { await load(); }
        catch { verifyMessage = ' 목록을 다시 읽지 못했어요. 연결을 확인하고 목록 갱신을 눌러 주세요.'; }
        const failed = results.filter(r => !r.ok).length + invalid;
        showReport(`저장 ${results.filter(r => r.ok).length}개 · 건너뜀 ${skipped}개 · 실패 ${failed}개.${verifyMessage}`, rows);
    }

    async function deleteSelected() {
        const names = [...selected];
        await load();
        const targets = themes.filter(theme => names.includes(theme.name));
        if (!targets.length) throw new Error('삭제할 테마가 없어요. 목록을 다시 확인해 주세요.');
        const remaining = themes.filter(theme => !names.includes(theme.name));
        if (!remaining.length) throw new Error('테마는 최소 1개를 남겨 주세요. 전체 선택에서 남길 테마를 해제하면 돼요.');
        const deletesCurrent = targets.some(t => t.name === power_user.theme);
        const nativeNames = new Set(Array.from(document.getElementById('themes')?.options || [], option => option.value));
        const fallback = remaining.find(t => nativeNames.has(t.name));
        if (deletesCurrent && !fallback) throw new Error('남길 테마를 적용할 수 있도록 목록을 먼저 갱신해 주세요.');
        const message = el('div', 'tm-confirm');
        message.append(el('h3', '', `${targets.length}개 테마를 삭제할까요?`));
        const nameList = el('ul');
        targets.forEach(theme => nameList.append(el('li', '', theme.name)));
        message.append(nameList);
        if (deletesCurrent) message.append(el('p', '', `현재 테마도 포함되어 있어요. 먼저 ${fallback.name} 테마로 변경해요.`));
        const backupLabel = el('label', 'tm-check-label tm-backup-option');
        const backup = el('input'); backup.type = 'checkbox'; backup.checked = true;
        backupLabel.append(backup, el('span', '', '삭제 전에 백업 JSON 받기'));
        message.append(backupLabel, el('p', 'tm-backup-help', '백업은 여러 파일 불러오기 버튼으로 복원할 수 있어요.'));
        if (!await confirm(message, '선택한 테마 삭제')) { status.textContent = '삭제를 취소했어요.'; return; }
        if (backup.checked) downloadBundle(targets, 'deleted-themes');
        if (deletesCurrent) {
            if (generating()) throw new Error('답변 생성이 끝난 뒤 현재 테마를 삭제해 주세요.');
            nativeApply(fallback.name);
            await flushSettings();
        }
        const results = await runBatch(targets, async theme => {
            await nativeDelete(theme.name);
            selected.delete(theme.name);
        }, (done, total) => { status.textContent = `테마 삭제 중… ${done} / ${total}`; });
        let verifyMessage = '';
        try { await load(); }
        catch { verifyMessage = ' 목록을 다시 읽지 못했어요. 연결을 확인해 주세요.'; }
        showReport(`삭제 ${results.filter(r => r.ok).length}개 · 실패 ${results.filter(r => !r.ok).length}개.${verifyMessage}`,
            results.map(r => `${r.ok ? '삭제' : '실패'} · ${r.item.name}${r.ok ? '' : `: ${r.error}`}`));
    }

    search.addEventListener('input', render);
    // Enter in search must not dismiss ST's enclosing popup.
    root.addEventListener('keydown', event => { if (event.key === 'Enter') event.stopPropagation(); });
    selectAll.addEventListener('change', () => {
        filtered().forEach(theme => selectAll.checked ? selected.add(theme.name) : selected.delete(theme.name));
        render();
    });
    fileInput.addEventListener('change', () => {
        const files = [...fileInput.files]; fileInput.value = '';
        void task(() => importFiles(files));
    });
    const onNativeChange = () => render();
    $('#themes').on('change.themeManager', onNativeChange);
    refreshView = render;
    refreshCachedView = adoptThemes;
    try {
        popup = new Popup(root, POPUP_TYPE.TEXT, '', {
            okButton: '닫기', wide: true, allowVerticalScrolling: false,
            onClosing: () => !busy,
        });
        popup.dlg.classList.add('tm-dialog');
        render();
        const showing = popup.show();
        if (!loaded) await task(() => load(false));
        await showing;
    } catch (error) { notifyError(error); }
    finally {
        $('#themes').off('change.themeManager', onNativeChange);
        refreshView = null; refreshCachedView = null; opened = false;
    }
}

function mount() {
    watchNativeThemes();
    if (document.getElementById('tm-settings')) return;
    const settings = document.getElementById('extensions_settings');
    if (!settings) return;
    const wrapper = el('div'); wrapper.id = 'tm-settings';
    const details = el('details', 'tm-settings-details');
    details.append(el('summary', '', '🎨 테마 매니저'));
    const open = button('테마 관리 열기', () => void openManager());
    details.append(el('p', '', '여러 파일 불러오기 · 선택 삭제 · 테마 적용'), open);
    wrapper.append(details); settings.append(wrapper);
    const nativeSelect = document.getElementById('themes');
    if (nativeSelect) {
        const shortcut = button('🎨 테마 관리', () => void openManager(), 'menu_button tm-shortcut');
        shortcut.id = 'tm-shortcut'; nativeSelect.insertAdjacentElement('afterend', shortcut);
    }
    let resume;
    try {
        resume = JSON.parse(sessionStorage.getItem(REOPEN_KEY) || 'null');
        sessionStorage.removeItem(REOPEN_KEY);
    } catch { /* Browser storage may be unavailable. Normal management still works. */ }
    if (resume && Date.now() - resume.at < 120000) {
        const restore = async () => {
            try {
                if (resume.apply) nativeApply(resume.apply);
                const input = document.getElementById('send_textarea');
                if (input && !input.value && resume.draft && getContext().getCurrentChatId?.() === resume.chatId) {
                    input.value = resume.draft; input.dispatchEvent(new Event('input', { bubbles: true }));
                }
                await openManager(resume.query || '');
            } catch (error) { notifyError(error); }
        };
        // APP_READY occurs after the initial chat has been restored.
        eventSource.once(event_types.APP_READY, () => { void restore(); });
    }
}

if (settingsReady) mount();
else eventSource.once(event_types.SETTINGS_LOADED, mount);

if (event_types.THEME_UPDATED) eventSource.on(event_types.THEME_UPDATED, () => refreshView?.());

// A settings/account reload must not reuse the previous session list.
eventSource.on(event_types.SETTINGS_LOADED, invalidateThemeCache);
