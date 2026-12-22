# Creating agents and terminals

An empty pane's New terminal and New agent actions use the same location picker.
Worktrees are grouped under host and project. Search matches project, branch,
workspace name, path and host. Recent locations appear at the top after a
successful creation.

The picker prefers a workspace already bound in the current session before the
last-used location. Location identities include both host and workspace ID, so
identical IDs on two hosts remain separate choices. The confirmation below the
picker shows the project, branch/worktree and host where creation will happen.
Harnesses are loaded for the selected location and its owning host.

Use the arrow keys to move between visible worktree buttons and Enter to select.
Creation still requires the explicit Start agent or Create terminal action.
