# The Librarian

**The Librarian** is a lightweight SillyTavern extension for tool-call-based lorebook retrieval.

It is inspired by the general idea behind **TunnelVision**: give the model a way to deliberately look up lore instead of flooding the prompt with every possible entry. The Librarian keeps the concept smaller and more direct: it builds a readable tree index for your active lorebooks, then exposes function tools so the main chat model can browse the index and read only the entries it actually needs.

It does **not** replace SillyTavern World Info. Normal keyword-based lorebook activation still works exactly as usual. The Librarian is an optional lookup layer on top.

## What it does

The Librarian gives your main chat model two tools:

- `librarian_view_index` — shows a folder-style index of enabled lorebook entries, including entry IDs, labels, and short summaries.
- `librarian_read_entries` — reads the full content of specific lorebook entries by ID.

The intended workflow is:

1. You build an index for one or more active lorebooks.
2. During generation, the main model can view the index when it needs a lore detail.
3. It can then read only the specific entries that are relevant to the scene.
4. The rest of the lorebook stays out of context unless requested.

This makes The Librarian useful for large lorebooks, setting references, character files, factions, locations, timelines, and other material that is too bulky to inject passively every turn.

## Design goals

- **Lightweight retrieval** — no constant sidecar calls during normal chat.
- **Tool-call only** — lore is retrieved when the main model asks for it.
- **No passive prompt bloat** — nothing is injected just because it exists.
- **No keyword disruption** — SillyTavern's normal World Info behavior is left untouched.
- **Active-lorebook aware** — detects lorebooks currently attached to the chat, character, persona, group, or global World Info selection.
- **Editable index** — folders and summaries can be cleaned up manually after the LLM builds them.
- **Mobile-friendly controls** — large buttons and touch-friendly editor UI.

## Requirements

- A recent SillyTavern build with extension support.
- SillyTavern function/tool calling support through `ToolManager`.
- A main chat model/backend that can use function tools.
- At least one Connection Manager profile for building indexes.

The index builder model does not have to be the same model you use for roleplay. The Librarian uses the selected **Index Builder Profile** only when building or updating the tree index. Retrieval during chat happens through the main chat model's tool calls.

## Installation

1. Download or clone this repository.
2. Place the extension folder in your SillyTavern extensions directory, for example:

   ```text
   SillyTavern/public/scripts/extensions/third-party/TheLibrarian
   ```

3. Restart or refresh SillyTavern.
4. Open **Extensions** and expand **The Librarian** panel.

## Quick setup

1. Enable **The Librarian** in the extension panel.
2. Choose an **Index Builder Profile**.
3. Open a chat that has one or more active lorebooks.
4. In **Active Lorebooks**, find the book you want.
5. Click **Build** to generate its index.
6. Once the index exists, enable that lorebook's index toggle.
7. Start chatting with a tool-capable main model.

When the model needs lore, it can call `librarian_view_index`, then call `librarian_read_entries` for the exact entries it wants.

## Active lorebook detection

The Librarian detects lorebooks from several SillyTavern sources:

- Global / active World Info books
- Character primary lorebook
- Character auxiliary lorebooks
- Group chat member lorebooks
- Chat-bound lorebook
- Persona lorebook

Each detected book is shown with badges so you can see why it is active.

Index records are stored globally by lorebook name. If the same lorebook is used in multiple chats, its index follows it.

## Building an index

When you build an index, The Librarian:

1. Loads the lorebook entries.
2. Derives a stable label for each entry.
3. Sends entries to the selected Index Builder Profile in batches.
4. Creates one-sentence summaries for each entry.
5. Groups entries into topical folders.
6. Saves the index into extension settings.

The builder is meant to be cheap and practical, not a massive long-context reasoning job. The default batch size is intentionally modest.

### Disabled entries

By default, entries disabled in SillyTavern are invisible to The Librarian:

- not indexed,
- not shown in the index,
- not readable through tools.

You can enable **Include disabled entries** if you intentionally want disabled entries included. Changing this setting can make existing indexes stale until rebuilt.

## Updating an index

The Librarian checks whether an index is stale by comparing entry fingerprints.

It can detect:

- newly added entries,
- changed entries,
- removed entries.

On update, existing folder placements are preserved where possible. New entries are summarized and placed. Removed entries are pruned. User-edited summaries are protected.

## Tree editor

Built indexes can be opened in the editor.

The editor lets you:

- rename folders,
- create folders,
- move entries between folders,
- edit summaries,
- hide entries from the index,
- restore hidden entries.

Manual summary edits are marked as user-edited and are protected from automatic regeneration. If the original lorebook entry changes later, the edited summary is flagged as stale instead of being overwritten.

## Retrieval limits

The panel includes two retrieval limits:

- **Max entries per read call** — caps how many full entries the model can read at once.
- **Max characters per entry** — caps how much content is returned from a single entry.

These limits protect your context from accidental lorebook dumps.

## How it behaves during chat

The Librarian only registers its tools when all of these are true:

- The extension is enabled.
- The current chat has at least one active lorebook.
- At least one active lorebook has a built index.
- That index is enabled.

If those conditions are not met, the tools vanish and the main model cannot call them.

The extension does not automatically inject index data into the prompt. The main model has to call the tools.

## Recommended model behavior

The main chat model should use The Librarian when:

- a scene references a person, place, faction, object, rule, event, or history it does not know,
- context hints that the information exists in the lorebook,
- it needs a precise detail before continuing.

It should avoid using The Librarian when:

- the needed information is already present in the current context,
- the scene does not require lore lookup,
- guessing would not materially affect continuity.

## Settings

### Enable The Librarian

Master toggle for the extension.

### Index Builder Profile

Connection Manager profile used to build and update indexes.

This is separate from your main chat model. The extension does not switch your active chat profile.

### Entries per build request

Controls how many lorebook entries are summarized in each LLM request during index building.

### Include disabled entries

Allows disabled SillyTavern World Info entries to be indexed and read.

Default: off.

### Active Lorebooks

Shows detected active lorebooks and their index status.

### Retrieval Limits

Controls how much full entry content can be returned by `librarian_read_entries`.

### Debug logging

Enables extra console logging under the `[Librarian]` prefix.

## Privacy and token use

Building an index sends lorebook entry content to the selected Index Builder Profile.

During chat, if the main model calls `librarian_read_entries`, the requested lorebook entry content is returned to the main generation context.

Nothing is sent unless:

- you build/update an index, or
- the main model calls one of the Librarian tools.

## Troubleshooting

### The panel shows no active lorebooks

Make sure the chat actually has a lorebook attached through one of SillyTavern's active sources: global World Info, character lorebook, auxiliary lorebook, chat lorebook, persona lorebook, or group member lorebook.

Use the refresh button in the Active Lorebooks section after changing World Info settings.

### The model never uses the tools

Check that your main model/backend supports function calling or tool calling. The Librarian can register tools, but it cannot force a backend that does not support tools to use them.

Also make sure at least one active lorebook has a built and enabled index.

### The index builder fails

Try a different Index Builder Profile or lower **Entries per build request**.

Some small/local models may wrap JSON in reasoning text or return malformed JSON. A more instruction-following model will usually build cleaner indexes.

### Entries are missing from the index

Check whether those entries are disabled in SillyTavern. Disabled entries are ignored unless **Include disabled entries** is enabled.

Also check the editor's **Excluded from index** section if you manually hid entries.

### Edited summaries do not update automatically

That is intentional. User-edited summaries are protected. If the underlying lorebook entry changes, the summary is marked stale so you can decide whether to rewrite it yourself.

## Known limitations

- Requires SillyTavern function/tool support.
- Depends on the main chat model choosing to call the tools.
- Index quality depends on the selected Index Builder Profile.
- This is not vector search or semantic RAG.
- This does not replace keyword-triggered World Info.
- Large lorebooks may take multiple LLM calls to build.
- Active lorebook names are used as index keys, so renaming a lorebook may require rebuilding or migrating the old index manually.

## Project status

This extension is intended to be a lightweight, practical lorebook lookup layer. It is not trying to become a full memory engine, world simulator, or autonomous lore manager.

The core idea is simple:

> Let the model browse a clean library index, then read only the entries it needs.

## Future ideas

Possible future improvements:

- Better JSON repair for difficult local models.
- Import/export for built indexes.
- Optional per-character tool-use guidance.
- Search inside built summaries.
- Manual index migration if a lorebook is renamed.
- More detailed build progress and diagnostics.

## Credits

Created by **ExtensionMuncher**.

Inspired by the broader idea of model-driven lore lookup tools such as TunnelVision, but designed as a lighter, more controlled alternative.

## License

No license is included in this package by default. Add a license file before publishing if you want to define reuse, modification, or redistribution terms.
