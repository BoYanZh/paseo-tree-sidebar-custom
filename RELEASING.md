# Releasing

Tree Sidebar is installed from Git on each Paseo daemon host. There is no registry listing.

1. Work on a branch in its own worktree; open a pull request against `main` on Gitea.
2. Before merging: `npm run typecheck` and `npm test`.
3. To try a branch on a host before merging: `paseo plugin update tree-sidebar --ref <commit>`.
4. After merging: `paseo plugin update tree-sidebar --ref <main commit>`, then check `paseo plugin ls` shows it running.

If `plugin update` fails with "Plugin compiler worker disconnected", the daemon is older than the
installed Paseo CLI; restart the daemon (`paseo restart`) and update again.

The release process of the upstream project this began from (Mr-DooSun/atrium) does not apply here.
