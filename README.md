# Tree Sidebar for Paseo

**Tree Sidebar** is a [Paseo](https://paseo.sh) plugin for running many coding agents at once: Claude Code, Codex, OpenCode, Pi and the rest. It replaces the flat session list with an **agent tree**. Sub-agents nest under the agent that started them, even when they work in another `git worktree` or another project, so a multi-agent run reads as one tree instead of a pile of chats. A Panes screen puts the chats of a parent agent and its sub-agents side by side.

![Tree Sidebar for Paseo: sub-agents nested under the agent that started them, across git worktrees and projects, with a pinned row and a pointer row](assets/listing-01-tree.jpg)

![Tree Sidebar in the Paseo app next to an agent chat](assets/listing-02-app.jpg)

![One capsule per row counts running and nested work; pin a row within its level or to the top](assets/listing-03-capsule-pins.jpg)

## Features

- **Agent tree sidebar.** A lineage-first tree built from Paseo's parent agent records: sub-agents show under the agent that started them, even across worktrees and projects, and the other project gets a pointer row that jumps there. Rows carry terminal and script counts; empty workspaces fold into an Idle group. Drag projects and sessions to reorder them (long-press menu on mobile), rename agents, archive sessions or clean up worktrees, hide projects or remove them from Paseo, and keep project-less chats in a pinned General section.
- **One capsule per row.** "● 2 / 5" says how many of the sessions and background tasks under a row are busy, out of how many, and folds them in one press. It turns amber or red when something below waits for input or failed. Heartbeats waiting for their next run do not count as busy.
- **Two kinds of pin.** Pin a row within its level to keep it first among its siblings at any depth, or pin it to the top to keep it in the pinned section. Choose which buttons appear on hover: pin, open in panes, rename, AI rename, copy reference, copy path and archive.
- **Worktree badges.** On session rows and single-agent workspace rows, a session in a linked git worktree shows its branch, the worktree's folder name and a colored bar, one color per worktree; a session in the main checkout shows its branch only when it is off the default branch. When you split work across several `git worktree` checkouts you can see at a glance which session runs where.
- **Panes.** Drag sessions out of the sidebar to see many agent chats side by side, across projects; a parent and its sub-agents stay together and share a color, and each pane has its own message box.

The sidebar and panes are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic.

See [OVERVIEW.md](OVERVIEW.md) for the full description.

## Requirements

- Paseo 0.16.1 or later.
- For worktree badges: `git` installed on the daemon host. Without it the sidebar works as usual, just without badges.

## Install

Install from Git:

```bash
paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git
```

You can also paste that source into **Settings → Plugins → Plugin source** and select **Install plugin**.

Then choose **Settings → Sidebar → Sidebar view → Tree Sidebar** to use the agent tree. Panes work without further setup.

## Data access

Tree Sidebar runs on the daemon host with your user's permissions and sends no telemetry. In short:

- It makes no network requests of its own.
- It runs read-only `git` for worktree badges, and the `paseo` CLI for `agent update --name` and `project delete` (only after you confirm Remove from Paseo).
- It reads Paseo's `config.json` (to see whether the Custom Title plugin is enabled) and writes its own order and sidebar state files under `$PASEO_HOME/tree-sidebar/` and the `~/.paseo-chat` folder.

The complete list of commands, files and network requests is in [OVERVIEW.md, Data access](OVERVIEW.md#data-access-and-limits).

## Development

```bash
npm install
npm run typecheck
npm test
```

Tests use Node's built-in test runner (`node --import tsx --test tests/*.test.ts`) with fixtures and temporary directories.

To try a local checkout, install its absolute path on the daemon host:

```bash
paseo plugin add /absolute/path/to/tree-sidebar
```

Branching, release and review rules are in [RELEASING.md](RELEASING.md).

## FAQ

**How do I see Claude Code sub-agents and Codex sub-threads under their parent?** Install Tree Sidebar and choose it as the sidebar view. Paseo sessions started by another agent nest under it; the provider's own sub-agents (Claude Agent/Task, Codex sub-threads), shells, monitors and heartbeats show under the session's row.

**Does it work with git worktrees?** Yes. Sessions in a linked worktree keep their place under the parent agent and carry a badge with the branch and worktree folder, one color per worktree.

**Can I keep using Paseo's default sidebar?** Yes. Tree Sidebar is one sidebar view among others; switch back in **Settings → Sidebar → Sidebar view** at any time.

## Origin

Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium) and is now maintained separately. State saved under the Atrium name (`$PASEO_HOME/atrium/`) is adopted on first run.

To switch from Atrium, install Tree Sidebar, choose it under **Settings → Sidebar → Sidebar view**, then disable or remove Atrium. Tree Sidebar 0.9.0 dropped Atrium's usage cards and `/mcp` and `/plugins` toolbox to stay a sidebar.

## License

[MIT](LICENSE)
