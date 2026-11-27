# task-manager

Open **Task Manager** in the sidebar to track projects across your Paseo hosts.

- **Projects** groups work into Needs attention, In progress, Planned, and On hold & closed. Select a card to see its next milestone, answer a question, resolve a blocker, or open a linked session.
- **Inbox** lists questions and reminders in priority order. Expand a row to answer, snooze or open its source. The queue also shows recent project changes.
- **Ask Steward** opens a conversation about one project or the whole board. Read replies and ask follow-up questions in place. Open the conversation in Paseo to review permission requests.

Wide screens show the board and brief side by side and support full screen in compatible browsers. On narrow screens the board becomes a grouped list. Use Back in project, session and turn details to return to the previous panel.

![Project board with example project data](assets/project-board.png)

Open the settings gear and choose **Sources** to review host status and digest coverage, sync now, or manage collection hosts. **Models** turns on the providers that run analysis and picks the model behind each role. Paseo runs a background agent on the host’s Claude provider and archives it after its job. Anthropic takes a Claude Code login (a coding plan or subscription, with an optional setup token) or an API key. OpenAI, Gemini, OpenRouter and any OpenAI-compatible custom endpoint take an API key. Every provider that is on and ready loads its model list, each role picks a searchable model from them, and a call goes to the provider of the model it names. Test runs one synthetic tool call through a provider and checks the result. **System** contains database recovery and storage limits. **Version** opens in place with release notes. Overview is shared across all four tabs and starts expanded. On the plugin page, Paseo's **Details** card also lists the package version, source revision, manifest ID, Paseo and Node.js requirements, and the connected host. Read the installed build notes offline, or use **Check for updates** to compare with the latest public GitHub release. The plugin runs the center, web board and MCP endpoint in its own process and continues collecting when the app is closed.

The collector reads sessions on the local daemon and hosts registered with that daemon. It stores session metadata, conversations and bounded tool details in the local center. That center may use its own model provider to summarize the conversations. Each source resumes from the last position acknowledged by the center.

## Setup

Use Paseo 0.17 or later and Node 26 or later. Install from the plugin directory in a prepared local checkout. Each daemon has its own private configuration, credentials and database identity record. New configurations listen on loopback. See the [setup guide](README.md).

## Collection settings

Select individual hosts or all known hosts. By default, closed and archived sessions contribute metadata only. You can opt into reading their history and watch the import progress in settings. Reading a stored session can load its provider runtime. Archived sessions retain their archive status.

The trusted plugin uses the daemon account's filesystem and network access to read its configuration, store locks, cache and pending batches, inspect repository state and send data to the center. Repository changes are reported as counts. If the optional checkout API is unavailable, session collection continues. Collection runs passively. Asking Steward explicitly starts a conversation.
