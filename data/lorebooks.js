/**
 * data/lorebooks.js — Active lorebook detection
 *
 * Finds every lorebook currently in play for the open chat, tagged with
 * where it came from:
 *   - global    : selected in ST's World Info panel (Active Worlds)
 *   - character : the character card's primary lorebook
 *   - aux       : the character's additional/auxiliary lorebooks (charLore)
 *   - chat      : the chat-bound lorebook
 *   - persona   : the persona's lorebook
 *
 * Group chats are handled by walking every member character. A book linked
 * from multiple places shows every badge it earned.
 *
 * Detection reads ST state only — it never mutates anything.
 */

import { chat_metadata } from "../../../../../script.js";
import { getContext } from "../../../../extensions.js";
import {
    selected_world_info,
    world_info,
    world_names,
    loadWorldInfo,
    METADATA_KEY,
} from "../../../../world-info.js";
import { power_user } from "../../../../power-user.js";
import { dlog } from "../lib/debug.js";

/**
 * @typedef {object} DetectedBook
 * @property {string} name - Lorebook file name (without extension), as ST names it
 * @property {string[]} sources - One or more of: global, character, aux, chat, persona
 * @property {boolean} missing - True if the book is referenced but no longer exists on disk
 */

/**
 * Detect all lorebooks active for the current chat.
 * @returns {DetectedBook[]}
 */
export function detectActiveLorebooks() {
    /** @type {Map<string, Set<string>>} name -> sources */
    const found = new Map();

    const add = (name, source) => {
        const clean = String(name || "").trim();
        if (!clean) return;
        if (!found.has(clean)) found.set(clean, new Set());
        found.get(clean).add(source);
    };

    // ── 1. Global (Active Worlds) ─────────────────────────
    try {
        for (const n of selected_world_info || []) add(n, "global");
    } catch (e) {
        console.warn("[Librarian] Could not read global lorebooks:", e);
    }

    // ── 2 + 3. Character primary + aux (solo or group) ────
    try {
        const ctx = getContext();
        const chars = collectRelevantCharacters(ctx);
        for (const char of chars) {
            const primary = char?.data?.extensions?.world;
            if (primary) add(primary, "character");

            for (const extra of getAuxBooks(char)) add(extra, "aux");
        }
    } catch (e) {
        console.warn("[Librarian] Could not read character lorebooks:", e);
    }

    // ── 4. Chat-bound lorebook ────────────────────────────
    try {
        const chatBook = chat_metadata?.[METADATA_KEY];
        if (chatBook) add(chatBook, "chat");
    } catch (e) {
        console.warn("[Librarian] Could not read chat lorebook:", e);
    }

    // ── 5. Persona lorebook ───────────────────────────────
    try {
        const personaBook = power_user?.persona_description_lorebook;
        if (personaBook) add(personaBook, "persona");
    } catch (e) {
        console.warn("[Librarian] Could not read persona lorebook:", e);
    }

    // ── Assemble, flag books whose file no longer exists ──
    let allNames = [];
    try {
        allNames = world_names || [];
    } catch (e) { /* leave empty — missing flags will be skipped */ }

    const result = [];
    for (const [name, sources] of found.entries()) {
        result.push({
            name,
            sources: [...sources],
            missing: allNames.length > 0 && !allNames.includes(name),
        });
    }

    // Stable order: character books first, then aux, chat, persona, global
    const rank = (b) => {
        if (b.sources.includes("character")) return 0;
        if (b.sources.includes("aux")) return 1;
        if (b.sources.includes("chat")) return 2;
        if (b.sources.includes("persona")) return 3;
        return 4;
    };
    result.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

    dlog("Detected lorebooks:", result);
    return result;
}

/**
 * Collect the characters whose lorebooks matter right now:
 * the solo character, or every member of the open group.
 * @param {object} ctx - SillyTavern context
 * @returns {object[]}
 */
function collectRelevantCharacters(ctx) {
    const out = [];
    if (!ctx) return out;

    // Group chat: walk members
    if (ctx.groupId) {
        const group = (ctx.groups || []).find((g) => String(g.id) === String(ctx.groupId));
        for (const memberAvatar of group?.members || []) {
            const char = (ctx.characters || []).find((c) => c.avatar === memberAvatar);
            if (char) out.push(char);
        }
        return out;
    }

    // Solo chat
    const chid = ctx.characterId;
    if (chid !== undefined && chid !== null && ctx.characters?.[chid]) {
        out.push(ctx.characters[chid]);
    }
    return out;
}

/**
 * Get a character's auxiliary lorebooks from ST's charLore registry,
 * which is keyed by the character's avatar file name without extension.
 * @param {object} char
 * @returns {string[]}
 */
function getAuxBooks(char) {
    try {
        const fileName = String(char?.avatar || "").replace(/\.[^.]+$/, "");
        if (!fileName) return [];
        const entry = (world_info?.charLore || []).find((e) => e.name === fileName);
        return entry?.extraBooks || [];
    } catch (e) {
        return [];
    }
}

/**
 * Load a lorebook and return simple stats for the panel.
 * Read-only; used to prove detection sees real data.
 * @param {string} bookName
 * @returns {Promise<{total: number, enabled: number, disabled: number}|null>}
 */
export async function getBookStats(bookName) {
    try {
        const data = await loadWorldInfo(bookName);
        const entries = Object.values(data?.entries || {});
        const disabled = entries.filter((e) => e.disable).length;
        return {
            total: entries.length,
            enabled: entries.length - disabled,
            disabled,
        };
    } catch (e) {
        console.warn("[Librarian] Could not load lorebook \"" + bookName + "\":", e);
        return null;
    }
}
