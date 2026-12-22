# Supported coding agents

AgentView recognizes these coding agents, renders their logos, and can launch
them in local and paired Orca workspaces:

| Agent | Command | Orca identity | Bundled logo |
| --- | --- | --- | --- |
| Claude | `claude` | `claude` | SVG |
| Codex | `codex` | `codex` | SVG |
| OpenCode | `opencode` | `opencode` / `opencode2` | SVG |
| Pi | `pi` | `pi` | SVG |
| Oh My Pi | `omp` / `oh-my-pi` | `omp` | SVG |
| GitHub Copilot | `copilot` | `copilot` | SVG |
| Antigravity CLI | `agy` | `antigravity` | PNG |
| Goose | `goose` | `goose` | PNG |

AgentView loads launch choices from `orca agent installed` on the selected
workspace's host. An agent must be installed, detected and enabled there.
AgentView does not install any agents.

Explicit agent identities are accepted dynamically. `oh-my-pi` and `agy` map
to their canonical identities; OpenCode 2 and Claude Agent Teams reuse the
corresponding logos. An unknown agent gets a text badge.

When Orca reports a session ID, AgentView asks it for a transcript. If Orca
reports no transcript, AgentView reads the terminal on that same host.
Interactive agent menus remain available by opening the session in Orca.

Tests cover all eight agents' identities, local and paired launch requests,
transcript reads, terminal fallback and rendered logo markup. These tests use
a mocked Orca CLI boundary; they do not start or authenticate the agents.

Workflow and context tools such as OpenSpec are not coding agents. They can
run in terminal panes.
