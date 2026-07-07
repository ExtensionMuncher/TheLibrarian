/**
 * data/indexStore.js — Index record helpers + stale detection
 *
 * An index record (stored globally in settings, keyed by lorebook name):
 * {
 *   enabled: bool,          // per-book toggle (only meaningful once built)
 *   builtAt: number,        // timestamp of last successful build
 *   tree: {
 *     folders: [ { name: string, uids: string[] } ]
 *   },
 *   entries: {
 *     [uid]: {
 *       label: string,        // permanent node label (title-based fallback ladder)
 *       summary: string,      // one-line summary shown in the index
 *       fp: string,           // fingerprint of title+content at summarize time
 *       userEdited: bool,     // summary was hand-edited — NEVER overwritten
 *       staleSummary: bool,   // entry changed after a user-edited summary
 *     }
 *   }
 * }
 */

import { loadWorldInfo } from "../../../../world-info.js";
import { fingerprintEntry } from "../lib/hash.js";
import { getSettings, getSetting } from "../settings.js";
import { dlog } from "../lib/debug.js";

/**
 * Derive the permanent node label for a raw lorebook entry.
 * The no-drops fallback ladder: title -> first content line -> Untitled.
 * Keywords play no role, by design.
 * @param {object} entry - raw ST lorebook entry
 * @returns {string}
 */
export function deriveLabel(entry) {
    const title = String(entry?.comment || "").trim();
    if (title) return title.slice(0, 80);

    const firstLine = String(entry?.content || "")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.length > 0);
    if (firstLine) {
        return firstLine.length > 60 ? firstLine.slice(0, 57) + "..." : firstLine;
    }

    return "Untitled (entry " + String(entry?.uid) + ")";
}

/**
 * Load a lorebook's raw entries as a uid-keyed map of simplified objects.
 *
 * THE DISABLED-ENTRY GUARD LIVES HERE. This is the one gate through which
 * entries reach the builder, the stale detector, and the read tool. When
 * "Include disabled entries" is off (the default), entries toggled off in
 * ST simply do not exist to the Librarian — not indexed, not readable.
 *
 * @param {string} bookName
 * @returns {Promise<{map: Map<string, object>, excludedDisabled: number}|null>}
 */
export async function loadBookEntries(bookName) {
    try {
        const data = await loadWorldInfo(bookName);
        if (!data?.entries) return null;
        const includeDisabled = !!getSetting("build.includeDisabled", false);
        const map = new Map();
        let excludedDisabled = 0;
        for (const raw of Object.values(data.entries)) {
            if (raw.disable && !includeDisabled) {
                excludedDisabled++;
                continue;
            }
            const uid = String(raw.uid);
            const title = String(raw.comment || "");
            const content = String(raw.content || "");
            map.set(uid, {
                uid,
                title,
                content,
                label: deriveLabel(raw),
                fp: fingerprintEntry(title, content),
            });
        }
        return { map, excludedDisabled };
    } catch (e) {
        console.warn("[Librarian] Could not load entries for \"" + bookName + "\":", e);
        return null;
    }
}

/**
 * Compare a lorebook's current state against its stored index.
 * @param {string} bookName
 * @returns {Promise<{built: boolean, isStale: boolean, added: string[], changed: string[], removed: string[], total: number}|null>}
 *          null if the book itself could not be loaded.
 */
export async function computeStaleness(bookName) {
    const loaded = await loadBookEntries(bookName);
    if (!loaded) return null;
    const current = loaded.map;

    const record = getSettings().indexes?.[bookName];
    const result = {
        built: !!(record && record.tree),
        isStale: false,
        added: [],
        changed: [],
        removed: [],
        total: current.size,
        excludedDisabled: loaded.excludedDisabled,
    };
    if (!result.built) return result;

    const indexed = record.entries || {};
    const excluded = record.excluded || {};

    for (const [uid, entry] of current.entries()) {
        if (uid in excluded) continue; // excluded nodes never make an index stale
        if (!(uid in indexed)) {
            result.added.push(uid);
        } else if (indexed[uid].fp !== entry.fp) {
            result.changed.push(uid);
        }
    }
    for (const uid of Object.keys(indexed)) {
        if (uid in excluded) continue;
        if (!current.has(uid)) result.removed.push(uid);
    }

    result.isStale = result.added.length > 0 || result.changed.length > 0 || result.removed.length > 0;
    dlog("Staleness for \"" + bookName + "\":", result);
    return result;
}
