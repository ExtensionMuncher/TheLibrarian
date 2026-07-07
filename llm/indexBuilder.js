/**
 * llm/indexBuilder.js — Tree index builder
 *
 * Build pipeline for one lorebook:
 *   1. Load every entry; derive permanent labels (no-drops ladder).
 *   2. Decide which entries need a summary: new entries, or entries whose
 *      fingerprint changed. User-edited summaries are NEVER regenerated —
 *      if their entry changed, they are flagged staleSummary instead.
 *   3. Summarize needed entries in small batches on the index-builder
 *      profile (title + content only; keywords are never consulted).
 *   4. Organize folders. First build: the LLM proposes folders for all
 *      entries. Rebuild: existing entries KEEP their folders; only new
 *      entries are slotted in (existing folder names offered first).
 *   5. Commit atomically — nothing is saved unless every step succeeded.
 *      Cancel or failure leaves the previous index untouched.
 *
 * Every entry is guaranteed a node. Entries the LLM fails to place or
 * summarize land visibly: unplaced -> "Uncategorized" folder; a failed
 * summary aborts the build rather than silently shipping holes.
 */

import { saveSettingsDebounced } from "../../../../../script.js";
import { getSettings, getSetting, getIndexRecord, setIndexEnabled } from "../settings.js";
import { loadBookEntries } from "../data/indexStore.js";
import { makeRequest, extractJson } from "./connections.js";
import { dlog } from "../lib/debug.js";

const UNCATEGORIZED = "Uncategorized";
const REQUEST_GAP_MS = 400;          // polite gap between sequential calls
const SUMMARIZE_CONTENT_CAP = 1800;  // chars of entry content sent per entry

let buildRunning = false;

/** @returns {boolean} whether any build is currently running */
export function isBuildRunning() {
    return buildRunning;
}

/**
 * Build (or rebuild) the tree index for a lorebook.
 *
 * @param {string} bookName
 * @param {object} [opts]
 * @param {(text: string) => void} [opts.onProgress] - progress line for the UI
 * @param {() => boolean} [opts.shouldCancel] - return true to abort safely
 * @returns {Promise<{ok: boolean, message: string}>}
 */
export async function buildIndex(bookName, opts = {}) {
    const onProgress = opts.onProgress || (() => {});
    const shouldCancel = opts.shouldCancel || (() => false);

    if (buildRunning) {
        return { ok: false, message: "Another build is already running." };
    }
    const profileId = getSetting("connections.indexBuilder", "");
    if (!profileId) {
        return { ok: false, message: "Select an index-builder connection profile first." };
    }

    buildRunning = true;
    try {
        return await runBuild(bookName, profileId, onProgress, shouldCancel);
    } catch (err) {
        console.error("[Librarian] Build failed:", err);
        return { ok: false, message: "Build failed: " + (err?.message || String(err)) };
    } finally {
        buildRunning = false;
    }
}

// ─── Pipeline ─────────────────────────────────────────────

async function runBuild(bookName, profileId, onProgress, shouldCancel) {
    onProgress("Reading lorebook…");
    const loaded = await loadBookEntries(bookName);
    if (!loaded) {
        return { ok: false, message: "Could not load lorebook \"" + bookName + "\"." };
    }
    const current = loaded.map;
    if (current.size === 0) {
        return { ok: false, message: "\"" + bookName + "\" has no entries to index (disabled entries may be excluded in settings)." };
    }

    const record = getIndexRecord(bookName);
    const oldEntries = record.entries || {};
    const hadTree = !!record.tree;

    // Working copies — the live record is untouched until commit.
    /** @type {Object<string, object>} */
    const newEntries = {};
    /** @type {string[]} uids that need a fresh LLM summary */
    const toSummarize = [];
    /** @type {string[]} uids new to the index (need folder placement) */
    const newUids = [];

    const excluded = record.excluded || {};

    for (const [uid, entry] of current.entries()) {
        if (uid in excluded) {
            // Excluded node: carry its stored data for future restore, but
            // never summarize it, never place it in a folder.
            const old = oldEntries[uid];
            if (old) {
                newEntries[uid] = {
                    label: old.label || entry.label,
                    summary: old.summary || "",
                    fp: old.fp,
                    userEdited: !!old.userEdited,
                    staleSummary: !!old.staleSummary,
                };
            }
            continue;
        }
        const old = oldEntries[uid];
        if (!old) {
            // Brand new entry
            newEntries[uid] = {
                label: entry.label,
                summary: "",
                fp: entry.fp,
                userEdited: false,
                staleSummary: false,
            };
            toSummarize.push(uid);
            newUids.push(uid);
        } else if (old.fp !== entry.fp) {
            // Entry changed since last build
            if (old.userEdited) {
                // Hand-written summary: keep it, flag it, never regenerate.
                newEntries[uid] = {
                    label: entry.label,
                    summary: old.summary,
                    fp: entry.fp,
                    userEdited: true,
                    staleSummary: true,
                };
            } else {
                newEntries[uid] = {
                    label: entry.label,
                    summary: "",
                    fp: entry.fp,
                    userEdited: false,
                    staleSummary: false,
                };
                toSummarize.push(uid);
            }
        } else {
            // Unchanged: carry everything over verbatim (zero API cost)
            newEntries[uid] = {
                label: old.label || entry.label,
                summary: old.summary || "",
                fp: old.fp,
                userEdited: !!old.userEdited,
                staleSummary: !!old.staleSummary,
            };
            // Safety net: unchanged but somehow summary-less (e.g. older
            // partial data) still gets summarized rather than shipping blank.
            if (!newEntries[uid].summary && !newEntries[uid].userEdited) {
                toSummarize.push(uid);
            }
        }
    }

    // ── Phase 1: summaries in batches ──
    const batchSize = clampInt(getSetting("build.batchSize", 8), 1, 20);
    const totalToDo = toSummarize.length;
    let done = 0;

    for (let i = 0; i < toSummarize.length; i += batchSize) {
        if (shouldCancel()) return cancelled();

        const batchUids = toSummarize.slice(i, i + batchSize);
        onProgress("Summarizing " + Math.min(done + batchUids.length, totalToDo) + "/" + totalToDo + " entries…");

        const summaries = await summarizeBatch(profileId, batchUids, current);
        if (!summaries) {
            return { ok: false, message: "Summarization failed on a batch — nothing was saved. Check the profile and try again." };
        }
        for (const uid of batchUids) {
            const s = String(summaries[uid] || "").trim();
            if (!s) {
                return { ok: false, message: "The model skipped entry \"" + (current.get(uid)?.label || uid) + "\" — nothing was saved. Try again or use a stronger profile." };
            }
            newEntries[uid].summary = s.slice(0, 300);
        }
        done += batchUids.length;
        await sleep(REQUEST_GAP_MS);
    }

    if (shouldCancel()) return cancelled();

    // ── Phase 2: folder organization ──
    onProgress("Organizing folders…");

    /** @type {Array<{name: string, uids: string[]}>} */
    let folders;

    if (!hadTree) {
        // First build: organize everything
        folders = await organizeFolders(profileId, [...current.keys()], newEntries, []);
        if (!folders) {
            return { ok: false, message: "Folder organization failed — nothing was saved." };
        }
    } else {
        // Rebuild: existing entries keep their folders; prune removed uids
        folders = (record.tree.folders || []).map((f) => ({
            name: f.name,
            uids: (f.uids || []).filter((uid) => uid in newEntries),
        }));

        if (newUids.length > 0) {
            const placed = await organizeFolders(profileId, newUids, newEntries, folders.map((f) => f.name));
            if (!placed) {
                return { ok: false, message: "Folder placement for new entries failed — nothing was saved." };
            }
            mergeFolderAssignments(folders, placed);
        }
        folders = folders.filter((f) => f.uids.length > 0);
    }

    // ── No-drops guarantee: every uid ends up in exactly one folder ──
    // (excluded nodes are deliberately NOT part of the guarantee)
    enforceNoDrops(folders, Object.keys(newEntries).filter((uid) => !(uid in excluded)));

    if (shouldCancel()) return cancelled();

    // ── Commit atomically ──
    onProgress("Saving…");
    record.entries = newEntries;
    record.tree = { folders };
    // Exclusion records for entries deleted from the book itself are pruned
    for (const uid of Object.keys(excluded)) {
        if (!(uid in newEntries)) delete excluded[uid];
    }
    record.excluded = excluded;
    record.builtAt = Date.now();
    if (record.enabled === undefined || record.enabled === false) {
        // A fresh successful build turns the index on — that is why the
        // person clicked Build. Rebuilds respect the existing toggle.
        if (!hadTree) setIndexEnabled(bookName, true);
    }
    saveSettingsDebounced();

    dlog("Build committed for \"" + bookName + "\":", Object.keys(newEntries).length, "entries,", folders.length, "folders");
    return { ok: true, message: "Index built: " + Object.keys(newEntries).length + " entries in " + record.tree.folders.length + " folders." };
}

function cancelled() {
    return { ok: false, message: "Build cancelled — nothing was saved." };
}

// ─── LLM calls ────────────────────────────────────────────

/**
 * Summarize one batch of entries. Returns uid->summary map or null.
 */
async function summarizeBatch(profileId, uids, current) {
    const parts = [];
    for (const uid of uids) {
        const e = current.get(uid);
        let content = e.content.trim();
        if (content.length > SUMMARIZE_CONTENT_CAP) {
            content = content.slice(0, SUMMARIZE_CONTENT_CAP) + " …[truncated]";
        }
        parts.push("ENTRY " + uid + "\nTitle: " + (e.title || "(none)") + "\nContent:\n" + content);
    }

    const system = [
        "You are an archivist building a searchable index of a fiction lorebook.",
        "For EACH entry below, write ONE neutral sentence (max 25 words) describing what information the entry contains, so a reader can decide whether to open it.",
        "Describe the entry's contents; do not evaluate, spoil-tag, or address anyone.",
        "Respond with ONLY a JSON object mapping each entry id to its summary sentence, like {\"3\": \"…\", \"7\": \"…\"}.",
        "Include every entry id exactly once. No other text.",
    ].join("\n");

    const maxTokens = Math.min(200 + uids.length * 60, 2000);
    const raw = await makeRequest(profileId, system, parts.join("\n\n---\n\n"), maxTokens);
    if (!raw) return null;
    const json = extractJson(raw);
    if (!json) return null;

    // Normalize keys to plain string uids
    const out = {};
    for (const [k, v] of Object.entries(json)) {
        out[String(k).trim()] = v;
    }
    return out;
}

/**
 * Ask the LLM to group entries into folders.
 * @param {string} profileId
 * @param {string[]} uids - uids to place
 * @param {Object<string, object>} entries - working entries (label+summary)
 * @param {string[]} existingFolders - folder names to prefer (rebuilds)
 * @returns {Promise<Array<{name: string, uids: string[]}>|null>}
 */
async function organizeFolders(profileId, uids, entries, existingFolders) {
    const listing = uids.map((uid) => {
        const e = entries[uid];
        return uid + " | " + e.label + " — " + e.summary;
    }).join("\n");

    const sysLines = [
        "You are an archivist organizing a fiction lorebook index into topical folders (e.g. characters, locations, factions, history, items, rules).",
        "Group the entries below into clear folders. Aim for 3 to 12 folders; a very small set may use fewer.",
        "Every entry id must appear in exactly one folder. Do not invent ids. Do not rename or rewrite entries.",
    ];
    if (existingFolders.length > 0) {
        sysLines.push("PREFER these existing folders where they fit: " + existingFolders.join(", ") + ". Only create a new folder if nothing existing fits.");
    }
    sysLines.push("Respond with ONLY JSON: {\"folders\": [{\"name\": \"Folder Name\", \"uids\": [\"1\", \"2\"]}]}. No other text.");

    const maxTokens = Math.min(300 + uids.length * 12, 4000);
    const raw = await makeRequest(profileId, sysLines.join("\n"), listing, maxTokens);
    if (!raw) return null;
    const json = extractJson(raw);
    if (!json || !Array.isArray(json.folders)) return null;

    const valid = new Set(uids);
    const seen = new Set();
    const out = [];
    for (const f of json.folders) {
        if (!f || typeof f.name !== "string" || !Array.isArray(f.uids)) continue;
        const cleanUids = [];
        for (const u of f.uids) {
            const uid = String(u).trim();
            // Hallucinated or duplicated ids are dropped; first placement wins.
            if (valid.has(uid) && !seen.has(uid)) {
                seen.add(uid);
                cleanUids.push(uid);
            }
        }
        if (cleanUids.length > 0) {
            out.push({ name: f.name.trim().slice(0, 60) || UNCATEGORIZED, uids: cleanUids });
        }
    }
    // Anything the model failed to place is added by enforceNoDrops later.
    return out;
}

// ─── Folder utilities ─────────────────────────────────────

/**
 * Merge new-entry placements into the existing folder list.
 */
function mergeFolderAssignments(folders, placed) {
    for (const pf of placed) {
        const existing = folders.find((f) => f.name.toLowerCase() === pf.name.toLowerCase());
        if (existing) {
            for (const uid of pf.uids) {
                if (!existing.uids.includes(uid)) existing.uids.push(uid);
            }
        } else {
            folders.push({ name: pf.name, uids: [...pf.uids] });
        }
    }
}

/**
 * Guarantee every entry has exactly one node in the tree:
 * unplaced uids go to a visible Uncategorized folder, duplicates are
 * de-duplicated (first placement wins).
 */
function enforceNoDrops(folders, allUids) {
    const seen = new Set();
    for (const f of folders) {
        f.uids = f.uids.filter((uid) => {
            if (seen.has(uid)) return false;
            seen.add(uid);
            return true;
        });
    }
    const missing = allUids.filter((uid) => !seen.has(uid));
    if (missing.length > 0) {
        let bucket = folders.find((f) => f.name === UNCATEGORIZED);
        if (!bucket) {
            bucket = { name: UNCATEGORIZED, uids: [] };
            folders.push(bucket);
        }
        bucket.uids.push(...missing);
        dlog("No-drops: placed " + missing.length + " unassigned entries into " + UNCATEGORIZED);
    }
}

// ─── Small helpers ────────────────────────────────────────

function clampInt(value, min, max) {
    const n = parseInt(value, 10);
    if (isNaN(n)) return min;
    return Math.max(min, Math.min(max, n));
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
