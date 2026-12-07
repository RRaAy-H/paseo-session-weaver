# Data access, storage, and permissions

Session Weaver runs locally inside your Paseo daemon account. This page describes everything the plugin reads, writes, stores, and sends over the network.

## Local files and directories

- **Configuration & secrets** (`~/.config/paseo-task-manager/<server-id>/`):
  - `config.json` (`0600`): local center listen address (defaults to `127.0.0.1`), port (`7718`), and generated administrator `userToken` / `mcpToken`.
  - `remote-center.json` (`0600`, Client Mode only): primary center URL and bearer token. A saved bearer token is only reused when the normalized target URL matches the saved center URL.
  - `secrets/` (`0600` per file): optional direct-provider API keys or Claude Code setup token (never stored in SQLite or returned in full to clients; only the last four characters are displayed).
- **State & database** (`~/.local/state/paseo-task-manager/<server-id>/`):
  - `task-manager.db`: SQLite database holding session metadata, normalized conversation turns, bounded tool details, Session Maps, projects, decisions, and review history.
  - `onboarding.json`: local setup-guide progress.
  - `collector/`: per-host sync cursors, locks, and pending upload batches.
  - `analysis/` and `steward/`: isolated working directories used when spawning background analysis workers or Ask Steward sessions.

## Session collection

- Collection runs passively through `@getpaseo/client` against only the local or paired Paseo hosts you select under **Settings → Sources** (or via automatic Client Mode push).
- Collection never sends prompts to your agents or incurs model charges for reading history.
- Closed and archived sessions contribute metadata only by default; full history import is opt-in under **Settings → Sources** and preserves archive flags.
- Workspace repository status is inspected read-only via `execFile('git', ...)` without a shell and reported as counts.

## Network connections

- **Local center HTTP/SSE**: Listens on `127.0.0.1:7718` by default. All read and write routes require administrator authentication (browser session cookie or bearer `userToken`). Turning on **Accept client hosts** in **Settings → System** switches listening to `0.0.0.0` so paired Client Mode hosts can connect over your LAN or Tailscale. Because pairing uses `http://`, use Tailscale or another encrypted overlay across untrusted networks.
- **Model providers**: Conversation excerpts are sent only to the model providers you enable and assign under **Settings → Models** (`Paseo`, `Anthropic`, `OpenAI`, `Gemini`, `OpenRouter`, or your `Custom endpoint`). Model connection tests send a single synthetic token tool call (`read_probe`) to the specific model you test.
- **External links**: Clicking **Report** under **Settings → General → Help** or the GitHub releases link inside **Release notes** opens GitHub in your browser.

## Background analysis workers & Ask Steward

- **Background analysis workers** (`plugin/server/analysis-agent.ts`): When using the **Paseo** provider, analysis runs in an ephemeral background agent inside the isolated `analysis/` directory. Codex workers run in `sandbox_mode: 'read-only'` with `web_search: 'disabled'` and permission requests auto-denied for everything except the plugin's own analysis tools; OpenCode workers deny built-in tools; Antigravity and custom providers run with their unattended mode and system-prompt scoping. Workers and their ephemeral workspaces are archived immediately on completion, error, or shutdown.
- **Ask Steward** (`plugin/server/steward.ts`): Runs only when you explicitly invoke it and queries the project board through read-only tools.
  - **Claude**: Disables shell, file-editing, and sub-agent tools (`disallowedTools`) and enforces `PreToolUse` hooks plus `permissions.ask` explicit confirmation before every queued `send_agent_prompt` or default-mode `create_agent` call.
  - **Codex**: Runs in `auto` mode with `sandbox_mode: 'read-only'` and `web_search: 'disabled'`.
  - **OpenCode**: Runs in `plan` mode denying `edit`, `bash`, `webfetch`, and `task`.
  - **Antigravity & other Paseo providers**: Run with their default Paseo permissions alongside Steward's system-prompt guidance.
