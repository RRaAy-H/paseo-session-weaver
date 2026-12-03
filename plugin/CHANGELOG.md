**December 3, 2026 · Host Mode / Client Mode Switcher, Onboarding Guide & Single-Sidebar UX**

- **Explicit Host Mode / Client Mode Switcher**: Added a top-level **Host Mode (Primary)** vs **Client Mode (Companion)** selector in **Settings**, scoping each mode strictly to its own configuration (**Host Mode**: `Sources`, `Projects`, `Models`, `System` with client pairing/database/storage, `Version`; **Client Mode**: focused `Connection` & `Version` tabs only, with clean confirmation when switching back to Host Mode).
- **Single Sidebar Dashboard Across Multiple Hosts**: Secondary hosts in Client Mode automatically hide their duplicate left-sidebar **Session Weaver** row whenever the Host Mode center is present in Paseo App (with an optional override switch under **Client Mode → Connection** and automatic fallback if the Host Mode machine isn't connected in the app).
- **Interactive Quick Start & Bilingual Usage Guides (EN / 简体中文)**: Added a live mode-aware **Quick Start** checklist in **Settings** (with multi-host companion detection and auto-collapse once configured), a first-run **Welcome** card and **Guide / 使用指南** quick-reference drawer in **Home**, and one-click clipboard copy for `sw-pair://` pairing codes.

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
