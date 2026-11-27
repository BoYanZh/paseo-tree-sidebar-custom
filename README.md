# Tree Sidebar

A Paseo plugin for working with many agents at once: a tree sidebar where sub-agents nest under the agent that started them (even across projects and worktrees), usage cards for additional Claude and Codex accounts, and `/mcp` and `/plugins` screens for every configured agent CLI.

![Tree Sidebar: sub-agents under the agent that started them, with a pointer row in the other project](assets/listing-01-tree.jpg)

![Tree Sidebar in the Paseo app](assets/listing-02-app.jpg)

## Features

- **Agent tree sidebar.** A lineage-first tree built from Paseo's parent agent records: sub-agents show under the agent that started them, even across worktrees and projects, and the other project gets a pointer row that jumps there. Rows carry terminal and script counts; empty workspaces fold into an Idle group. Drag projects and sessions to reorder them (long-press menu on mobile), rename and pin agents, archive sessions or clean up worktrees, hide projects or remove them from Paseo, and keep project-less chats in a pinned General section.
- **Worktree badges.** On session rows and single-agent workspace rows, a session in a linked git worktree shows its branch, the worktree's folder name and a colored bar, one color per worktree; a session in the main checkout shows its branch only when it is off the default branch. When you split work across several `git worktree` checkouts you can see at a glance which session runs where.
- **Usage for additional accounts.** Cards in Paseo's usage panel for each extra Claude or Codex account configured as a Paseo provider: plan, 5-hour, weekly and model-specific limits with reset times, and local token totals.
- **MCP and plugin toolbox.** `/mcp`, `/plugins` (or `/plugin`) and Command Center items open screens to list, add and remove MCP servers and to browse, install, remove, enable, disable and update plugins for Claude Code, Codex, Antigravity and Paseo, per profile (account). Every change shows the exact command and asks for confirmation first.

The sidebar and the toolbox are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic.

See [OVERVIEW.md](OVERVIEW.md) for the full description.

## Requirements

- Paseo 0.16.1 or later.
- For the toolbox: the agent CLIs you want to manage (`claude`, `codex`, `agy`) and the `paseo` CLI installed on the daemon host.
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

- It sends each additional Claude account's OAuth token to `https://api.anthropic.com/api/oauth/usage` to read that account's limits, and downloads the public catalog from `https://plugins.paseo.sh/index.json`.
- It runs the `claude`, `codex`, `agy`, `paseo` and `git` CLIs (and, on macOS, `/usr/bin/security` to read Claude logins from the Keychain). Changes run only after you confirm.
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
paseo plugin install /absolute/path/to/tree-sidebar
```

Branching, release and review rules are in [RELEASING.md](RELEASING.md).

## Origin

Tree Sidebar began as a fork of [Mr-DooSun/atrium](https://github.com/Mr-DooSun/atrium) and is now maintained separately. State saved under the Atrium name (`$PASEO_HOME/atrium/`) is adopted on first run.

Atrium and Tree Sidebar cannot be enabled at the same time: both register the same usage source, and Paseo refuses the second. To switch, install Tree Sidebar, choose it under **Settings → Sidebar → Sidebar view**, then disable or remove Atrium.

## License

[MIT](LICENSE)
