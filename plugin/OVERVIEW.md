# task-manager

Open **Task Manager** in the sidebar to see every project. The board groups projects into Needs attention, In progress, Planned, and On hold & closed. Cards show the decision, blocker, or next milestone behind their placement. Select a card to answer a question, resolve a blocker, or open a linked session. Wide windows keep the board alongside the brief. Narrow windows show one grouped list with a return path from the brief. Use the expand button in supported browsers to enter full screen. **Ask Steward** opens a conversation beside your work on wide screens. On narrow screens, use Back to return to the same project or board. Read replies and ask follow-up questions there, or open the conversation in Paseo to review a permission request.

Use the Back button at the top of project, session and turn details to return to the panel you opened them from.

**Inbox** keeps questions and reminders in priority order. Expand a row to answer, snooze or open its source. Recent project changes appear alongside the queue on wide screens and fold into the list on narrow screens.

![Project board with example project data](assets/project-board.png)

Open the settings gear and choose **Sources** to review host status and digest coverage, sync now, or manage collection hosts. **Models** contains model and account preferences. **System** contains database recovery and storage limits. **Version** opens in place with release notes and the expanded overview. The footer under every settings tab shows the package version, source revision and requirements. Read the installed build notes offline, or use **Check for updates** to compare with the latest public GitHub release. The plugin runs the center, web board and MCP endpoint in its own process and continues collecting when the app is closed.

The collector reads sessions on the local daemon and hosts registered with that daemon. It stores session metadata, conversations and bounded tool details in the local center. That center may use its own model provider to summarize the conversations. Each source resumes from the last position acknowledged by the center.

## Setup

Use Paseo 0.17 or later and Node 26 or later. Install from the plugin directory in a prepared local checkout. Each daemon has its own private configuration, credentials and database identity record. New configurations listen on loopback. See the [setup guide](README.md).

## Collection settings

Select individual hosts or all known hosts. By default, closed and archived sessions contribute metadata only. You can opt into reading their history and watch the import progress in settings. Reading a stored session can load its provider runtime. Archived sessions retain their archive status.

The trusted plugin uses the daemon account's filesystem and network access to read its configuration, store locks, cache and pending batches, inspect repository state and send data to the center. Repository changes are reported as counts. If the optional checkout API is unavailable, session collection continues. Collection runs passively. Asking Steward explicitly starts a conversation.
