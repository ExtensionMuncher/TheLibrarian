/**
 * lib/hash.js — Content fingerprinting
 *
 * Produces a short, stable fingerprint of a lorebook entry's title +
 * content. Used to detect which entries changed since the index was
 * built, so rebuilds only re-summarize what actually changed.
 *
 * FNV-1a: fast, dependency-free, and collision-resistant enough for
 * "did this text change" checks (this is not a security context).
 */

/**
 * Fingerprint an entry's identifying text.
 * @param {string} title
 * @param {string} content
 * @returns {string} short hex fingerprint
 */
export function fingerprintEntry(title, content) {
    const text = String(title || "") + "\u0000" + String(content || "");
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        // 32-bit FNV prime multiply, kept in uint32 range
        hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
}
