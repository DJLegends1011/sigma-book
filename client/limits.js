// SPDX-License-Identifier: AGPL-3.0-only

// Sigma Book's settings ranges and choices, loaded by both halves (the server imports ../client/limits.js),
// so one change moves both.

export const SETTING_LIMITS = Object.freeze({
    lag: Object.freeze([0, 1000]),
    window: Object.freeze([2, 500]),
    chapterTarget: Object.freeze([5, 95]),
    previous: Object.freeze([0, 50]),
    arcAfter: Object.freeze([2, 100]),
    arcLag: Object.freeze([0, 100]),
    arcTarget: Object.freeze([5, 95]),
    volumeAfter: Object.freeze([2, 100]),
    volumeLag: Object.freeze([0, 100]),
    volumeTarget: Object.freeze([5, 95]),
    temperature: Object.freeze([0, 2]),
    retries: Object.freeze([0, 5]),
});

// numbers kept to one decimal; every other number is whole
const DECIMAL = new Set(['temperature']);

export const SETTING_CHOICES = Object.freeze({
    chapterStyle: Object.freeze(['summary', 'synopsis', 'summarize', 'minimal']),
    placement: Object.freeze(['pre_history', 'none']),
    role: Object.freeze(['system', 'user', 'assistant']),
    voice: Object.freeze(['none', 'assistant']),
});

/** The longest an edited entry, a title or an own prompt may be. */
export const TEXT_MAX = 20000;

/** A numeric setting held to its range; a value that reads as no number is the fallback. */
export function settingNumber(key, value, fallback) {
    const [lo, hi] = SETTING_LIMITS[key];
    if (value === '' || value === null || value === undefined) return fallback;
    const raw = Number(value);
    if (!Number.isFinite(raw)) return fallback;
    const n = DECIMAL.has(key) ? Math.round(raw * 10) / 10 : Math.round(raw);
    return Math.min(hi, Math.max(lo, n));
}

/** A choice setting; a value that is not one of its choices is the fallback. */
export function settingChoice(key, value, fallback) {
    return SETTING_CHOICES[key].includes(value) ? value : fallback;
}

/** A switch setting: true or false as stored, the fallback for anything else. */
export function settingFlag(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
}
