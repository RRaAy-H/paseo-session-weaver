# Session Weaver

Open **Session Weaver** in the sidebar to weave agent sessions across your Paseo hosts into a structured project workspace.

- **Home & Areas** organizes open projects into **Focus** (P0/P1) and **Later** (P2/P3 and parked), filterable by your **Areas** and project **Templates**, showing health, current position, one-sentence status, next step, and live Paseo session attention marks.
- **Modular Project Pages** give each project a structured board tailored to its template (**Build**, **Research**, **Decision**, **Pipeline**, **Operations**, or **Recurring**) — covering Status, Sessions, Now / Next, progress modules (Path, Hypotheses & Experiments, Options, Funnel, Readiness, or Cadence), Decisions, Goal, and History — updated from your sessions with clickable evidence citations, field locks, and undo.
- **Session Map & Record Viewer** adds a **Map** button to every agent's composer to open one auto-following Explorer Session Map beside the active conversation — showing Overview on top, recency-faded chapters, LLM-summarized turn headers, and item-level anchors that jump directly into the chat window.
- **Weekly Review & Ask Steward** guide you through a weekly review of Focus projects to inspect model changes, undo, or reprioritize, and provide **Ask Steward**, an advisor for cross-project questions backed by clickable source links that can also inspect Paseo hosts/agents and, with your explicit confirmation on each call, queue messages to agents or create new default-mode agents.

Session Weaver also adds a **Project Brief** panel inside each workspace showing the open projects linked to that directory.

## Setup and settings

Paseo 0.17 or later and Node.js 26 or later are required. Fresh installs open an interactive **Setup guide** on Home (re-runnable anytime from **Settings → General** or **Session Weaver: Set up again** in the Command Center), and **Settings** is organized into five native tabs:

- **General** launches or resumes the interactive **Setup guide**, switches between **Host Mode** (local primary) and **Client Mode** (remote center companion), checks GitHub for newer public releases, and shows offline release notes.
- **Sources** selects which local or paired Paseo hosts to collect, optionally imports past closed and archived session history, and shows live sync status, digest coverage, and manual sync controls.
- **Projects** controls **Context weaving & maps** (switch between **Auto**, **On-demand**, and **Paused** modes, skip provider rate-limit cooldowns with **Resume now**, trigger **Weave now** for remaining unmapped sessions, or **Retry** stopped maps) and manages the **Areas** that Home filters between.
- **Models** enables analysis providers (**Paseo** — inheriting every ready provider configured in Paseo such as Claude, Codex, OpenCode, and Antigravity — **Anthropic**, **OpenAI**, **Gemini**, **OpenRouter**, or any OpenAI-compatible **Custom endpoint**), loads searchable model lists, tests a provider with a synthetic tool call, and assigns the model for each analysis role and **Steward**.
- **System** shares a one-click `sw-pair://` pairing code for **Remote center** (Client Mode) hosts (which forward reads/writes to the primary center and automatically push their own local sessions over Bearer-authenticated HTTP/SSE without starting a local database or duplicate collectors), monitors database health and recovery actions, and sets the storage limit for retained tool details.

On the plugin page, Paseo's **Details** card lists the package version, source revision, manifest ID, Paseo and Node.js requirements, and the connected host. In **Local primary** mode, the plugin runs its center, web interface, and MCP endpoint in its own process and continues collecting while the app is closed. See the [setup guide](README.md).

## Data access and limits

In **Local primary** mode, the collector reads sessions on the local daemon and hosts registered with that daemon, storing session metadata, conversations, and bounded tool details in the local center (bound to `127.0.0.1` by default unless you opt into **Accept client hosts** in **System**). All center HTTP read and write routes require administrator authentication (browser session cookie or the generated bearer `userToken`). Each source resumes from the last position acknowledged by the center, and configured model providers summarize conversations into Session Maps and modular project updates.

In **Remote center** mode, no local SQLite database or model runner starts on that host; the plugin connects with a one-click `sw-pair://` pairing code (or URL and bearer token stored with `0600` permissions), forwards board and Session Map requests and live SSE updates to the primary center, and automatically pushes that host's own Paseo sessions to the primary center over Bearer-authenticated HTTP unless the primary host is already collecting it directly. Because multi-host pairing uses `http://`, traffic travels unencrypted on a plain LAN — use Tailscale or another encrypted overlay network when pairing across untrusted networks.

By default, closed and archived sessions contribute metadata only. You can opt into importing their past conversation history and watch progress in **Sources**; Paseo loads saved sessions without sending prompts or incurring model charges, and archived sessions retain their archive status.

The trusted plugin uses the daemon account's filesystem and network access to read its configuration, store locks, cache, and pending batches, inspect repository state (reported as counts), and communicate with the local or configured remote center. Collection runs passively without prompting agents. **Ask Steward** runs only when you invoke it: its project board and directory queries are read-only, shell and file-editing tools are disabled, and any request to queue a message to an agent or create a default-mode Paseo agent is gated by explicit user confirmation.
