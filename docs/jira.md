# Jira ticket sessions

Open **Jira** beside the session tabs, connect, and import an assigned ticket.
Choose a **Project / space**, **View** and **Status**, then search.
The default view is **Assigned to me**. **All tickets** includes tickets without
assignments; **Unassigned** selects those explicitly. **To do / backlog** lists
tickets in Jira’s To Do status category, regardless of assignment. It does not
require a Scrum board or sprint field. Project suggestions come from the server
when it exposes a supported project-listing tool, and from returned ticket keys.
You can also enter a project key or name. Status options include broad categories
and the actual status names from returned tickets. Filters are remembered locally.

**Sprint** is optional: Any, Active, Future / planned, Closed, No sprint, or a
specific sprint name or numeric ID. Sprint filters combine with project, status
and assignment filters. Sprint is a Jira Software field used by Scrum boards,
not a universal field across business/service projects or all spaces. Its
availability depends on Jira configuration and your permissions. **Any** does
not query the sprint field, so it works when sprint search is unavailable.
If Jira rejects a sprint query, the error is shown; choose Any to search without
that condition. Specific names can match multiple sprints; use an ID to select
one exactly.

**Advanced → Custom JQL** supports custom searches. **Next** loads the next page.

Import creates a saved session with one empty pane and the ticket key as its
name. Add local or paired agents as usual. Importing the same ticket again
selects its existing session and keeps its panes. The tab displays Jira's
actual status. Expand the ticket heading for its summary and description.
**Open Jira** opens the ticket in your browser.

Linked tickets refresh when the panel opens and every minute while visible,
independently of fleet auto-refresh. Refresh never selects a session, replaces
panes, sends a prompt, launches an agent or changes a Jira issue. Failures keep
the last successful status and show **stale**, with the error on hover.
Disconnect keeps imported sessions; reconnect to the same endpoint to refresh
them again. Another endpoint does not refresh those sessions.

## Ticket table and views

Ticket keys open Jira in your browser; **Copy link** copies the URL. Already
imported tickets show **Open session**. **Columns** controls visible fields and
remembers your choices. The default columns are Key, Summary, Status and
Assignee; Sprint, Project, Priority and Updated are optional. The Sprint column
discovers Jira's custom field ID instead of assuming an installation-specific
number. Unsupported optional fields remain empty.

Select tickets with the row checkboxes or **Select loaded tickets**, then
**Import selected**. Each ticket gets its own saved session. Bulk import reuses
existing sessions and keeps your current board selected. Successful tickets are
removed from the selection; failures remain selected with their errors so you
can retry. Import at most 100 tickets per batch. **Load more** appends the next
page without losing selection. Refresh keeps the current rows visible until the
new response arrives. The counter shows loaded, total and selected tickets.
Keyboard arrows move between rows; Space selects a focused row and Enter opens
its Jira link.

Project, status and sprint filters support multiple selections. Values within a
filter combine with OR; different filters combine with AND. Enter a project key
or name if it is absent from suggestions. **Find sprints** loads sprint names
from the selected projects' Scrum boards when supported by the Jira server and
MCP tools. You can also add a specific name/ID manually. Active/Future/Closed
shortcuts remain available when board discovery is unavailable.

**Save view** stores the current filters or custom JQL under a name. Saved views
are local to the panel. Built-in views include **My active sprint** and
**Unassigned backlog**; they retain the selected projects. Delete view removes
only a saved view, not any tickets or sessions.

## MCP

Use **MCP**, enter the server's full endpoint and select **Browser sign-in**.
Click **Connect**, then **Sign in with browser** and finish authorization.
AgentView discovers OAuth metadata, registers a public client, uses PKCE S256
and a temporary loopback callback, and refreshes access tokens when supported.
The callback runs on the computer hosting the plugin worker; your browser must
be able to reach that computer's loopback address. Sign-in expires after five
minutes. Servers without dynamic registration can use **Token** authentication
with a bearer token obtained from their administrator or supported login flow.
Chat connector credentials are not shared with AgentView.

AgentView contains no vendor-specific endpoint or authentication logic.
Enter your Jira web URL separately if the server does not return ticket
browse URLs. The MCP endpoint is not assumed to be the Jira website.

The server must expose read tools compatible with jira_search and
jira_get_issue. Advanced settings allow other tool names with those same
argument schemas. Search uses jql, fields, limit, start_at and optionally
page_token; issue lookup uses issue_key, fields and comment_limit.
Responses can use structured content, JSON inside a result wrapper, or JSON text, with flattened issue fields
or standard Jira fields objects. AgentView supports Streamable HTTP JSON and
SSE responses, including MCP session and protocol headers.

## REST

Use **REST** with the Jira base URL, including a context path if applicable.
Choose **Cloud (v3)** for Jira Cloud and enter email plus API token. Cloud uses
the current /rest/api/3/search/jql endpoint and token pagination.
Choose **Server / Data Center (v2)** for server Jira and enter a personal access
token, leaving email empty. This uses bearer authentication and offset
pagination. A populated email selects basic email/token authentication.

## Credentials and approval

The secrets:own capability is new in this feature. Review and approve the
updated plugin access in Orca before connecting. Tokens, refresh tokens and
OAuth client credentials are stored only in Orca's encrypted plugin secrets.
If encrypted storage is unavailable, connection fails rather than storing a
plaintext token. Disconnect deletes the saved credentials. Connection settings,
ticket descriptions and layouts use plugin storage; tickets are private local
workspace data, not source files or catalog entries.

Tests cover mock REST, MCP and OAuth servers, session persistence, repeated
imports, stale status, connection races and preservation of dirty panel state.
Browser smoke testing uses mock Jira data. Real sign-in requires the user's
browser authorization.
