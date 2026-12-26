### open-as-git-repo

make it easy to do open file as repo by right click

Right-click a commit in the Source Control graph > `Open Commit in Worktree`
(or `Git: Open Commit in Worktree` from the command palette, which lists the
last 50 commits). It runs `git gwta <hash>` (the alias from
backup-program-setting's `Git-aliases/Install-GitAliases.ps1`), which makes a
detached worktree at `../<project>-<hash>`, then opens it as a repository.
`git gwtr <hash>` removes it.

The graph menu is a VS Code proposed API (`contribSourceControlHistoryItemMenu`
in `package.json`), so it only shows when `~/.vscode/argv.json` has
`"enable-proposed-api": ["meangpu.open-as-git-repo"]` (backup-program-setting's
`Restore-Symlinks.ps1` adds it) and VS Code was fully restarted. The
Marketplace may refuse a `.vsix` that lists a proposed API: if an upload
fails, remove `enabledApiProposals` and the `scm/historyItem/context` menu
before packaging. The palette command still works without them.

`Git: Show Changes Window` opens every working-tree change in one multi-file
diff, in its own locked window (other files never open there). Run it again and
the old diff window closes and a fresh one opens, so there is only ever one.
With nothing uncommitted, it runs `Git: Show Commits Window` instead.

`Git: Show Commits Window` reviews work that is already committed (and pushed).
Pick a commit from the first-parent log (a merged task is one row) and the same
diff window shows every change from just before that commit up to HEAD. When
there are uncommitted changes, the top row is "Uncommitted changes", so one key
covers both reviews.

`openAsGitRepo.startupLayout` (off by default): when a window opens, it closes
the secondary side bar (where Claude Code's side view lives), opens Claude Code
as a tab in the second editor group if no Claude tab exists, closes empty extra
groups, shows Explorer in the primary side bar, and focuses the first group.

Browser link: a script or AI agent can open a local page in VS Code's built-in
browser tab, for example a dev server or the me-agent-view live mirror of an
agent's browser:

```sh
code --open-url "vscode://meangpu.open-as-git-repo/browser?url=http://127.0.0.1:9300/"
```

End the address with `#panel` for a plain tab with no address bar, so the page
gets that space; the same link again shows that tab instead of adding one.

`/split?pages=<base64url of {"top","bottom","name"}>` puts two local pages in one
fixed place: the left column, half the width, in two equal rows. Run it again to
put the split back; open pages are not reloaded and the chat keeps its column. A
second project gets its own tab in both rows, titled with its `name`.

Command `openAsGitRepo.pickAgentProject` (`agentProjects.js`) is the picker of
the user task "View: agent view": it shows what `projects.ts --json` of the
me-agent-view skill finds (meAIPipelines) and hands the task the pick.

Any website can fire a `vscode://` link, so only `http(s)` pages on
`127.0.0.1`, `localhost` or `[::1]` open; anything else shows a warning
(`browserLink.js`, checked by `npm test`).

### note for myself

to make local install package

```sh
npx @vscode/vsce@4 package
```

to update on the marketplace (no PAT: new global PATs can no longer be made)

1. commit everything first (`npm version` refuses a dirty git tree)
2. run the VS Code task `release: bump patch + package .vsix` (`Ctrl+Shift+P` > `Tasks: Run Task`), or `npm run release`. It deletes old `.vsix` files, then runs `vsce package patch` (through `npx`, nothing to install) to bump the version (0.0.8 -> 0.0.9), commit and tag it, make the new `.vsix`, and install it into every profile of the local VS Code (`npm run install-local` does only that last part)
3. open <https://marketplace.visualstudio.com/manage/publishers/meangpu> and sign in
4. on the extension click `...` then `Update`, and upload the `.vsix`
5. wait a few minutes for the marketplace to verify it
