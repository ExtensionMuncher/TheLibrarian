/**
 * llm/connections.js — ST connection profile access + LLM request path
 *
 * Requests route through ConnectionManagerRequestService.sendRequest with
 * an explicit profile ID (suite convention) — the global active profile is
 * never touched. Includes retry with exponential backoff and a response
 * extractor that tolerates the various shapes ST backends return.
 */

import { getContext } from "../../../../extensions.js";
import { ConnectionManagerRequestService } from "../../../../extensions/shared.js";
import { dlog } from "../lib/debug.js";

/**
 * Get all available connection profiles from ST's connection manager.
 * @returns {Array<{name: string, id: string}>}
 */
export function getConnectionProfiles() {
    try {
        const ctx = getContext();
        const cm = ctx.extensionSettings?.connectionManager;
        if (!cm?.profiles) return [];
        return cm.profiles.map((p) => ({
            name: p.name || "Unnamed",
            id: p.id || p.name,
        }));
    } catch (e) {
        return [];
    }
}

/**
 * Make an LLM request on a specific connection profile.
 * Retries transient failures with exponential backoff (3 attempts).
 *
 * @param {string} profileId
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {number} [maxTokens=900]
 * @returns {Promise<string|null>} response text, or null on failure
 */
export async function makeRequest(profileId, systemPrompt, userPrompt, maxTokens = 900) {
    if (!profileId) {
        console.warn("[Librarian] No connection profile specified for LLM request");
        return null;
    }
    if (!systemPrompt && !userPrompt) {
        console.warn("[Librarian] No prompt content provided for LLM request");
        return null;
    }

    const messages = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    if (userPrompt) messages.push({ role: "user", content: userPrompt });

    const maxRetries = 3;
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            dlog("LLM request to profile \"" + profileId + "\" (attempt " + (attempt + 1) + ")");
            const response = await ConnectionManagerRequestService.sendRequest(
                profileId,
                messages,
                maxTokens,
                { includePreset: true, includeInstruct: true, stream: false },
                { max_tokens: maxTokens },
            );
            const text = extractContent(response);
            if (text !== null) return text;
            lastError = new Error("Empty or unrecognized response shape");
        } catch (err) {
            lastError = err;
            console.warn("[Librarian] LLM request attempt " + (attempt + 1) + " failed:", err);
        }
        if (attempt < maxRetries) {
            const delay = Math.min(1000 * Math.pow(2, attempt), 8000);
            await new Promise((r) => setTimeout(r, delay));
        }
    }

    console.error("[Librarian] LLM request failed after retries:", lastError);
    return null;
}

/**
 * Extract text content from the shapes ST backends return.
 * @param {*} response
 * @returns {string|null}
 */
function extractContent(response) {
    if (typeof response === "string") return response;
    if (response && typeof response === "object") {
        const choiceContent = response.choices?.[0]?.message?.content;
        if (typeof choiceContent === "string") return choiceContent;
        if (typeof response.content === "string") return response.content;
        if (typeof response.text === "string") return response.text;
    }
    return null;
}

/**
 * Pull a JSON object out of an LLM response that may be wrapped in
 * reasoning blocks, code fences, or chatter.
 * @param {string} text
 * @returns {object|null}
 */
export function extractJson(text) {
    if (!text) return null;
    let cleaned = String(text);

    // Strip reasoning blocks some local models emit
    cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "");
    // Strip code fences
    cleaned = cleaned.replace(/```(?:json)?/gi, "");

    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;

    try {
        return JSON.parse(cleaned.slice(start, end + 1));
    } catch (e) {
        dlog("JSON parse failed on LLM response");
        return null;
    }
}
