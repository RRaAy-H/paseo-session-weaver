<p align="center">
  <img src="plugin/assets/icon.png" alt="Session Weaver" width="84" />
</p>

<h1 align="center">Session Weaver</h1>

<p align="center">
  Weave <a href="https://paseo.sh">Paseo</a> coding-agent sessions across all your machines into modular project boards, live Session Maps, weekly reviews, and Steward Q&amp;A.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="plugin/CHANGELOG.md">Changelog</a> · <a href="https://github.com/yiju-zhao/paseo-session-weaver/releases">Releases</a>
</p>

---

When you run coding agents across laptops, workstations, and remote servers in Paseo, every chat stays siloed inside its own thread. **Session Weaver** passively observes your Paseo hosts and turns raw agent timelines into a structured project workspace—without interrupting running agents or sending unsolicited prompts.

## Features

### Live Session Map
Add a **Map** button right above every agent's composer to open an auto-following Explorer **Session Map** beside the active conversation.
- **Overview** summarizes the session's goal, current state, and next step at the top.
- **Timeline & Chapters** group turns into recency-graded chapters with LLM-summarized turn headers and item-level anchors that jump directly into the conversation window.
- **On-demand & background progress**: Open any chat's Map to prioritize it immediately, or monitor and trigger remaining unmapped sessions from **Settings → Projects**.

![Live Session Map](plugin/assets/session-map.png)

### Home Dashboard & Multi-Host Filtering
- Organizes open projects into **Focus** (`P0` / `P1`) and **Later** (`P2` / `P3` and parked) across custom **Areas** and six project templates.
- Filter by custom **Areas**, an inline color-coded multi-select **Hosts** dropdown, and **Templates** from a unified full-width workspace.
- Includes a first-run Welcome card and a built-in **Guide / 使用指南** drawer.

![Home Dashboard](plugin/assets/home-areas.png)

### Modular Project Pages
Every project adapts its board to one of six templates—**Build**, **Research**, **Decision**, **Pipeline**, **Operations**, or **Recurring**—with:
- **Status**, **Sessions** (with direct links into each Session Map), **Now / Next**, template-specific progress modules (Path, Hypotheses & Experiments, Options, Funnel, Readiness, Cadence), **Decisions**, **Goal**, and **History**.
- **Trust & Control**: Every AI update carries clickable evidence citations back to the source turn/message; editing any field locks it against silent AI overwrites, and every event can be undone in one click.

![Modular Project Page](plugin/assets/project-page.png)

### Weekly Review & Ask Steward
- **Weekly Review** steps through Focus projects so you can audit recent AI edits, undo unwanted changes, and adjust priorities.
- **Ask Steward** answers cross-project questions with clickable source citations, inspects Paseo hosts/agents read-only, and—only with explicit confirmation on each call—can queue messages to agents or create new default-mode agents.

![Weekly Review](plugin/assets/weekly-review.png)

### Multi-Provider Models (Zero Extra Keys Needed)
Configure analysis models and Steward under **Settings → Models**:
- **Paseo**: Automatically inherits selectable models from every ready provider configured on your Paseo host—**Claude**, **Codex**, **OpenCode**, **Antigravity (`agy`)**, and custom Paseo providers—with sub-provider filter pills, search, synthetic tool-call testing, and automatic archival of ephemeral `analysis` workspaces after every run.
- **Direct API Providers**: Also supports **Anthropic** (Claude Code login, `claude setup-token`, or API key), **OpenAI**, **Gemini**, **OpenRouter**, and any OpenAI-compatible **Custom endpoint** (secrets stored in `0600` files, never returned in full).

### Multi-Host Architecture: Host Mode & Client Mode
Run **Session Weaver** cleanly across multiple machines without duplicate databases, collectors, or model charges:
- **Host Mode (Primary)**: Runs on one always-on machine (for example, a Mac mini or home server). Stores the SQLite database, runs background analysis, and generates a one-click `sw-pair://` pairing code under **Settings → System**.
- **Client Mode (Companion)**: Installed on laptops or secondary workstations. Paste the `sw-pair://` pairing code and click **Connect** to forward Session Map, Project Brief, and board views to the primary center and automatically push that machine's local Paseo sessions over Bearer-authenticated HTTP whenever the primary isn't already collecting it directly. Duplicate left-sidebar entries hide automatically when the primary host is connected.

---

## Installation

### Requirements
- [Paseo](https://paseo.sh) **0.17 or later**
- **Node.js 26 or later** (uses built-in `node:sqlite`)

### Option 1 — Paseo Plugin Registry (Recommended)

Search for **Session Weaver** in Paseo **Settings → Plugins**, or install via CLI:

```bash
paseo plugin add yiju-zhao/session-weaver
```

### Option 2 — Install from GitHub

```bash
paseo plugin install github:yiju-zhao/paseo-session-weaver:plugin --ref v0.2.2
```

### Option 3 — Local Development Checkout

```bash
git clone https://github.com/yiju-zhao/paseo-session-weaver.git
cd paseo-session-weaver
npm ci
(cd plugin && npm ci && npm run build)
paseo plugin install "$PWD/plugin"
```

After making local edits, rebuild and reload without restarting the Paseo daemon:

```bash
(cd plugin && npm run typecheck && npm run build)
paseo plugin reload task-manager
```

*(If installed under another runtime ID such as `paseo-task-manager`, pass that ID to `paseo plugin reload`.)*

---

## Quick Start

### On your primary machine (Host Mode)
1. Open **Settings → Plugins → Session Weaver** and confirm **Host Mode (Primary)** is selected.
2. Under **Sources**, select the Paseo hosts to collect (optionally enable **Import past conversations** to backfill closed/archived chats).
3. Under **Models**, enable **Paseo** (to use your host's Claude / Codex / OpenCode / Antigravity providers without extra API keys) or any direct provider, pick models for **Session digest**, **Project curator**, **Stage review**, and **Steward**, and click **Test** to verify.
4. Open **Session Weaver** in the sidebar, or click **Map** above any agent composer.

### Adding a secondary machine (Client Mode)
1. On your **Host Mode** machine, open **Settings → System**, enable **Accept remote hosts**, and copy the one-click **`sw-pair://`** pairing code.
2. On the secondary machine, install Session Weaver, switch to **Client Mode (Companion)**, paste the pairing code, and click **Connect**.

> **Network note**: The pairing code embeds the primary center's bearer `userToken` and typically uses `http://`. Use a private encrypted network such as **Tailscale** or a trusted LAN when connecting remote hosts.

---

## Data Access & Security

- **Local-first storage**: In Host Mode, session metadata, conversations, and bounded tool details are stored in a local SQLite database (`~/.local/state/paseo-task-manager/<serverId>/`) with configuration and `0600` secret files under `~/.config/paseo-task-manager/<serverId>/`.
- **Authenticated HTTP routes**: The local center binds to `127.0.0.1` by default until you opt into **Accept remote hosts**, and all HTTP read/write routes require administrator authentication (`userToken` bearer or session cookie).
- **Passive collection**: Collection never prompts running agents or incurs model charges on its own. Model calls only happen through the providers you explicitly enable in **Settings → Models** (which send conversation excerpts to those providers).
- **Scoped background workers & Steward**: Ephemeral Paseo analysis workers run in isolated read-only/restricted modes and are archived along with their temporary workspaces immediately on finish. **Ask Steward** disables shell and file-editing tools and requires explicit user confirmation before queueing agent messages or creating agents.

For full plugin listing details, see [plugin/OVERVIEW.md](plugin/OVERVIEW.md) ([中文](plugin/OVERVIEW.zh-CN.md)) and [plugin/README.md](plugin/README.md).

---

## Development & Testing

```text
src/       Core center server, SQLite schema, domain operations, MCP tools, and LLM understanding pipeline
plugin/    Paseo plugin entrypoints (client UI, server RPC/hooks, shared contracts, preview fixtures)
web/       Standalone center web UI
tests/     Root unit & integration test suite (Vitest)
```

Run checks locally:

```bash
# Root typecheck & tests
npm run typecheck
npm test

# Plugin typecheck, tests & server bundle build
cd plugin
npm run typecheck
npm test
npm run build
```

## License

See repository metadata for license terms. Contributions and issue reports are welcome at [yiju-zhao/paseo-session-weaver](https://github.com/yiju-zhao/paseo-session-weaver).
