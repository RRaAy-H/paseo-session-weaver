**December 6, 2026 · v0.2.6 — Remote Center Token Isolation Hardening**

- **Prevent Saved Remote Center Token Reuse on Edited URLs**: Hardened `resolveRemoteInput` (`plugin/server/remote-center.ts`) and client form validation (`plugin/client/center-state.ts`, `plugin/client/settings-controls.tsx`, `plugin/client/onboarding.tsx`) so a saved Remote Center bearer token is only reused when the normalized target URL matches the saved center URL. Editing the remote URL while leaving the token blank is now rejected before any network test or save request is sent, requiring a fresh bearer token or `sw-pair://` pairing code for the new center.

**December 5, 2026 · v0.2.5 — Accurate Ask Steward Provider Permission Disclosures**

- **Accurate Ask Steward Permission Disclosures**: Updated `plugin/OVERVIEW.md`, `plugin/OVERVIEW.zh-CN.md`, `README.md`, and `README-zh.md` so Ask Steward's permission and tool-restriction behavior is disclosed accurately per provider — clarifying that `disallowedTools`, `PreToolUse` hooks, and `permissions.ask` per-action confirmations apply specifically when Steward runs on **Claude**, while other Steward providers use their own Paseo permission modes (**Codex** read-only sandbox with web search disabled, **OpenCode** `plan` mode denying `edit`/`bash`/`webfetch`/`task`, and **Antigravity** / other providers using default Paseo permissions with system-prompt guidance).

**December 4, 2026 · v0.2.4 — Per-Role Model Testing, Multi-Provider Runner Fixes & Settings Polish**

- **Direct Per-Role & Steward Model Testing**: Moved live connection testing directly beside each configured role in **Settings → Models → Analysis models** (`Session digest`, `Project curator`, `Stage review`, and `Steward`), removing redundant provider-level test buttons and keeping **Providers** focused on toggles and credentials. Server probe caching is now isolated per `(provider, canonicalModel)` with provider-wide credential fencing, and custom endpoints without `/models` allow typing a model ID directly in the picker for immediate testing.
- **Multi-Provider Runner & Catalog Fixes**: Fixed Gemini `v1beta` zero-argument tool schemas (`read_probe`) by omitting empty `parameters` objects and filtering thinking-token parts (`thought: true`) from fallback prose JSON parsing; capped Anthropic API-key `max_tokens` for legacy Claude 3.0 / 3.5 models within vendor limits; tightened OpenAI and Gemini model catalog filters to exclude non-tool-calling families (`-instruct`, `-audio`, `-realtime`, `-tts`, `-transcribe`, `-search-preview`, `aqa`, `gemma`, `imagen`, `veo`, `*-image`, `*-robotics`); improved default probe resolution (preferring Steward on Paseo and fast tool-capable models across direct vendors) and raised the probe turn budget to cover the full structured-output retry allowance.
- **Provider Row Expand Fix**: Moved the expand chevron inside `<Pressable>` on provider rows in **Settings → Models** so clicking directly on the arrow reliably expands or collapses the row.

**December 4, 2026 · v0.2.3 — Session Outline Tags, Weaving Controls, Map Language & Architecture Hardening**

- **Session Outline, Chapter Topic Tags & One-Click Re-weave**: Renamed the Session Map timeline section to **Outline** with a pinned header combining compact solid-color white-text chapter topic filter tags (`All` + per-session topic workstreams), the node legend (`prompt` / `output` / `tool` / `error` / `subagent` / `question`), and a unified **Re-weave** action. Chapter headers now stay single-row with consistent compact tags and tighter typography.
- **Context Weaving Modes & Map Language Preference**: Added **Auto** / **On-demand** / **Paused** context weaving controls (with **Resume now**, **Weave now**, and **Retry**) plus a persisted **Map language** (`Auto` / `中文` / `English`) setting under **Settings → Projects** that applies to new chapters, topic tags, and turn headers.
- **Paseo-Native Settings, Guided Setup & Gallery Refresh**: Streamlined first-run onboarding into a non-intrusive step-by-step setup wizard (never forced on existing installs), aligned Settings into Paseo-native tabs with persistent folds, refreshed 5 Keynote-style gallery slides, and aligned English/Chinese README documentation.
- **Modular Architecture & Reliability Hardening**: Deepened server lifecycle and multi-host collection into `CenterRuntime` and `CollectorManager` with fenced mode-switch teardown and lock-safe worker rollback; isolated Session Map DOM/chat jumping behind `ChatDomAdapter` in `session-chat-bridge.ts` (fixing Pass 4 / scroll restoration offsets after loading older chat history and eliminating global click re-render storms); retired the legacy `board.*` / `BoardSurface` stack (halving live SSE subscriptions per screen while preserving v0.2.x wire compatibility); unified client query caching, remote pairing state, and setup coordination with full P0–P4 regression test coverage.

**December 3, 2026 · v0.2.2 — Multi-Provider Paseo Models, Redesigned Dashboard & Workspace Auto-Cleanup**

- **Multi-Provider Paseo Models & Steward**: The **Paseo** provider now inherits selectable models from every ready provider configured on your host (**Claude**, **Codex**, **OpenCode**, **Antigravity**, and custom Paseo providers) while keeping **Anthropic (Claude Code login)** scoped to Claude. Background analysis workers and **Ask Steward** run natively across all Paseo providers with provider-appropriate safety isolation (including strict per-tool permission auto-approval for Codex MCP tools), and the Models picker now offers sub-provider filter pills and search.
- **Automatic Cleanup of Ephemeral Analysis Workspaces**: Background Paseo analysis workers now archive both their agent and temporary `analysis` workspace immediately upon completion, error, or abort, and sweep any orphaned `analysis` workspaces on startup.
- **Redesigned Full-Width Dashboard, Unified Header & Inline Multi-Select Host Filter**: Unified the 56 px header bar and Paseo theme typography scale across Home, Project, Unassigned, Session Map, Record, and Weekly Review; moved the color-coded multi-select **Hosts** filter inline between Areas and Templates as a dropdown; rebalanced the Project Overview into a multi-column attention layout; fixed Home project card clicks and standalone Session Map navigation.
- **Explicit Host Mode / Client Mode Switcher & Bilingual Onboarding**: Added a top-level **Host Mode (Primary)** vs **Client Mode (Companion)** switcher in **Settings** with mode-scoped tabs, automatic single-sidebar hiding across multiple hosts, live mode-aware Quick Start checklists, and a bilingual (EN / 简体中文) usage guide drawer.
- **Live Session Map Progress, Generate Now & Error Recovery**: Added a live Map queue progress bar with worker status and a **Generate now** button for remaining unmapped sessions (waking the scheduler immediately). Turn-header content refusals now cool down cleanly without sticking global errors, and map-progress errors automatically clear as soon as subsequent maps succeed or when models are changed.

**December 3, 2026 · v0.2.1 — Claude Login & Paseo Provider Fixes + One-Click Remote Pairing**

- **Fixed Claude Code Login & Setup Token Under Paseo Runtime**: Resolved `@anthropic-ai/claude-agent-sdk` and the plugin installation directory dynamically from Paseo's configured/managed plugin paths (`PASEO_HOME/config.json` and `PASEO_HOME/plugins`) with lazy loading, fixing `Cannot find module '@anthropic-ai/claude-agent-sdk'` errors when Paseo evaluates the compiled CJS server bundle in memory (`globalThis.eval`).
- **Fixed Paseo Provider Tool-Only Analysis & Symlinked State Paths**: Tool-only analysis runs without an `outputSchema` (such as Session Maps, Turn Headers, Curator, and Module Fills) no longer inject or require an extra `submit_analysis` call on the Paseo provider, and worker `cwd` verification now compares canonical `realpath` paths.
- **One-Click Pairing Code & Auto-Push Remote Collection**: Primary hosts now generate a single `sw-pair://` pairing code (auto-detecting Tailscale/LAN URL + bearer token) under **Settings → System**. Pasting that single code on a secondary host (`mbp`, `gx10`) and clicking **Connect** switches to Remote Center mode and automatically pushes that host's local Paseo sessions to the primary center over Bearer-authenticated HTTP whenever the primary host isn't already collecting it directly — no `paseo daemon pair` or `paseo host add` required.

**December 2, 2026 · v0.2.0 — Remote Center & Security Hardening**

- **Remote Center (Thin-Client) Mode**: Secondary Paseo hosts (such as laptops or GPU workstations) can now connect to a primary Session Weaver center over Bearer-authenticated HTTP/SSE (`/plugin-rpc/*`) via **Settings → System**. Secondary hosts get native composer **Map** buttons, auto-following Explorer **Session Maps**, **Project Briefs**, and **Home**/**Project** screens without starting a local SQLite database, duplicate collectors, or duplicate model runs.
- **Opt-In Network Pairing**: Primary hosts can toggle **Accept remote hosts** (`0.0.0.0` vs default loopback `127.0.0.1`) and reveal their Bearer token directly in **Settings → System**.
- **Authenticated Center Read Routes**: All center HTTP read endpoints (`/sessions`, `/projects`, `/questions`, `/reminders`, `/activity`, `/status`) now require administrator authentication (`userToken` bearer or browser session cookie).
- **Updated Documentation & Chinese Localization**: Updated `OVERVIEW.md` to accurately document Ask Steward's user-confirmed agent actions and Remote Center mode, refreshed `OVERVIEW.zh-CN.md` for Session Weaver, and added `zh-CN` manifest translations.

**December 2, 2026 · v0.1.0 — Session Weaver**

- **Session Weaver**: Renamed display identity to Session Weaver with a custom app icon, monochrome SVG sidebar/panel brand mark, and refreshed plugin gallery screenshots leading with Session Map.
- **Live Session Map**: Added an auto-following Explorer Session Map sidebar beside Paseo's active agent tab — stacked editorial Overview, optional active `/goal` callout, thicker timeline rail with recency-graded chapter dots and titles, deferred LLM-summarized turn headers with prior-outline context, and direct jump highlights inside the conversation window.
- **Home, Modular Project Pages & Weekly Review**: Organized projects into Focus and Later across custom Areas and 6 project templates (`Build`, `Research`, `Decision`, `Pipeline`, `Operations`, `Recurring`) with a wider `1440 px` Project page, evidence citations, field locks, Weekly Review undo audits, and read-only Ask Steward Q&A.
- **Polished 5-tab Settings**: Streamlined Sources, Projects, Models, System, and Version with stable section heights, cross-section render isolation, and bounded internal scrolling for growing release notes.

**November 26, 2026 · Settings and navigation**

- Models is organized around providers. Each is one row that opens its access method, key and test: Paseo, Anthropic (this machine’s Claude Code login, a setup token, or an API key), OpenAI, Gemini, OpenRouter or a custom OpenAI-compatible endpoint. Every provider that is on and ready loads its model list, and each analysis role picks a searchable model from them. Calls go to the provider of the chosen model, with tool calling and structured output. Each provider has a Test that runs one synthetic tool call.
- Settings follow host typography and expand to a 1440 px desktop column.
- Configure collection hosts directly from the plugin settings page. Version opens in place with release notes. Overview stays below every settings tab, and the build facts join Paseo's Details card on the plugin page.
- Use Back in project, session and turn details to return to your previous selection and Inbox draft.
- Filter the Inbox by questions or reminders. Answer, snooze or open a source from the same row.
- Inspect projects on the full-screen board and ask Steward follow-up questions beside your work.

**November 25, 2026 · Collection and analysis**

- Choose which Paseo hosts contribute sessions and optionally import closed or archived conversations.
- Configure analysis models and provider credentials in settings. Review storage usage and database recovery options on the local host.
