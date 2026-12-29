# Tree Sidebar Custom for Paseo

A fork of [NightWatcher314/paseo-tree-sidebar](https://github.com/NightWatcher314/paseo-tree-sidebar) for [Paseo](https://paseo.sh). Sub-agents sit under the agent that started them, even when they work in another git worktree or another project, so a multi-agent run reads as one tree.

## Grouping views

Open **Workspaces → Display preferences → Grouping** to switch between three views:

- **Status (default):** A tree moves to **Running** while a nested chat or provider sub-agent is working, unless its root is waiting for input or has failed. An unread result from the root does not hide ongoing work. Host view uses the same priority. A fork icon counts running subtasks even when the tree is folded; the chat’s own status mark and timestamp do not change. When the last subtask stops, the root’s status determines the group again. Sleeping heartbeats do not count. Within each section, chats sort by their own last activity, newest first. Sub-agents stay under their parent with their own status indicator and, when they run elsewhere, a badge naming their host.
- **Host:** Chats are grouped by the machine they run on. A sub-agent delegated from another machine shows a **Delegated by** badge naming the parent’s host. Collapse or reorder host groups, or give each one its own icon and color. **Filter by host** works in every grouping, including pinned chats in Project grouping.
- **Project:** Chats are grouped by project, with the host name on each project header. Cross-host sub-agents stay under their parent and show their own host. Pinned projects come first. Otherwise, projects rank by chat urgency and then by the last user input across their chat workspaces, including bookmarked and folded chats. A failed child chat stays marked in the tree but does not raise its parent project's priority. Streaming does not reorder project headers, and ties keep the previous order. Within a project, sibling chats sort by their own last activity, with level pins first. Activity in a child chat doesn't move its parent, and the configurable session sort order doesn't apply here. Projects without workspaces are hidden unless **Show empty projects** is enabled. Manually hidden projects are listed under **Hidden projects** above the tree.

<details>
<summary>Original upstream screenshot: nesting across worktrees</summary>

![Upstream comparison: Paseo's default sidebar and Tree Sidebar showing five agents across four worktrees](assets/listing-01-before-after.jpg)

This older screenshot illustrates nesting across worktrees, not the fork’s current grouping views.

</details>

## What it does

- **A tree by who started what.** Nested sessions, provider sub-agents, shells and heartbeats show under their parent. Work that lives in another project leaves a pointer row there.
- **Tabs for sub-agents and background work.** Press a provider sub-agent (Paseo 0.19+) or a background task on this host to open its own tab (or side pane), with live output logs for Claude Code shells and monitors and run history for heartbeats.
- **Quiet unless something needs you.** A finished sub-agent stays quiet when its parent is in the same workspace. Results from another workspace or host, or with an archived parent, stay marked unread until you read them. Project headers retain Paseo's workspace unread indicators, matching the Dock badge. One capsule per row counts what is busy below it and turns amber or red when something waits or failed.
- **Parent/child chat actions** live in a chat's right-click or long-press menu. **Jump to parent chat** opens the immediate parent of a normal child row, including on another host; pointer rows keep their existing sidebar reveal action. **New child chat…** creates a blank child in the current chat's workspace and host, then opens it. Its dialog accepts an optional title and a provider/model selection prefilled from the parent. It does not copy conversation history or send a task. Root chats can create children too; empty workspaces and aggregate pointer groups cannot.
- **Detach from parent chat** (「脱离父聊天」) is available in a child chat's right-click or long-press menu, including workspace carrier chats and cross-host pointer children. It asks for confirmation and removes only the parent link, without stopping or archiving the chat. Root chats and empty workspaces have no Detach action; the default hover buttons are unchanged.
- **Mark as read** clears a row, everything below it, or a whole project.
- **Rename workspace** in a chat or empty workspace's context menu changes only its workspace display name, including on connected remote hosts; chat titles, branches and folders stay unchanged. Leave it blank to clear the custom title. **Rename chat** remains separate; the first-chat carrier's existing combined action is labeled **Rename chat and workspace** when available.
- **Archive chat** archives only that chat while other chats remain in its workspace. A chat without children archives immediately. On a workspace's last chat, **Archive chat and workspace** archives both in one operation, so no empty row is left under Inactive. In Inactive, the primary row action and all-Inactive batches skip confirmation unless a workspace worktree has changes or missing diff statistics. Running rows are skipped. Explicit workspace actions from a chat still ask for confirmation because they close terminals and may remove a managed worktree. Batch archive keeps a selected chat's workspace.
- **Workspaces → Display preferences → Show** controls branch, project, host, pull request, services, labels, checks, worktree badges, and the choice of diff stats or last activity. Host names are shown by default except when grouped by Host; you can override that under Show. The default puts details below the title. Choose **Row layout → Minimal** for hover-only details. These settings belong to Tree Sidebar Custom and do not change Paseo’s default sidebar.
- **Workspaces → Display preferences → Filter by host** limits the sidebar tree to the selected machines, independently of grouping. In Project grouping, the filter applies to both pinned projects and pinned chats. In Host and Status groupings, level-pinned sessions and their descendants stay visible across hosts. **Shortcuts** always stay visible. Choose **All hosts** to clear the selection.
- **Pin project** in a project header’s menu keeps the whole project above unpinned projects in Project grouping. **Pin within this level** on a chat keeps it ahead of its siblings without moving it to a different group. Both use a pin icon.
- **Add to shortcuts** adds a bookmark above the tree. It opens the chat directly; the original chat and its children stay together in Status, Project and Host. **Remove from shortcuts** removes only the link. Existing top pins become shortcuts automatically.

English and Simplified Chinese. The full description is in [OVERVIEW.md](OVERVIEW.md) ([中文](OVERVIEW.zh-CN.md)).

## Install

Needs Paseo 0.16.1 or later, and `git` on the daemon host for worktree badges.

```bash
paseo plugin install git:BoYanZh/paseo-tree-sidebar-custom --ref host-collapse
```

If the repository isn't accessible to your Paseo daemon, clone it on the daemon host, switch to `host-collapse`, and install from the local path as shown below.

Then pick **Settings → Sidebar → Sidebar view → Tree Sidebar Custom**. Switch back the same way at any time.

## Privacy

No telemetry and no network requests of its own. It runs read-only `git` for badges, shares one local connection to its own daemon for calls the plugin API lacks (mark as read, agent rename, project removal, listing running sub-agents and heartbeat details), and reads a Claude Code task's local `.output` file only while its Background work tab is open. Its state lives in `$PASEO_HOME/tree-sidebar-custom/`. Every command and file is listed in [OVERVIEW.md](OVERVIEW.md#data-access-and-limits).

## Development

```bash
npm install && npm run typecheck && npm test
paseo plugin install /absolute/path/to/paseo-tree-sidebar-custom   # try a local checkout
```

For upstream releases and changes, see [RELEASING.md](RELEASING.md) and [CHANGELOG.md](CHANGELOG.md).

The original Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium); Atrium's saved state is picked up on first run. Ideas for mark as read and shared animation loops came from the Project Groups, Agent Observatory and Workspace Organizer plugins.

## License

[MIT](LICENSE)
