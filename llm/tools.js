/**
 * llm/tools.js — The Librarian's two function tools
 *
 * Registered with ST's ToolManager (same pattern as Memory Loom's recall
 * tool) and called by the MAIN chat LLM mid-generation. Read-only, always:
 *
 *   librarian_view_index — returns the full tree index of every enabled
 *       lorebook index active in this chat (folders, entry ids, labels,
 *       one-line summaries). One-shot: the whole map in a single call.
 *
 *   librarian_read_entries — returns the full content of specific entries
 *       by id, capped by the user's retrieval limits.
 *
 * Both tools vanish entirely (shouldRegister) unless the master toggle is
 * on AND at least one active lorebook has a built, enabled index. Normal
 * keyword-based World Info firing is never touched — these are a precise
 * lookup supplement, like a web search over the lorebook.
 *
 * The disabled-entries guard is inherited automatically: reads go through
 * loadBookEntries, the single gate where excluded entries do not exist.
 */

import { isEnabled, getSetting, getSettings } from "../settings.js";
import { detectActiveLorebooks } from "../data/lorebooks.js";
import { loadBookEntries } from "../data/indexStore.js";
import { dlog } from "../lib/debug.js";

const VIEW_TOOL = "librarian_view_index";
const READ_TOOL = "librarian_read_entries";

/**
 * Register both tools. Call once on load; ST evaluates shouldRegister
 * fresh for every generation, so enablement changes apply instantly.
 */
export function registerLibrarianTools() {
    let ToolManager;
    try {
        ToolManager = window.SillyTavern?.getContext()?.ToolManager;
    } catch (e) { /* fall through */ }
    if (!ToolManager?.registerFunctionTool) {
        console.warn("[Librarian] ToolManager unavailable — ST version may not support function tools");
        return;
    }

    try { ToolManager.unregisterFunctionTool(VIEW_TOOL); } catch (e) {}
    try { ToolManager.unregisterFunctionTool(READ_TOOL); } catch (e) {}

    ToolManager.registerFunctionTool({
        name: VIEW_TOOL,
        displayName: "View Library Index",
        description: "View the index of the story's lorebook library: folders and one-line summaries of every entry, with ids. Use ONLY when the scene involves a person, place, faction, event, or lore detail you lack information on and no details were provided in context. After viewing, read specific entries with " + READ_TOOL + ".",
        stealth: false,
        parameters: {
            type: "object",
            properties: {
                book: {
                    type: "string",
                    description: "Optional: show only this lorebook's index (exact name). Omit to see the whole library.",
                },
            },
            required: [],
        },
        action: async (args) => {
            try {
                return await viewIndex(args?.book || "");
            } catch (err) {
                console.error("[Librarian] View tool error:", err);
                return "The library index could not be read.";
            }
        },
        shouldRegister: () => anyIndexActive(),
        formatMessage: () => "Consulting the library index…",
    });

    ToolManager.registerFunctionTool({
        name: READ_TOOL,
        displayName: "Read Lorebook Entries",
        description: "Read the full content of specific lorebook entries by id, from one lorebook. Use ONLY after viewing the index with " + VIEW_TOOL + ", for entries directly relevant to the current scene. Request only what you need.",
        stealth: false,
        parameters: {
            type: "object",
            properties: {
                book: {
                    type: "string",
                    description: "The lorebook name exactly as shown in the index.",
                },
                ids: {
                    type: "array",
                    items: { type: "string" },
                    description: "The entry ids to read, as shown in the index (e.g. [\"3\", \"17\"]).",
                },
            },
            required: ["book", "ids"],
        },
        action: async (args) => {
            try {
                return await readEntries(args?.book || "", args?.ids || []);
            } catch (err) {
                console.error("[Librarian] Read tool error:", err);
                return "The requested entries could not be read.";
            }
        },
        shouldRegister: () => anyIndexActive(),
        formatMessage: (args) => {
            const count = Array.isArray(args?.ids) ? args.ids.length : 0;
            return "Reading " + count + " lorebook " + (count === 1 ? "entry" : "entries") + "…";
        },
    });

    console.log("[Librarian] Function tools registered: " + VIEW_TOOL + ", " + READ_TOOL);
}

// ─── Gating ───────────────────────────────────────────────

/**
 * Get the active-in-this-chat lorebooks that have a built AND enabled index.
 * @returns {Array<{name: string, record: object}>}
 */
function getActiveIndexedBooks() {
    if (!isEnabled()) return [];
    const indexes = getSettings().indexes || {};
    const out = [];
    for (const book of detectActiveLorebooks()) {
        if (book.missing) continue;
        const rec = indexes[book.name];
        if (rec?.tree && rec.enabled) {
            out.push({ name: book.name, record: rec });
        }
    }
    return out;
}

function anyIndexActive() {
    try {
        return getActiveIndexedBooks().length > 0;
    } catch (e) {
        return false;
    }
}

// ─── View tool ────────────────────────────────────────────

async function viewIndex(bookFilter) {
    const books = getActiveIndexedBooks();
    if (books.length === 0) {
        return "No lorebook indexes are currently available.";
    }

    let selected = books;
    if (bookFilter) {
        const lower = String(bookFilter).toLowerCase();
        selected = books.filter((b) => b.name.toLowerCase() === lower);
        if (selected.length === 0) {
            return "No index named \"" + bookFilter + "\". Available lorebooks: " + books.map((b) => b.name).join(", ");
        }
    }

    const lines = [];
    lines.push("LIBRARY INDEX — folders, entry ids, and what each entry contains.");
    lines.push("To read full entries: call " + READ_TOOL + " with the lorebook name and the ids you need.");

    for (const { name, record } of selected) {
        // Live dormancy: load the book NOW so nodes for entries that are
        // currently disabled in ST (or deleted) vanish from the listing
        // immediately — no rebuild required. Excluded nodes never show.
        const loaded = await loadBookEntries(name);
        const liveUids = loaded ? new Set(loaded.map.keys()) : null;
        const excluded = record.excluded || {};

        lines.push("");
        lines.push("=== LOREBOOK: " + name + " ===");
        for (const folder of record.tree.folders || []) {
            if (!folder.uids?.length) continue;
            const visible = folder.uids.filter((uid) =>
                record.entries?.[uid] &&
                !(uid in excluded) &&
                (liveUids === null || liveUids.has(uid)));
            if (visible.length === 0) continue;
            lines.push("[" + folder.name + "]");
            for (const uid of visible) {
                const entry = record.entries[uid];
                lines.push("  (" + uid + ") " + entry.label + " — " + (entry.summary || "no summary"));
            }
        }
    }

    dlog("View tool served " + selected.length + " index(es)");
    return lines.join("\n");
}

// ─── Read tool ────────────────────────────────────────────

async function readEntries(bookName, rawIds) {
    const books = getActiveIndexedBooks();
    const lower = String(bookName).toLowerCase();
    const match = books.find((b) => b.name.toLowerCase() === lower);
    if (!match) {
        return "No available index named \"" + bookName + "\". Available lorebooks: " + (books.map((b) => b.name).join(", ") || "none") + ".";
    }

    let ids = (Array.isArray(rawIds) ? rawIds : [rawIds]).map((x) => String(x).trim()).filter(Boolean);
    if (ids.length === 0) {
        return "No entry ids were provided.";
    }

    const maxEntries = getSetting("limits.maxEntriesPerRead", 5);
    let trimNote = "";
    if (ids.length > maxEntries) {
        trimNote = "NOTE: " + ids.length + " entries requested; limit is " + maxEntries + " per call. Returning the first " + maxEntries + ".";
        ids = ids.slice(0, maxEntries);
    }

    const loaded = await loadBookEntries(match.name);
    if (!loaded) {
        return "Lorebook \"" + match.name + "\" could not be loaded.";
    }

    const maxChars = getSetting("limits.maxEntryChars", 4000);
    const parts = [];
    if (trimNote) parts.push(trimNote);

    const excluded = match.record.excluded || {};
    for (const uid of ids) {
        if (uid in excluded) {
            parts.push("ENTRY (" + uid + "): not available.");
            continue;
        }
        const entry = loaded.map.get(uid);
        if (!entry) {
            parts.push("ENTRY (" + uid + "): not found in this lorebook.");
            continue;
        }
        let content = entry.content.trim() || "(this entry has no content)";
        if (content.length > maxChars) {
            content = content.slice(0, maxChars) + "\n…[entry truncated at the configured limit]";
        }
        parts.push("ENTRY (" + uid + ") " + entry.label + ":\n" + content);
    }

    dlog("Read tool served " + ids.length + " entries from \"" + match.name + "\"");
    return parts.join("\n\n---\n\n");
}
