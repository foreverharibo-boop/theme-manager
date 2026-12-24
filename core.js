export const BUNDLE_FORMAT = 'sillytavern-theme-manager';
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_BATCH = 500;
const blockedKeys = new Set(['__proto__', 'constructor', 'prototype']);

export function nameKey(name) {
    return String(name).normalize('NFC').toLowerCase();
}

export function cleanName(value, fallback = '새 테마') {
    let name = String(value || fallback).normalize('NFC')
        .replace(/[<>:"/\\|?*\u0000-\u001f\u0080-\u009f]/g, '')
        .trim().replace(/[. ]+$/g, '');
    if (!name || /^\.+$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) name = '새 테마';
    const encoder = new TextEncoder();
    while (encoder.encode(name).length > 220) name = Array.from(name).slice(0, -1).join('');
    return name;
}

export function uniqueName(name, occupied) {
    const base = cleanName(name);
    let result = base;
    for (let i = 2; occupied.has(storageKey(result)); i++) result = `${base} (${i})`;
    occupied.add(storageKey(result));
    return result;
}

/** Mirror the server's sanitize-filename(name + '.json'), including legacy names. */
export function storageKey(name) {
    let filename = `${name}.json`.replace(/[<>:"/\\|?*\u0000-\u001f\u0080-\u009f]/g, '')
        .replace(/[. ]+$/g, '');
    if (/^\.+$/.test(filename) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(filename)) filename = '';
    const encoder = new TextEncoder();
    while (encoder.encode(filename).length > 255) filename = Array.from(filename).slice(0, -1).join('');
    return nameKey(filename);
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// getThemeObject() returns current live values, not a schema. Older imported themes
// can leave nulls, numeric flags or strings there, so do not infer known field types from it.
const themeTypes = new Map([
    ...[
        'fast_ui_mode', 'waifuMode', 'noShadows', 'timer_enabled', 'timestamps_enabled',
        'timestamp_model_icon', 'mesIDDisplay_enabled', 'hideChatAvatars_enabled',
        'message_token_count_enabled', 'expand_message_actions', 'enableZenSliders',
        'enableLabMode', 'hotswap_enabled', 'bogus_folders', 'zoomed_avatar_magnification',
        'reduced_motion', 'compact_input_area', 'show_swipe_num_all_messages', 'click_to_edit',
    ].map(key => [key, 'boolean']),
    ...[
        'blur_strength', 'shadow_width', 'font_scale', 'chat_width', 'avatar_style', 'chat_display',
    ].map(key => [key, 'number']),
    ...[
        'main_text_color', 'italics_text_color', 'underline_text_color', 'quote_text_color',
        'blur_tint_color', 'chat_tint_color', 'user_mes_blur_tint_color', 'bot_mes_blur_tint_color',
        'shadow_color', 'border_color', 'custom_css', 'toastr_position', 'media_display',
    ].map(key => [key, 'string']),
]);
const INVALID_SETTING = Symbol('invalid theme setting');
const optionalUiFlags = new Set(['enableZenSliders', 'enableLabMode']);

function normalizeSetting(value, expected) {
    if (value === null || value === undefined) return undefined;
    if (expected === 'boolean') {
        if (typeof value === 'boolean') return value;
        if (value === 0 || value === 1) return value === 1;
        if (typeof value === 'string') {
            const flag = value.trim().toLowerCase();
            if (['true', '1', 'on', 'yes'].includes(flag)) return true;
            if (['false', '0', 'off', 'no'].includes(flag)) return false;
        }
        return INVALID_SETTING;
    }
    if (expected === 'number' && typeof value === 'string') {
        const number = value.trim();
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number)) return INVALID_SETTING;
        value = Number(number);
    }
    if (!['string', 'boolean', 'number'].includes(typeof value) ||
        (expected !== 'undefined' && typeof value !== expected) ||
        (typeof value === 'number' && !Number.isFinite(value))) return INVALID_SETTING;
    return value;
}

/** Only theme fields exported by the installed ST version are imported. */
export function validateTheme(value, defaults, fallbackName, onWarning = () => {}) {
    if (!isObject(value)) throw new Error('테마가 JSON 객체가 아니에요.');
    const keys = Object.keys(defaults).filter(key => key !== 'name' && !blockedKeys.has(key));
    if (!keys.some(key => Object.hasOwn(value, key))) throw new Error('실리태번 테마 설정을 찾지 못했어요.');
    if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim())) {
        throw new Error('테마 이름이 올바르지 않아요.');
    }
    const result = { name: cleanName(value.name || fallbackName) };
    for (const key of keys) {
        const expected = themeTypes.get(key) ?? typeof defaults[key];
        // Null means unspecified: use a compatible current value, or omit the field.
        // Invalid live defaults must not reject an otherwise valid incoming theme.
        const supplied = Object.hasOwn(value, key) && value[key] != null;
        const v = normalizeSetting(supplied ? value[key] : defaults[key], expected);
        if (v === undefined) continue;
        if (v === INVALID_SETTING) {
            if (!supplied) continue;
            // UI slider modes are optional metadata. A legacy value must not block
            // the colors/CSS. Keep a valid current flag, otherwise use ST's false default.
            if (optionalUiFlags.has(key)) {
                const current = normalizeSetting(defaults[key], 'boolean');
                const keepCurrent = typeof current === 'boolean';
                result[key] = keepCurrent ? current : false;
                const label = result[key] ? '켜짐' : '꺼짐';
                onWarning(`${key}: 호환되지 않는 부가 옵션을 ${keepCurrent ? '현재 설정' : '기본값'}(${label})으로 보정했어요.`);
                continue;
            }
            throw new Error(`${key}: 설정값 형식이 올바르지 않아요.`);
        }
        if (key === 'font_scale' && (v <= 0 || v > 10)) throw new Error('글자 크기 값이 범위를 벗어났어요.');
        if (key === 'chat_width' && (v <= 0 || v > 100)) throw new Error('채팅 너비 값이 범위를 벗어났어요.');
        result[key] = v;
    }
    return result;
}

export function parseThemeFile(text, filename) {
    let parsed;
    try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('JSON 형식이 깨져 있어요.'); }
    if (isObject(parsed) && parsed.format === BUNDLE_FORMAT) {
        if (parsed.version !== 1 || !Array.isArray(parsed.themes) || !parsed.themes.length) {
            throw new Error('지원하지 않는 백업 파일이에요.');
        }
        if (parsed.themes.length > MAX_BATCH) throw new Error(`한 번에 ${MAX_BATCH}개까지 불러올 수 있어요.`);
        return parsed.themes;
    }
    if (!isObject(parsed)) throw new Error('실리태번 테마 JSON 파일을 선택해 주세요.');
    return [parsed];
}

export function makeBundle(themes, now = new Date()) {
    return { format: BUNDLE_FORMAT, version: 1, exported_at: now.toISOString(), themes };
}

/** A failed item must not abort successful neighbours. No automatic write retries. */
export async function runBatch(items, action, onProgress = () => {}) {
    const results = [];
    for (const [i, item] of items.entries()) {
        try {
            const value = await action(item, i);
            results.push({ item, ok: true, value });
        } catch (error) {
            results.push({ item, ok: false, error: error instanceof Error ? error.message : String(error) });
        }
        onProgress(i + 1, items.length);
    }
    return results;
}
