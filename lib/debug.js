/**
 * lib/debug.js — Debug logging helper
 * Logs to console only when the debug setting is enabled.
 */

import { getSetting } from "../settings.js";

/**
 * Debug log. No-op unless Settings > Debug logging is on.
 * @param {...*} args
 */
export function dlog(...args) {
    try {
        if (getSetting("debug", false)) {
            console.log("[Librarian]", ...args);
        }
    } catch (e) {
        // Settings not ready yet — stay silent
    }
}
