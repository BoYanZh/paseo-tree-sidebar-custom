# Releasing

Development happens in a private Git repository; the public copy at
`github.com/NightWatcher314/paseo-tree-sidebar` is what the Paseo plugin registry lists.

1. Work on a branch in its own worktree; open a pull request against `main` on Gitea.
2. Before merging: `npm run typecheck` and `npm test`.
3. To try a branch on a host before merging: `paseo plugin update tree-sidebar --ref <commit>`.
4. After merging: `paseo plugin update tree-sidebar --ref <main commit>`, then check `paseo plugin ls` shows it running.

If `plugin update` fails with "Plugin compiler worker disconnected", the daemon is older than the
installed Paseo CLI; restart the daemon (`paseo restart`) and update again.

## Publishing a release

The public repository does not carry the private history. Its `main` is Atrium 0.6.0
(`9422312`) followed by one commit per Tree Sidebar release.

1. Bump `version` in `package.json` and `package-lock.json`, and turn `[Unreleased]` in
   `CHANGELOG.md` into the new version. Merge to the private `main`.
2. Check the tree holds no private names, hosts or paths (`git grep` before publishing).
3. Make the release commit on top of the previous public one, push it and tag it:

   ```bash
   git fetch github
   C=$(git commit-tree "main^{tree}" -p github/main -m "Tree Sidebar <version>")
   git push github "${C}:refs/heads/main"   # braces: zsh reads "$C:r" as a modifier
   git tag -a v<version> "$C" -m "Tree Sidebar <version>" && git push github v<version>
   ```

4. Try it: `paseo plugin add git:https://github.com/NightWatcher314/paseo-tree-sidebar.git --ref v<version>`
   on a throwaway daemon home. Start that daemon with `paseo daemon start --home <dir>` and unset
   `PASEO_AGENT_ID`/`PASEO_WORKSPACE_ID` when running inside Paseo. A fresh home has no
   `"pluginsEnabled": true` in `config.json`, so the plugin lists as `disabled` until you add it
   and restart; `paseo plugin ls --home <dir>` should then show `running`.
5. Registry: Git listings do not update themselves. While a review PR is open, reply on it with
   the new tag and commit; after the listing is published, submit the update with the
   "Submit a plugin" form at `github.com/getpaseo/plugins` (title "Update Tree Sidebar to v<version>").

The release process of the upstream project this began from (Mr-DooSun/atrium) does not apply here.
