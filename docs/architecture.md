# ThreadWeave architecture

ThreadWeave `0.1.0` beta is a DSH Web plugin. The `dsh-threadweave` bundle adds the `threadweave` entry through its [Cordis patch](../cordis.patch.yml). The Host and browser client reuse the existing DSH server and runtime. Install only ThreadWeave or upstream Synapse in a profile: their UI and routes overlap.

## Sessions and the canvas

DSH session logs are the source of truth for conversation history. DSH creates, branches, and archives sessions and runs models and tools. ThreadWeave projects committed conversation turns into cards; tool calls and results are shown with their associated assistant replies. Card positions and fold state are visual metadata, not conversation lineage.

The map maintains its own workspace metadata and short previews. The reader fetches a bounded window at the selected card’s exact question sequence, or starts at the latest messages if no card was selected. Snapshot-bound cursors load older and newer history on demand. Its reads are bounded; use native DSH if a preview or reader entry cannot display the source content. Keep one DSH instance per shared map data file; the file is not a multi-writer database.

Map data and browser preferences are separate from session logs. Removing the plugin or its map data does not delete DSH conversations. Some visual choices, including hidden branches and links between cards, are stored in the current browser.

## Web access

ThreadWeave retains the inherited `/synapse/` paths. Under `/synapse/api`, only `GET /synapse/api/info` (version metadata) is public. Other API requests require an owner connection admitted by DSH. DSH manages the trusted-host settings.

## Model context

Browsing, moving, and folding cards do not add model context. New sessions, follow-ups, and branches use DSH session actions. A model explicitly selected in a draft applies to its target session only.

Linking two answered cards is an explicit context action. The injected message in the new DSH session records the two direct source sessions and the exact selected answer in each. A later merge can follow those references and include a provably shared original message once, even when it is reached through an earlier merge. It does not deduplicate by similar text or summarize. Image and file payloads, tool calls, and tool results are not copied; neither source session is edited or replayed.

The canvas projects these two references independently of layout coordinates. Unlinking changes only the current browser’s canvas; it does not erase provenance or retract context already sent.

See the [user guide](en/README.md) for controls and [Development](development.md) for contributor checks.
