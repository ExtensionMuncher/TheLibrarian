/**
 * ui/treeEditor.js — Tree index viewer & editor
 *
 * Full-screen overlay showing a built index: collapsible folders, every
 * entry's label and summary, and the protection/stale flags. Editing:
 *   - rename folders
 *   - create folders
 *   - move entries between folders (native select — touch friendly)
 *   - rewrite summaries (marks them user-edited: permanently protected
 *     from regeneration; editing also clears any stale flag)
 *
 * All changes save immediately, same as the rest of the panel.
 * Touch-first: large targets, no hover-dependent controls.
 */

import { saveSettingsDebounced } from "../../../../../script.js";
import { getSettings } from "../settings.js";
import { dlog } from "../lib/debug.js";

/**
 * Open the editor for a built index.
 * @param {string} bookName
 */
export function openTreeEditor(bookName) {
    const record = getSettings().indexes?.[bookName];
    if (!record?.tree) {
        toastr.warning("No index exists for this lorebook yet.", "The Librarian");
        return;
    }

    // Only one editor at a time
    $("#libr-editor-overlay").remove();

    const $overlay = $(`
        <div id="libr-editor-overlay">
            <div id="libr-editor">
                <div class="libr-ed-header">
                    <div class="libr-ed-title"></div>
                    <div class="libr-ed-close menu_button"><i class="fa-solid fa-xmark"></i></div>
                </div>
                <div class="libr-ed-toolbar">
                    <div class="libr-ed-addfolder menu_button libr-mini-btn"><i class="fa-solid fa-folder-plus"></i> New folder</div>
                    <div class="libr-ed-legend">
                        <span><i class="fa-solid fa-user-pen"></i> your summary (protected)</span>
                        <span><i class="fa-solid fa-triangle-exclamation"></i> entry changed since summary</span>
                        <span><i class="fa-solid fa-eye-slash"></i> hide node from the index (restorable below)</span>
                    </div>
                </div>
                <div class="libr-ed-body"></div>
            </div>
        </div>
    `);

    $overlay.find(".libr-ed-title").text(bookName);
    // Swallow all pointer events at the overlay so SillyTavern's own
    // "click outside the extensions panel" handler never sees them —
    // otherwise interacting with the editor closes the whole panel.
    $overlay.on("mousedown touchstart pointerdown", (e) => {
        e.stopPropagation();
    });
    $overlay.on("click", (e) => {
        e.stopPropagation();
        if (e.target === $overlay[0]) $overlay.remove();
    });
    $overlay.find(".libr-ed-close").on("click", () => $overlay.remove());

    $overlay.find(".libr-ed-addfolder").on("click", () => {
        const name = promptFolderName("New folder name:", "");
        if (!name) return;
        if (findFolder(record, name)) {
            toastr.warning("A folder with that name already exists.", "The Librarian");
            return;
        }
        record.tree.folders.push({ name, uids: [] });
        saveSettingsDebounced();
        renderBody(record, $overlay);
    });

    // Attach to ST's dedicated top-level layer for floating UI (the same
    // place RST's Notebook lives) so the editor sits ABOVE the interface —
    // on mobile, body-level content renders underneath ST's own UI. Fall
    // back to body only if that layer is somehow absent.
    const $host = $("#movingDivs");
    if ($host.length) {
        $host.append($overlay);
    } else {
        $("body").append($overlay);
    }
    renderBody(record, $overlay);
    dlog("Tree editor opened for \"" + bookName + "\"");
}

// ─── Rendering ────────────────────────────────────────────

function renderBody(record, $overlay) {
    const $body = $overlay.find(".libr-ed-body");
    $body.empty();

    for (const folder of record.tree.folders) {
        $body.append(renderFolder(record, folder, $overlay));
    }

    if (record.tree.folders.length === 0) {
        $body.append('<div class="libr-empty">This index has no folders.</div>');
    }

    $body.append(renderExcludedSection(record, $overlay));
}

function renderExcludedSection(record, $overlay) {
    const excluded = record.excluded || {};
    const uids = Object.keys(excluded);
    if (uids.length === 0) return $();

    const $section = $('<div class="libr-ed-folder libr-ed-excluded"></div>');
    const $head = $('<div class="libr-ed-folder-head"></div>');
    const $chev = $('<i class="fa-solid fa-chevron-right libr-ed-chev"></i>');
    const $name = $('<span class="libr-ed-folder-name"><i class="fa-solid fa-eye-slash"></i> Excluded from index</span>');
    const $count = $('<span class="libr-ed-folder-count"></span>').text(uids.length + " hidden");
    $head.append($chev, $name, $count);
    $section.append($head);

    const $entries = $('<div class="libr-ed-entries" style="display:none"></div>');
    for (const uid of uids) {
        const entry = record.entries?.[uid];
        if (!entry) continue;
        const $row = $('<div class="libr-ed-entry"></div>');
        const $top = $('<div class="libr-ed-entry-top"></div>');
        $top.append($('<span class="libr-ed-entry-label"></span>').text(entry.label));
        const $restore = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-rotate-left"></i> Restore</div>');
        $top.append($('<span class="libr-ed-entry-actions"></span>').append($restore));
        $row.append($top);
        $row.append($('<div class="libr-ed-entry-summary"></div>').text(entry.summary || "(no summary)"));
        $entries.append($row);

        $restore.on("click", () => {
            const formerName = excluded[uid]?.folder || "Uncategorized";
            let target = findFolder(record, formerName) || findFolder(record, "Uncategorized");
            if (!target) {
                target = { name: "Uncategorized", uids: [] };
                record.tree.folders.push(target);
            }
            if (!target.uids.includes(uid)) target.uids.push(uid);
            delete excluded[uid];
            saveSettingsDebounced();
            renderBody(record, $overlay);
            dlog("Restored uid " + uid + " to \"" + target.name + "\"");
        });
    }
    $section.append($entries);

    $head.on("click", () => {
        $entries.toggle();
        $chev.toggleClass("fa-chevron-down fa-chevron-right");
    });

    return $section;
}

function renderFolder(record, folder, $overlay) {
    const $folder = $('<div class="libr-ed-folder"></div>');

    // Header: collapse chevron, name, count, rename
    const $head = $('<div class="libr-ed-folder-head"></div>');
    const $chev = $('<i class="fa-solid fa-chevron-down libr-ed-chev"></i>');
    const $name = $('<span class="libr-ed-folder-name"></span>').text(folder.name);
    const $count = $('<span class="libr-ed-folder-count"></span>').text(folder.uids.length + " entries");
    const $rename = $('<div class="menu_button libr-icon-btn libr-ed-rename"><i class="fa-solid fa-pen"></i></div>');
    $head.append($chev, $name, $count, $rename);
    $folder.append($head);

    const $entries = $('<div class="libr-ed-entries"></div>');
    for (const uid of folder.uids) {
        const entry = record.entries?.[uid];
        if (!entry) continue; // defensive; should not happen
        $entries.append(renderEntry(record, folder, uid, entry, $overlay));
    }
    if (folder.uids.length === 0) {
        $entries.append('<div class="libr-empty">Empty folder — move entries here, or it will be dropped at the next rebuild.</div>');
    }
    $folder.append($entries);

    // Collapse toggle (tap anywhere on the header except rename)
    $head.on("click", (e) => {
        if ($(e.target).closest(".libr-ed-rename").length) return;
        $entries.toggle();
        $chev.toggleClass("fa-chevron-down fa-chevron-right");
    });

    // Rename
    $rename.on("click", () => {
        const name = promptFolderName("Rename folder:", folder.name);
        if (!name || name === folder.name) return;
        if (findFolder(record, name)) {
            toastr.warning("A folder with that name already exists.", "The Librarian");
            return;
        }
        folder.name = name;
        saveSettingsDebounced();
        renderBody(record, $overlay);
    });

    return $folder;
}

function renderEntry(record, folder, uid, entry, $overlay) {
    const $row = $('<div class="libr-ed-entry"></div>');

    // Label line with flags + actions
    const $top = $('<div class="libr-ed-entry-top"></div>');
    const $label = $('<span class="libr-ed-entry-label"></span>').text(entry.label);
    $top.append($label);
    if (entry.userEdited) {
        $top.append('<i class="fa-solid fa-user-pen libr-flag-user" title="Your summary — protected from regeneration"></i>');
    }
    if (entry.staleSummary) {
        $top.append('<i class="fa-solid fa-triangle-exclamation libr-flag-stale" title="The lorebook entry changed after this summary was written"></i>');
    }
    const $editBtn = $('<div class="menu_button libr-icon-btn"><i class="fa-solid fa-pen"></i></div>');
    const $moveBtn = $('<div class="menu_button libr-icon-btn"><i class="fa-solid fa-folder-open"></i></div>');
    const $hideBtn = $('<div class="menu_button libr-icon-btn libr-ed-hide"><i class="fa-solid fa-eye-slash"></i></div>');
    $top.append($('<span class="libr-ed-entry-actions"></span>').append($editBtn, $moveBtn, $hideBtn));
    $row.append($top);

    // Summary line
    const $summary = $('<div class="libr-ed-entry-summary"></div>').text(entry.summary || "(no summary)");
    $row.append($summary);

    // ── Edit summary ──
    $editBtn.on("click", () => {
        if ($row.find("textarea").length) return;
        const $area = $('<textarea class="text_pole libr-ed-textarea"></textarea>').val(entry.summary || "");
        const $save = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-check"></i> Save</div>');
        const $cancelB = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-xmark"></i> Cancel</div>');
        const $controls = $('<div class="libr-ed-controls"></div>').append($save, $cancelB);
        $summary.hide();
        $row.append($area, $controls);

        const closeEdit = () => {
            $area.remove();
            $controls.remove();
            $summary.show();
        };
        $cancelB.on("click", closeEdit);
        $save.on("click", () => {
            const text = String($area.val() || "").trim().slice(0, 300);
            if (!text) {
                toastr.warning("A summary cannot be empty.", "The Librarian");
                return;
            }
            entry.summary = text;
            entry.userEdited = true;   // permanently protected from regeneration
            entry.staleSummary = false; // you just reviewed it
            saveSettingsDebounced();
            $summary.text(text);
            closeEdit();
            renderBody(record, $overlay);
            dlog("Summary edited for uid " + uid);
        });
    });

    // ── Move entry ──
    $moveBtn.on("click", () => {
        if ($row.find("select").length) return;
        const $select = $('<select class="text_pole libr-ed-moveselect"></select>');
        $select.append($("<option></option>").attr("value", "").text("Move to folder…"));
        for (const f of record.tree.folders) {
            if (f === folder) continue;
            $select.append($("<option></option>").attr("value", f.name).text(f.name));
        }
        const $cancelB = $('<div class="menu_button libr-mini-btn"><i class="fa-solid fa-xmark"></i> Cancel</div>');
        const $controls = $('<div class="libr-ed-controls"></div>').append($select, $cancelB);
        $row.append($controls);

        $cancelB.on("click", () => $controls.remove());
        $select.on("change", function () {
            const targetName = this.value;
            if (!targetName) return;
            const target = findFolder(record, targetName);
            if (!target) return;
            folder.uids = folder.uids.filter((u) => u !== uid);
            target.uids.push(uid);
            saveSettingsDebounced();
            renderBody(record, $overlay);
            dlog("Moved uid " + uid + " to \"" + targetName + "\"");
        });
    });

    // ── Hide node (move to Excluded — restorable, rebuild-proof) ──
    $hideBtn.on("click", () => {
        if (!record.excluded) record.excluded = {};
        record.excluded[uid] = { folder: folder.name };
        folder.uids = folder.uids.filter((u) => u !== uid);
        saveSettingsDebounced();
        renderBody(record, $overlay);
        dlog("Excluded uid " + uid + " (was in \"" + folder.name + "\")");
    });

    return $row;
}

// ─── Helpers ──────────────────────────────────────────────

function findFolder(record, name) {
    const lower = String(name).toLowerCase();
    return record.tree.folders.find((f) => f.name.toLowerCase() === lower) || null;
}

function promptFolderName(message, current) {
    const raw = window.prompt(message, current);
    if (raw === null) return null;
    return String(raw).trim().slice(0, 60);
}
