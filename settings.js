/**
 * settings.js — Settings management for The Librarian
 *
 * All settings are GLOBAL (stored in extension_settings.librarian), including
 * per-lorebook index records, which are keyed by lorebook name so an index
 * follows its lorebook across every chat and character.
 *
 * Backward-compatibility rule (suite-wide): defaults are only used to FILL
 * MISSING keys. Saved values are never overwritten by defaults.
 */

import { saveSettingsDebounced } from "../../../../script.js";
import { extension_settings } from "../../../../scripts/extensions.js";

const MODULE_KEY = "librarian";

// ─── Defaults ─────────────────────────────────────────────

function getDefaultSettings() {
    return {
        enabled: true,
        debug: false,

        connections: {
            // Connection profile ID used ONLY for building tree indexes.
            // The function tools themselves run on the user's main chat model.
            indexBuilder: "",
        },

        limits: {
            // Max lorebook entries the read tool will return in a single call
            maxEntriesPerRead: 5,
            // Max characters of a single entry's content returned to the LLM
            // before truncation (protects context from one giant entry)
            maxEntryChars: 4000,
        },

        build: {
            // How many entries are summarized per LLM request during a build
            batchSize: 8,
            // Whether entries toggled OFF in ST are indexed and readable.
            // Default false: disabled entries are invisible to the Librarian
            // (not indexed, not readable) unless deliberately opted in.
            includeDisabled: false,
        },

        // Per-lorebook index records, keyed by lorebook name.
        // Stage 1 only uses { enabled }. Later stages add the tree itself,
        // per-entry fingerprints, and user-edited summary protection.
        indexes: {},
    };
}

// ─── Init ─────────────────────────────────────────────────

/**
 * Initialize settings on extension load.
 * Fills in any missing keys from defaults without touching saved values.
 */
export function initSettings() {
    if (!extension_settings[MODULE_KEY]) {
        extension_settings[MODULE_KEY] = {};
    }
    fillMissing(extension_settings[MODULE_KEY], getDefaultSettings());
    saveSettingsDebounced();
}

/**
 * Recursively copy keys from defaults into target ONLY where target has no
 * value. Existing saved values (including falsy ones like false/0/"") are
 * always preserved.
 * @param {object} target
 * @param {object} defaults
 */
function fillMissing(target, defaults) {
    for (const key of Object.keys(defaults)) {
        const defVal = defaults[key];
        if (!(key in target)) {
            // Deep-copy plain objects so defaults are never shared by reference
            target[key] = (defVal && typeof defVal === "object" && !Array.isArray(defVal))
                ? JSON.parse(JSON.stringify(defVal))
                : defVal;
        } else if (
            defVal && typeof defVal === "object" && !Array.isArray(defVal) &&
            target[key] && typeof target[key] === "object" && !Array.isArray(target[key])
        ) {
            fillMissing(target[key], defVal);
        }
        // Anything else: saved value wins, untouched.
    }
}

// ─── Accessors ────────────────────────────────────────────

/**
 * Get the whole settings object (live reference).
 * @returns {object}
 */
export function getSettings() {
    if (!extension_settings[MODULE_KEY]) {
        initSettings();
    }
    return extension_settings[MODULE_KEY];
}

/**
 * Get a setting by dot-notation path.
 * @param {string} key - e.g. "connections.indexBuilder"
 * @param {*} [defaultValue]
 * @returns {*}
 */
export function getSetting(key, defaultValue = undefined) {
    let obj = extension_settings[MODULE_KEY];
    if (!obj) return defaultValue;
    for (const part of String(key).split(".")) {
        if (obj === undefined || obj === null) return defaultValue;
        obj = obj[part];
    }
    return obj !== undefined ? obj : defaultValue;
}

/**
 * Set a setting by dot-notation path and persist.
 * @param {string} key
 * @param {*} value
 */
export function setSetting(key, value) {
    const settings = getSettings();
    const parts = String(key).split(".");
    let obj = settings;
    for (let i = 0; i < parts.length - 1; i++) {
        if (obj[parts[i]] === undefined || obj[parts[i]] === null || typeof obj[parts[i]] !== "object") {
            obj[parts[i]] = {};
        }
        obj = obj[parts[i]];
    }
    obj[parts[parts.length - 1]] = value;
    saveSettingsDebounced();
}

/**
 * Whether the extension is enabled as a whole.
 * @returns {boolean}
 */
export function isEnabled() {
    return getSetting("enabled", true);
}

// ─── Per-lorebook index records ───────────────────────────

/**
 * Get the index record for a lorebook (creates a stub if absent).
 * Stage 1 stub shape: { enabled: false }
 * @param {string} bookName
 * @returns {object}
 */
export function getIndexRecord(bookName) {
    const settings = getSettings();
    if (!settings.indexes) settings.indexes = {};
    if (!settings.indexes[bookName]) {
        // New books start with their index toggle OFF until an index exists —
        // there is nothing to enable yet.
        settings.indexes[bookName] = { enabled: false };
        saveSettingsDebounced();
    }
    return settings.indexes[bookName];
}

/**
 * Check whether a lorebook has an index record with saved tree data.
 * (Always false in Stage 1 — the builder arrives in a later stage.)
 * @param {string} bookName
 * @returns {boolean}
 */
export function hasBuiltIndex(bookName) {
    const rec = getSettings().indexes?.[bookName];
    return !!(rec && rec.tree);
}

/**
 * Toggle a lorebook's index on/off.
 * @param {string} bookName
 * @param {boolean} enabled
 */
export function setIndexEnabled(bookName, enabled) {
    const rec = getIndexRecord(bookName);
    rec.enabled = !!enabled;
    saveSettingsDebounced();
}
