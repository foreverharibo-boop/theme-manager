export const BUNDLE_FORMAT = 'sillytavern-theme-manager';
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

/** Mirror ST getNewTheme(): fill missing fields from the current theme, copy known fields as-is. */
export function prepareTheme(value, defaults) {
    if (!isObject(value)) throw new Error('실리태번 테마 JSON 파일을 선택해 주세요.');
    if (typeof value.name !== 'string' || !value.name.trim()) {
        throw new Error('테마 이름이 없어요.');
    }
    const result = { ...defaults, name: value.name };
    for (const key of Object.keys(value)) {
        if (Object.hasOwn(result, key) && !blockedKeys.has(key)) result[key] = value[key];
    }
    return result;
}

/** Match ST importTheme(): ordinary CSS url() references do not require this prompt. */
export function needsImportConfirmation(value) {
    return typeof value.custom_css === 'string' && value.custom_css.includes('@import');
}

export function parseThemeFile(text) {
    let parsed;
    try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('JSON 형식이 깨져 있어요.'); }
    if (isObject(parsed) && parsed.format === BUNDLE_FORMAT) {
        if (parsed.version !== 1 || !Array.isArray(parsed.themes) || !parsed.themes.length) {
            throw new Error('지원하지 않는 백업 파일이에요.');
        }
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
