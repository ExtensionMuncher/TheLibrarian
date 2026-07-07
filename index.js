/**
 * index.js — The Librarian entry point
 *
 * Intelligent, tool-call-only lorebook retrieval for SillyTavern.
 * The main chat LLM browses a curated tree index of active lorebooks and
 * reads specific entries on demand — nothing is ever injected passively,
 * and normal keyword-based World Info firing is left completely untouched.
 *
 * Stage 1: settings + panel + active-lorebook detection.
 */

import { eventSource, event_types } from "../../../../scripts/events.js";
import { initSettings } from "./settings.js";
import { createPanel, renderBooks, renderProfileDropdown } from "./ui/panel.js";
import { registerLibrarianTools } from "./llm/tools.js";
import { dlog } from "./lib/debug.js";

jQuery(async () => {
    try {
        initSettings();
        createPanel();
        registerLibrarianTools();

        // Re-detect lorebooks whenever the situation they depend on changes.
        // Small debounce: several of these events can fire in bursts.
        let refreshTimer = null;
        const scheduleRefresh = (reason) => {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => {
                refreshTimer = null;
                dlog("Refreshing lorebook list (" + reason + ")");
                renderBooks();
            }, 400);
        };

        eventSource.on(event_types.CHAT_CHANGED, () => scheduleRefresh("chat changed"));

        if (event_types.WORLDINFO_SETTINGS_UPDATED) {
            eventSource.on(event_types.WORLDINFO_SETTINGS_UPDATED, () => scheduleRefresh("world info settings updated"));
        }
        if (event_types.WORLDINFO_UPDATED) {
            eventSource.on(event_types.WORLDINFO_UPDATED, () => scheduleRefresh("lorebook edited"));
        }
        if (event_types.SETTINGS_UPDATED) {
            eventSource.on(event_types.SETTINGS_UPDATED, () => {
                // Connection profiles live in settings; keep the dropdown fresh
                renderProfileDropdown();
            });
        }

        console.log("[Librarian] The Librarian loaded");
    } catch (err) {
        console.error("[Librarian] Failed to initialize:", err);
    }
});
