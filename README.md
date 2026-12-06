# Tree Sidebar Custom for Paseo

A fork of [NightWatcher314/paseo-tree-sidebar](https://github.com/NightWatcher314/paseo-tree-sidebar) for [Paseo](https://paseo.sh). Sub-agents sit under the agent that started them, even when they work in another git worktree or another project, so a multi-agent run reads as one tree.

In the Workspaces heading, open **Display preferences → Grouping** to switch between **Status**, **Project**, and **Host**. Status is the default: each top-level chat is grouped by its own state, then ordered by its last activity, newest first. Recent activity in another chat in the same workspace does not change that row’s time or status. Nested chats stay under their parent, with their own indicators. Project groups rank by the most urgent chat in each project tree, then by the latest user input in its chat workspaces (including pinned and folded chats). Streaming output does not reorder project headers. Exact ties keep the previous project order. Within a project, sibling chats sort by their own last activity, newest first, with level pins first. A child chat's activity does not move its parent row. Project headers show the name of the project's host. The configurable session sort order does not apply to Project grouping. Projects with no workspaces are hidden in Project grouping unless **Show empty projects** is enabled in the plugin settings. Host groups can be collapsed, reordered, and given their own icon and color. **Hidden projects** appears above the tree when a project is hidden.

In Status and Project, a sub-agent on another machine nests under its parent and shows the machine it runs on. In Host, it stays in its own machine's group and names the host that delegated it.

![Paseo's default sidebar next to Tree Sidebar: five agents across four worktrees, nested under the agent that started them](assets/listing-01-before-after.jpg)

## What it does

- **A tree by who started what.** Nested sessions, provider sub-agents, shells and heartbeats show under their parent. Work that lives in another project leaves a pointer row there.
- **Tabs for sub-agents and background work.** Press a provider sub-agent (Paseo 0.19+) or a background task on this host to open its own tab (or side pane), with live output logs for Claude Code shells and monitors and run history for heartbeats.
- **Quiet unless something needs you.** A finished sub-agent is not unread; its parent takes the result. One capsule per row counts what is busy below it and turns amber or red when something waits or failed.
- **Mark as read** clears a row, everything below it, or a whole project.
- **Archive chat** archives only that chat while other chats remain in its workspace. A chat without children archives immediately. On a workspace's last chat, **Archive chat and workspace** archives both in one operation, so no empty row is left under Inactive. Workspace archive asks for confirmation because it closes terminals and may remove a managed worktree. Batch and parent-chat archives also ask for confirmation; batch archive does not automatically include a selected chat's workspace.
- **Workspaces → Display preferences → Show** controls branch, project, host, pull request, services, labels, checks, worktree badges, and the choice of diff stats or last activity. Host names are shown by default except when grouped by Host; you can override that under Show. The default puts details below the title. Choose **Row layout → Minimal** for hover-only details. These settings belong to Tree Sidebar Custom and do not change Paseo’s default sidebar.
- **Workspaces → Display preferences → Filter by host** limits the sidebar, including pinned chats, to the selected machines. It works independently of grouping. Choose **All hosts** to clear the selection.
- **Pin to top** moves a chat to the global **Pinned** group, above status, project and host groups. **Pin within this level** leaves it in place and marks it as pinned among its siblings. Project grouping can optionally keep a copy in the project.

English and Simplified Chinese. The full description is in [OVERVIEW.md](OVERVIEW.md) ([中文](OVERVIEW.zh-CN.md)).

## Install

Needs Paseo 0.16.1 or later, and `git` on the daemon host for worktree badges.

```bash
paseo plugin install git:BoYanZh/paseo-tree-sidebar-custom --ref host-collapse
```

If the repository isn't accessible to your Paseo daemon, clone it on the daemon host, switch to `host-collapse`, and install from the local path as shown below.

Then pick **Settings → Sidebar → Sidebar view → Tree Sidebar Custom**. Switch back the same way at any time.

## Privacy

No telemetry and no network requests of its own. It runs read-only `git` for badges, shares one local connection to its own daemon for calls the plugin API lacks (mark as read, agent rename, project removal, listing running sub-agents and heartbeat details), and reads a Claude Code task's local `.output` file only while its Background work tab is open. Its state lives in `$PASEO_HOME/tree-sidebar/`. Every command and file is listed in [OVERVIEW.md](OVERVIEW.md#data-access-and-limits).

## Development

```bash
npm install && npm run typecheck && npm test
paseo plugin install /absolute/path/to/paseo-tree-sidebar-custom   # try a local checkout
```

For upstream releases and changes, see [RELEASING.md](RELEASING.md) and [CHANGELOG.md](CHANGELOG.md).

The original Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium); Atrium's saved state is picked up on first run. Ideas for mark as read and shared animation loops came from the Project Groups, Agent Observatory and Workspace Organizer plugins.

## License

[MIT](LICENSE)
