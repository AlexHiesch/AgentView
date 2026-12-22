# AgentView

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

Cross-worktree **command center** for [Orca](https://github.com/stablyai/orca).

Version **1.7.0**.

Orca’s native splits stay inside one worktree. AgentView mosaics up to **16** live terminals, agent chats, bots, and bot groups from this computer **and every paired Orca server** into saved **sessions** you can switch between.

## Install

### From the community marketplace

AgentView is listed in the [Orca community catalog](https://github.com/stablyai/orca-community-plugins).
In Orca → **Settings → Plugins**, add the marketplace
`https://github.com/stablyai/orca-community-plugins.git` (ref `main`) if it is
not there yet, then install **AgentView** (`alexhiesch.agentview`).

### From URL (GitHub)

In Orca → **Settings → Plugins → Install from URL**:

```text
https://github.com/AlexHiesch/AgentView
```

For an exact version, install `https://github.com/AlexHiesch/AgentView.git`
with a release tag such as `v1.7.0`.

### Upgrading from AgentDeck / OmniView

This repository was formerly AgentDeck (shown as OmniView in 1.5.6). The plugin
id is now `agentview`, so Orca installs it as a new plugin. Saved layouts and
settings from the old plugin are not migrated; the old plugin and its data stay
intact until you remove it.

### From zip / local folder

1. Orca **≥ 1.4.291**
2. Settings → Plugins → add this folder (or a release zip) as a development / local plugin
3. Approve capabilities
4. Open **AgentView** from the right sidebar

## Use

Version **1.6.0** adds [Jira ticket sessions](docs/jira.md): list
your assigned tickets, import a saved session, and track its status in the tab.
Version **1.6.1** fixes MCP result wrappers and adds project/space, status and
assignment filters, including unassigned tickets and a To do / backlog view.
Version **1.6.2** adds an optional sprint filter for Jira Software.
Version **1.7.0** adds a Jira ticket table with clickable keys, configurable
columns, bulk import, multi-select filters, sprint suggestions and saved views.
New agents and terminals use a searchable host/project/worktree picker with
recent locations and a clear launch destination. Session tabs keep names and
status badges aligned in one row.

AgentView supports eight coding agents, including
Oh My Pi, Antigravity CLI and Goose, with bundled logos and local/paired
pane routing. Launch choices follow the installed, enabled agents Orca
reports on that host. See [supported coding agents](docs/coding-agents.md).

- **Sessions** — New / Duplicate / Rename / Delete; switch with the chips under the toolbar. Each session is its own mosaic and auto-saves.
- **+ / −** — add or remove panes one by one (optional 2×2 / 3×3 / 4×4 snaps)
- **Fleet rail** — Agents / Bots / Terms (bot groups are listed with Bots; empty workspaces are omitted — nothing to bind); Local / Remote filters; drag onto a pane or double-click. The chips under the heading show which servers answered, and how many `orca` CLI processes AgentView started in the last minute.
- **Empty pane** — **New terminal…** opens a terminal in a workspace you already have (this computer or a paired server) and binds the pane. **New agent…** starts the harness you last used, with an optional first prompt, then binds the chat or terminal Orca opens. New workspaces stay in Orca.
- **Multi-select** — click, shift-click, ⌘/Ctrl-click, or checkboxes → **Color selected**
- **Compose** — ❯ prompt + Enter sends into the live terminal or chat. Unsent text and the per-pane history survive closing the panel.
- **↗** — show a terminal or chat that is already open in Orca. It does not wake a session that has gone to sleep. Right-click **Wake in Orca** when you want that conversation open again. Asleep and paused sessions stay on the list so you can still read them.

The fleet rail counts what you can drop on a pane (agents, bots, terminals). The chips under that are different: each computer’s number is how many sessions that Orca returned, and bots are not inside it. The line at the top right is the board: how many surfaces are on the list, how many panes are filled, the grid, whether auto-refresh is on, and when the list was updated.

### What a pane can show

| Surface | Pane shows | Typing sends |
| --- | --- | --- |
| Terminal, or an agent running in one | the terminal screen | keystrokes into that terminal |
| Agent started as a **chat** (no terminal) | the conversation, with tool calls | a message into that chat |
| **Bot** | the bot's Home Chat | a message to the bot, as you |
| **Bot group** | the room (on this computer, from Orca’s database) | a post, when Orca allows AgentView to send one |

Surfaces on a paired server are tagged with the server's name and work the same way.

Bot groups are not in `orca bot list`. On this computer AgentView reads Orca’s group database (it does not write it). On a paired server it asks `orca bot group list --environment` when that command exists. Orca still only accepts posts from its own window, so a group pane you cannot post into says so and ↗ opens the room when Orca shares a workspace for it.

Starting an agent uses `agent.launch`. Approve that capability when Orca asks; if it is not approved yet, AgentView falls back to `orca agent launch`.

Icons are Orca's own: the harness mark for each agent, and the picture you gave a bot. Orca only exposes bot pictures for bots on this computer, so a bot on a paired server shows its initial.

### How it stays light

- Terminals on this computer are read through Orca's in-process plugin API. An idle terminal costs nothing.
- Everything else — paired servers, chats, bots — needs the `orca` CLI, and each call starts a process. AgentView queues those calls, re-reads a pane only when it changed or is due, and backs off on idle panes.
- Nothing is read while the panel is hidden.
- The fleet list and your boards are cached, so opening the panel and switching sessions paint from memory and refresh in the background.

To run with no CLI processes for local terminals at all, turn off **Prefer orca CLI --screen frames** in the plugin settings; panes then show the terminal's output stream instead of its rendered screen.

### When a worktree closes

Bindings are **kept** in the session. Panes mark as **stale**:

- `missing-terminal` — workspace still exists → rebind picker if sibling terminals remain
- `missing-workspace` — worktree gone → binding kept for reconnect if it returns; soft-match candidates when possible

A pane bound to a paired server, a chat, or a bot is only marked stale after that server has answered a scan — never because the server was briefly unreachable.

Clear a pane anytime; other sessions are untouched.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE), from version 1.7.0. Earlier
releases remain MIT. Agent and bot icons are Orca's and stay under Orca's MIT
license, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
