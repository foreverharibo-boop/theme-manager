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

/** Only theme fields exported by the installed ST version are imported. */
export function validateTheme(value, defaults, fallbackName) {
    if (!isObject(value)) throw new Error('테마가 JSON 객체가 아니에요.');
    const keys = Object.keys(defaults).filter(key => key !== 'name' && !blockedKeys.has(key));
    if (!keys.some(key => Object.hasOwn(value, key))) throw new Error('실리태번 테마 설정을 찾지 못했어요.');
    if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim())) {
        throw new Error('테마 이름이 올바르지 않아요.');
    }
    const result = { name: cleanName(value.name || fallbackName) };
    for (const key of keys) {
        const v = Object.hasOwn(value, key) ? value[key] : defaults[key];
        if (v === undefined) continue;
        const expected = typeof defaults[key];
        if (v === null || !['string', 'boolean', 'number'].includes(typeof v) ||
            (expected !== 'undefined' && typeof v !== expected) ||
            (typeof v === 'number' && !Number.isFinite(v))) {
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
