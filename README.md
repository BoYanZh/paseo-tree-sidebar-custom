# Tree Sidebar for Paseo

**Tree Sidebar** is a [Paseo](https://paseo.sh) plugin for running many coding agents at once: Claude Code, Codex, OpenCode, Pi and the rest. It replaces the flat session list with an **agent tree**. Sub-agents nest under the agent that started them, even when they work in another `git worktree` or another project, so a multi-agent run reads as one tree instead of a pile of chats. It also adds usage cards for extra Claude and Codex accounts and `/mcp` and `/plugins` screens for every configured agent CLI.

![Tree Sidebar for Paseo: sub-agents nested under the agent that started them, across git worktrees and projects, with a pinned row and a pointer row](assets/listing-01-tree.jpg)

![Tree Sidebar in the Paseo app next to an agent chat](assets/listing-02-app.jpg)

![One capsule per row counts running and nested work; pin a row within its level or to the top](assets/listing-03-capsule-pins.jpg)

## Features

- **Agent tree sidebar.** A lineage-first tree built from Paseo's parent agent records: sub-agents show under the agent that started them, even across worktrees and projects, and the other project gets a pointer row that jumps there. Rows carry terminal and script counts; empty workspaces fold into an Idle group. Drag projects and sessions to reorder them (long-press menu on mobile), rename agents, archive sessions or clean up worktrees, hide projects or remove them from Paseo, and keep project-less chats in a pinned General section.
- **One capsule per row.** "● 2 / 5" says how many of the sessions and background tasks under a row are busy, out of how many, and folds them in one press. It turns amber or red when something below waits for input or failed. Heartbeats waiting for their next run do not count as busy.
- **Two kinds of pin.** Pin a row within its level to keep it first among its siblings at any depth, or pin it to the top to keep it in the pinned section. Choose which buttons appear on hover: pin, open in panes, rename, AI rename, copy reference, copy path and archive.
- **Worktree badges.** On session rows and single-agent workspace rows, a session in a linked git worktree shows its branch, the worktree's folder name and a colored bar, one color per worktree; a session in the main checkout shows its branch only when it is off the default branch. When you split work across several `git worktree` checkouts you can see at a glance which session runs where.
- **Usage for additional accounts.** Cards in Paseo's usage panel for each extra Claude or Codex account configured as a Paseo provider: plan, 5-hour, weekly and model-specific limits with reset times, and local token totals.
- **MCP and plugin toolbox.** `/mcp`, `/plugins` (or `/plugin`) and Command Center items open screens to list, add and remove MCP servers and to browse, install, remove, enable, disable and update plugins for Claude Code, Codex and Antigravity, per profile (account). Paseo's own plugins stay in **Settings → Plugins**. Every change shows the exact command and asks for confirmation first.

The sidebar and the toolbox are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic.

See [OVERVIEW.md](OVERVIEW.md) for the full description.

## Requirements

- Paseo 0.16.1 or later.
- For the toolbox: the agent CLIs you want to manage (`claude`, `codex`, `agy`) installed on the daemon host.
- For worktree badges: `git` installed on the daemon host. Without it the sidebar works as usual, just without badges.
- For usage cards: a Claude or Codex account configured as a Paseo provider (for example a custom provider that extends `claude` with its own `CLAUDE_CONFIG_DIR`) and logged in.

## Install

Install from Git:

```bash
paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git
```

You can also paste that source into **Settings → Plugins → Plugin source** and select **Install plugin**.

Then choose **Settings → Sidebar → Sidebar view → Tree Sidebar** to use the agent tree. The usage cards and the toolbox commands work without further setup.

## Data access

Tree Sidebar runs on the daemon host with your user's permissions and sends no telemetry. In short:

- It sends each additional Claude account's OAuth token to `https://api.anthropic.com/api/oauth/usage` to read that account's limits. It makes no other network requests of its own.
- It runs the `claude`, `codex`, `agy` and `git` CLIs, the `paseo` CLI for `agent update --name` and `project delete` (only after you confirm Remove from Paseo), and on macOS `/usr/bin/security` to read Claude logins from the Keychain. Changes run only after you confirm.
- It reads Paseo's provider config, the additional accounts' identity, credential and session-log files, and MCP config files. It writes the sidebar order file, the `~/.paseo-chat` folder, and Antigravity's `mcp_config.json` when you change an Antigravity MCP server.

The complete list of commands, files and network requests is in [OVERVIEW.md, Data access](OVERVIEW.md#data-access-and-limits). Usage details are in [docs/usage-monitor.md](docs/usage-monitor.md).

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

Atrium and Tree Sidebar cannot be enabled at the same time: both register the same usage source, and Paseo refuses the second. To switch, install Tree Sidebar, choose it under **Settings → Sidebar → Sidebar view**, then disable or remove Atrium.

## License

[MIT](LICENSE)
