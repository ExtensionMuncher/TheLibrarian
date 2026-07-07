/**
 * ui/panel.js — The Librarian settings panel
 *
 * Stage 2: live index building.
 *   - master toggle, index-builder profile picker, batch size
 *   - detected lorebooks with source badges, entry counts
 *   - index status with stale detection (new/changed/removed counts)
 *   - Build / Update with progress line and Cancel
 *   - per-book index toggles (unlock once an index exists)
 *
 * Touch-first: every disabled control shows a visible caption explaining
 * why — no hover-only tooltips (primary target device has no hover).
 */

import { saveSettingsDebounced } from "../../../../../script.js";
import {
    isEnabled,
    getSetting,
    setSetting,
    getSettings,
    getIndexRecord,
    setIndexEnabled,
    hasBuiltIndex,
} from "../settings.js";
import { detectActiveLorebooks } from "../data/lorebooks.js";
import { computeStaleness } from "../data/indexStore.js";
import { getConnectionProfiles } from "../llm/connections.js";
import { buildIndex, isBuildRunning } from "../llm/indexBuilder.js";
import { openTreeEditor } from "./treeEditor.js";
import { dlog } from "../lib/debug.js";

const SOURCE_LABELS = {
    global: { label: "Global", cls: "libr-badge-global" },
    character: { label: "Character", cls: "libr-badge-character" },
    aux: { label: "Aux", cls: "libr-badge-aux" },
    chat: { label: "Chat", cls: "libr-badge-chat" },
    persona: { label: "Persona", cls: "libr-badge-persona" },
};

let cancelRequested = false;

/**
 * Create and attach the panel. Call once on load.
 */
export function createPanel() {
    const $container = $(`
        <div id="librarian_container" class="extension_container">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>The Librarian</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="libr-shell">

                        <div class="libr-row libr-master-row">
                            <label class="checkbox_label" for="libr-enabled">
                                <input type="checkbox" id="libr-enabled">
                                <span>Enable The Librarian</span>
                            </label>
                        </div>

                        <div class="libr-section">
                            <div class="libr-section-title"><i class="fa-solid fa-plug"></i> Index Builder Profile</div>
                            <div class="libr-hint">The only connection profile this extension uses. It writes tree indexes; lookups run on your main chat model via function calling.</div>
                            <div class="libr-row">
                                <select id="libr-profile" class="text_pole libr-select"></select>
                                <div id="libr-profile-refresh" class="menu_button libr-icon-btn" title="Refresh profile list"><i class="fa-solid fa-rotate"></i></div>
                            </div>
                            <div class="libr-row">
                                <label class="libr-limit-label" for="libr-batch-size">Entries per build request</label>
                                <input type="number" id="libr-batch-size" class="text_pole libr-num" min="1" max="20" step="1">
                            </div>
                            <div class="libr-row">
                                <label class="checkbox_label" for="libr-include-disabled">
                                    <input type="checkbox" id="libr-include-disabled">
                                    <span>Include disabled entries</span>
                                </label>
                            </div>
                            <div class="libr-hint">Off (default): entries toggled off in ST are invisible to the Librarian — not indexed, not readable. Changing this makes existing indexes stale until updated.</div>
                        </div>

                        <div class="libr-section">
                            <div class="libr-section-title">
                                <i class="fa-solid fa-book"></i> Active Lorebooks
                                <div id="libr-books-refresh" class="menu_button libr-icon-btn" title="Re-detect active lorebooks"><i class="fa-solid fa-rotate"></i></div>
                            </div>
                            <div class="libr-hint">Every lorebook active in this chat, and where it comes from. Index data is saved globally per lorebook.</div>
                            <div id="libr-books"></div>
                        </div>

                        <div class="libr-section">
                            <div class="libr-section-title"><i class="fa-solid fa-sliders"></i> Retrieval Limits</div>
                            <div class="libr-row">
                                <label class="libr-limit-label" for="libr-max-entries">Max entries per read call</label>
                                <input type="number" id="libr-max-entries" class="text_pole libr-num" min="1" max="20" step="1">
                            </div>
                            <div class="libr-row">
                                <label class="libr-limit-label" for="libr-max-chars">Max characters per entry</label>
                                <input type="number" id="libr-max-chars" class="text_pole libr-num" min="500" max="20000" step="100">
                            </div>
                        </div>

                        <div class="libr-row">
                            <label class="checkbox_label" for="libr-debug">
                                <input type="checkbox" id="libr-debug">
                                <span>Debug logging</span>
                            </label>
                        </div>

                    </div>
                </div>
            </div>
        </div>
    `);

    const $target = $("#extensions_settings");
    if ($target.length) {
        $target.append($container);
    } else {
        console.error("[Librarian] #extensions_settings not found; appending to body as fallback");
        $("body").append($container);
    }

    bindControls($container);
    renderProfileDropdown();
    renderBooks();

    return $container;
}

// ─── Control binding ──────────────────────────────────────

function bindControls($container) {
    const $enabled = $container.find("#libr-enabled");
    $enabled.prop("checked", isEnabled());
    $enabled.on("change", function () {
        setSetting("enabled", this.checked);
        dlog("Master toggle:", this.checked);
    });

    $container.find("#libr-profile").on("change", function () {
        setSetting("connections.indexBuilder", this.value || "");
        dlog("Index builder profile:", this.value);
        renderBooks();
    });

    $container.find("#libr-profile-refresh").on("click", renderProfileDropdown);
    $container.find("#libr-books-refresh").on("click", renderBooks);

    const $batchSize = $container.find("#libr-batch-size");
    $batchSize.val(getSetting("build.batchSize", 8));
    $batchSize.on("change", function () {
        const v = clampInt(this.value, 1, 20, 8);
        this.value = v;
        setSetting("build.batchSize", v);
    });

    const $maxEntries = $container.find("#libr-max-entries");
    $maxEntries.val(getSetting("limits.maxEntriesPerRead", 5));
    $maxEntries.on("change", function () {
        const v = clampInt(this.value, 1, 20, 5);
        this.value = v;
        setSetting("limits.maxEntriesPerRead", v);
    });

    const $maxChars = $container.find("#libr-max-chars");
    $maxChars.val(getSetting("limits.maxEntryChars", 4000));
    $maxChars.on("change", function () {
        const v = clampInt(this.value, 500, 20000, 4000);
        this.value = v;
        setSetting("limits.maxEntryChars", v);
    });

    const $includeDisabled = $container.find("#libr-include-disabled");
    $includeDisabled.prop("checked", getSetting("build.includeDisabled", false));
    $includeDisabled.on("change", function () {
        setSetting("build.includeDisabled", this.checked);
        renderBooks();
    });

    const $debug = $container.find("#libr-debug");
    $debug.prop("checked", getSetting("debug", false));
    $debug.on("change", function () {
        setSetting("debug", this.checked);
    });
}

function clampInt(value, min, max, fallback) {
    const n = parseInt(value, 10);
    if (isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

// ─── Profile dropdown ─────────────────────────────────────

export function renderProfileDropdown() {
    const $select = $("#libr-profile");
    if (!$select.length) return;

    const saved = getSetting("connections.indexBuilder", "");
    const profiles = getConnectionProfiles();

    $select.empty();
    $select.append($("<option></option>").attr("value", "").text("— Select a profile —"));

    let savedStillExists = false;
    for (const p of profiles) {
        $select.append($("<option></option>").attr("value", p.id).text(p.name));
        if (p.id === saved) savedStillExists = true;
    }

    if (saved && !savedStillExists) {
        $select.append($("<option></option>").attr("value", saved).text("(missing) " + saved));
    }

    $select.val(saved);
    dlog("Profile dropdown rendered:", profiles.length, "profiles");
}

// ─── Lorebook list ────────────────────────────────────────

export function renderBooks() {
    const $list = $("#libr-books");
    if (!$list.length) return;

    const books = detectActiveLorebooks();
    $list.empty();

    if (books.length === 0) {
        $list.append('<div class="libr-empty">No active lorebooks detected in this chat.</div>');
        return;
    }

    for (const book of books) {
        $list.append(renderBookCard(book));
    }
}

function renderBookCard(book) {
    const rec = getIndexRecord(book.name);
    const built = hasBuiltIndex(book.name);

    const $card = $('<div class="libr-book"></div>');

    // Row 1: name + per-book index toggle
    const $top = $('<div class="libr-book-top"></div>');
    const $name = $('<div class="libr-book-name"></div>').text(book.name);
    if (book.missing) {
        $name.append(' <i class="fa-solid fa-triangle-exclamation libr-missing" title="This lorebook is referenced but its file was not found"></i>');
    }
    $top.append($name);

    const $toggleLabel = $('<label class="checkbox_label libr-book-toggle"><input type="checkbox"><span>Index on</span></label>');
    const $toggle = $toggleLabel.find("input");
    $toggle.prop("checked", !!rec.enabled);
    $toggle.prop("disabled", !built);
    $toggle.on("change", function () {
        setIndexEnabled(book.name, this.checked);
        dlog("Index toggle for \"" + book.name + "\":", this.checked);
    });
    $top.append($toggleLabel);
    $card.append($top);

    // Row 2: source badges + entry counts
    const $meta = $('<div class="libr-book-meta"></div>');
    for (const src of book.sources) {
        const info = SOURCE_LABELS[src] || { label: src, cls: "" };
        $meta.append($('<span class="libr-badge"></span>').addClass(info.cls).text(info.label));
    }
    const $stats = $('<span class="libr-book-stats">checking…</span>');
    $meta.append($stats);
    $card.append($meta);

    // Row 3: index status + actions
    const $bottom = $('<div class="libr-book-bottom"></div>');
    const $status = $('<span class="libr-status libr-status-none">checking index…</span>');
    $bottom.append($status);

    const $build = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-hammer"></i> <span>Build</span></div>');
    const $cancel = $('<div class="menu_button libr-mini-btn libr-cancel" style="display:none"><i class="fa-solid fa-stop"></i> Cancel</div>');
    const $edit = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-pen"></i> Edit</div>');
    if (!built) $edit.addClass("libr-disabled");
    $edit.on("click", () => openTreeEditor(book.name));

    const $delete = $('<div class="menu_button libr-mini-btn libr-delete"><i class="fa-solid fa-trash"></i> Delete</div>');
    if (!built) $delete.addClass("libr-disabled");
    $delete.on("click", () => {
        if (isBuildRunning()) {
            toastr.warning("Wait for the running build to finish first.", "The Librarian");
            return;
        }
        const sure = window.confirm(
            "Delete the index for \"" + book.name + "\"?\n\n" +
            "This erases the tree, all summaries INCLUDING ones you hand-edited, and turns the index off. " +
            "The lorebook itself is not touched. This cannot be undone."
        );
        if (!sure) return;
        delete getSettings().indexes[book.name];
        saveSettingsDebounced();
        toastr.success("Index for \"" + book.name + "\" deleted.", "The Librarian");
        renderBooks();
    });

    $bottom.append($build).append($cancel).append($edit).append($delete);
    $card.append($bottom);

    // Visible captions instead of hover tooltips (touch-first)
    const $caption = $('<div class="libr-caption"></div>');
    $card.append($caption);
    if (!built) {
        $caption.text("Index toggle, Edit, and Delete unlock after the first successful build.");
    } else {
        $caption.text("Rebuild/Update is smart: keeps folders and your edited summaries. Delete then Build for a clean slate.");
    }

    // Async: entry counts + staleness in ONE lorebook load path
    fillCardStatus(book, rec, $stats, $status, $build);

    // Build / Update handler
    $build.on("click", async () => {
        if (isBuildRunning()) {
            toastr.warning("Another index build is already running.", "The Librarian");
            return;
        }
        if (!getSetting("connections.indexBuilder", "")) {
            toastr.warning("Select an index-builder connection profile first.", "The Librarian");
            return;
        }
        if (book.missing) {
            toastr.error("This lorebook's file was not found.", "The Librarian");
            return;
        }

        cancelRequested = false;
        setBuildingUi(true);
        $build.hide();
        $cancel.show();
        $status.removeClass("libr-status-ok libr-status-stale").addClass("libr-status-busy");

        const result = await buildIndex(book.name, {
            onProgress: (text) => $status.text(text),
            shouldCancel: () => cancelRequested,
        });

        setBuildingUi(false);
        if (result.ok) {
            toastr.success(result.message, "The Librarian");
        } else {
            toastr.warning(result.message, "The Librarian");
        }
        renderBooks();
    });

    $cancel.on("click", () => {
        cancelRequested = true;
        $cancel.addClass("libr-disabled");
        $status.text("Cancelling after current request…");
    });

    return $card;
}

/**
 * Load the book once and fill entry counts + staleness status.
 */
async function fillCardStatus(book, rec, $stats, $status, $build) {
    if (book.missing) {
        $stats.text("file not found");
        $status.text("No index possible");
        $build.addClass("libr-disabled");
        return;
    }

    const staleness = await computeStaleness(book.name);
    if (!staleness) {
        $stats.text("could not load");
        $status.text("No index possible");
        $build.addClass("libr-disabled");
        return;
    }

    let statsText = staleness.total + " entries";
    if (staleness.excludedDisabled > 0) {
        statsText += " (" + staleness.excludedDisabled + " disabled, excluded)";
    }
    $stats.text(statsText);

    if (!staleness.built) {
        $status.text("No index yet");
        $build.find("span").text("Build");
        return;
    }

    if (!staleness.isStale) {
        $status.removeClass("libr-status-none").addClass("libr-status-ok").text("Index: up to date");
        $build.find("span").text("Rebuild");
        return;
    }

    const bits = [];
    if (staleness.added.length) bits.push(staleness.added.length + " new");
    if (staleness.changed.length) bits.push(staleness.changed.length + " changed");
    if (staleness.removed.length) bits.push(staleness.removed.length + " removed");
    $status.removeClass("libr-status-none").addClass("libr-status-stale").text("Index: stale — " + bits.join(", "));
    $build.find("span").text("Update");
}

/**
 * While a build runs, lock every other build button so exactly one
 * build can run at a time.
 */
function setBuildingUi(building) {
    const $buttons = $("#libr-books .libr-mini-btn").not(".libr-cancel");
    if (building) {
        $buttons.addClass("libr-disabled");
    } else {
        $buttons.removeClass("libr-disabled");
    }
}
