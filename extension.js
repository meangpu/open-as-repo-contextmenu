const vscode = require("vscode");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { registerAgentProjects } = require("./agentProjects");
const { registerBrowserLink } = require("./browserLink");

// The built-in Git extension's API, or undefined if it is missing.
async function getGitApi() {
  const gitExt = vscode.extensions.getExtension("vscode.git");
  if (!gitExt) {
    vscode.window.showErrorMessage("Built-in Git extension is not available.");
    return undefined;
  }
  const gitExports = gitExt.isActive ? gitExt.exports : await gitExt.activate();
  return gitExports.getAPI(1);
}

// Resolves to the stat, or undefined when the path does not exist.
function statOrUndefined(uri) {
  return vscode.workspace.fs.stat(uri).then(
    (s) => s,
    () => undefined,
  );
}

// Bitwise: a symlinked folder is Directory | SymbolicLink.
function isFolder(stat) {
  return Boolean(stat && stat.type & vscode.FileType.Directory);
}

// Turns a git remote URL (ssh or https) into { owner, repo }, or undefined if it is not GitHub.
function parseGitHubRemote(remoteUrl) {
  const match = remoteUrl.match(/github\.com[:/]([^/]+)\/(.+?)(\.git)?\/?$/);
  return match ? { owner: match[1], repo: match[2] } : undefined;
}

async function openOnGitHub(uriFromArg) {
  // Explorer passes the clicked item; the editor title/context and palette use the active editor.
  const uri = uriFromArg || vscode.window.activeTextEditor?.document.uri;
  if (!uri || uri.scheme !== "file") {
    vscode.window.showErrorMessage("Select a file or open one in the editor first.");
    return;
  }

  const api = await getGitApi();
  if (!api) return;

  const repo = api.getRepository(uri);
  if (!repo) {
    vscode.window.showWarningMessage(`No git repository found for: ${uri.fsPath}`);
    return;
  }

  const origin = repo.state.remotes.find((r) => r.name === "origin") ?? repo.state.remotes[0];
  const remote = origin && parseGitHubRemote(origin.fetchUrl ?? "");
  if (!remote) {
    vscode.window.showErrorMessage("The repository's remote is not a GitHub URL.");
    return;
  }

  // Branch name when on a branch; commit hash when HEAD is detached.
  const ref = repo.state.HEAD?.name ?? repo.state.HEAD?.commit;
  if (!ref) {
    vscode.window.showErrorMessage("Could not read the current branch or commit.");
    return;
  }

  const kind = isFolder(await vscode.workspace.fs.stat(uri)) ? "tree" : "blob";
  const relPath = path
    .relative(repo.rootUri.fsPath, uri.fsPath)
    .split(path.sep)
    .map(encodeURIComponent)
    .join("/");

  const url = `https://github.com/${remote.owner}/${remote.repo}/${kind}/${ref}/${relPath}`;
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

// Changed submodules across every open repo, read from the Git API (no disk access).
// One: use it. Several: ask. None: undefined.
async function pickChangedSubmodule(api) {
  const byPath = new Map();
  for (const repo of api.repositories) {
    const subPaths = new Set(
      repo.state.submodules.map((s) => path.join(repo.rootUri.fsPath, s.path)),
    );
    for (const change of [...repo.state.indexChanges, ...repo.state.workingTreeChanges]) {
      if (subPaths.has(change.uri.fsPath)) byPath.set(change.uri.fsPath, change.uri);
    }
  }

  const folders = [...byPath.values()];
  if (folders.length <= 1) {
    return folders[0];
  }
  const picked = await vscode.window.showQuickPick(
    folders.map((uri) => ({ label: path.basename(uri.fsPath), description: uri.fsPath, uri })),
    { placeHolder: "Changed submodule to open as a Git repository" },
  );
  return picked?.uri;
}

// The file path behind an editor tab: plain file, diff (right side), or the
// git: URI the Git extension opens for a submodule (path is in the query).
function tabUri(tab) {
  const input = tab?.input;
  const uri = input?.modified ?? input?.uri;
  if (!uri) return undefined;
  if (uri.scheme === "git") {
    try {
      return vscode.Uri.file(JSON.parse(uri.query).path);
    } catch {
      return undefined;
    }
  }
  return uri.scheme === "file" ? uri : undefined;
}

// VS Code gives keybindings no access to the Source Control selection. Enter
// (list.select) on a row runs that row's open command, so press it, read the
// path from the editor it opens, then close that editor and refocus the view.
async function scmSelectionUri() {
  const before = new Set(vscode.window.tabGroups.all.flatMap((g) => g.tabs));
  const active = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  const activeBefore = active();

  // Resolve on the first tab change instead of polling; give up after 1 s
  // (e.g. a repository header row opens nothing).
  let stopWaiting;
  const opened = new Promise((resolve) => {
    const sub = vscode.window.tabGroups.onDidChangeTabs(() => {
      if (active() !== activeBefore) stopWaiting();
    });
    const timer = setTimeout(() => stopWaiting(), 1000);
    stopWaiting = () => {
      sub.dispose();
      clearTimeout(timer);
      resolve(active());
    };
  });
  try {
    await vscode.commands.executeCommand("list.select");
  } catch (err) {
    stopWaiting();
    throw err;
  }
  const tab = await opened;

  const uri = tabUri(tab);
  if (tab && tab !== activeBefore) {
    // Tidy up without blocking: the repo can open meanwhile.
    if (!before.has(tab)) vscode.window.tabGroups.close(tab);
    vscode.commands.executeCommand("workbench.scm.focus");
  }
  return uri;
}

// The Explorer selection, read by borrowing copyFilePath and the clipboard,
// since keybindings get no URI.
async function explorerSelectionUri() {
  const previousClipboard = await vscode.env.clipboard.readText();
  try {
    await vscode.commands.executeCommand("copyFilePath");
    // Multi-select copies several paths, one per line: use the first.
    const firstPath = (await vscode.env.clipboard.readText()).split(/\r?\n/)[0].trim();
    return firstPath ? vscode.Uri.file(firstPath) : undefined;
  } finally {
    await vscode.env.clipboard.writeText(previousClipboard);
  }
}

async function resolveTargetUri(arg, api) {
  // Source Control menu passes a resource state (e.g. a changed submodule), not a URI.
  if (arg?.resourceUri) {
    return arg.resourceUri;
  }
  // Keybinding in Source Control: use the focused row; if that gives nothing,
  // offer the changed submodules instead.
  if (arg?.fromScm) {
    return (await scmSelectionUri()) ?? pickChangedSubmodule(api);
  }
  // Explorer menu passes the clicked URI.
  if (arg) {
    return arg;
  }
  return explorerSelectionUri();
}

async function openAsGitRepo(arg) {
  const api = await getGitApi();
  if (!api) return;

  const uri = await resolveTargetUri(arg, api);
  if (!uri) {
    vscode.window.showErrorMessage("No folder is selected.");
    return;
  }

  // A plain file (e.g. a changed file in Source Control) is not a repo root;
  // without this the parent repo would be reported as "opened".
  if (!isFolder(await statOrUndefined(uri))) {
    vscode.window.showWarningMessage(`Not a folder (pick a submodule or folder): ${uri.fsPath}`);
    return;
  }

  // The Git API skips repos the user previously closed. The built-in
  // command passes openIfClosed=true so they can be reopened.
  await vscode.commands.executeCommand("git.openRepository", uri.fsPath);
  if (api.getRepository(uri)) {
    vscode.window.showInformationMessage(`Opened git repository: ${uri.fsPath}`);
  } else {
    vscode.window.showWarningMessage(`No git repository found at: ${uri.fsPath}`);
  }
}

// The repo a command applies to: the Source Control the graph passed, else the
// only open repo, else ask.
async function pickRepository(api, sourceControl) {
  if (sourceControl?.rootUri) return api.getRepository(sourceControl.rootUri);
  if (api.repositories.length <= 1) return api.repositories[0];
  const picked = await vscode.window.showQuickPick(
    api.repositories.map((repo) => ({
      label: path.basename(repo.rootUri.fsPath),
      description: repo.rootUri.fsPath,
      repo,
    })),
    { placeHolder: "Repository to open a commit from" },
  );
  return picked?.repo;
}

async function pickCommit(repo) {
  const commits = await repo.log({ maxEntries: 50 });
  const picked = await vscode.window.showQuickPick(
    commits.map((c) => ({ label: c.hash.slice(0, 7), description: c.message.split("\n")[0], hash: c.hash })),
    { placeHolder: "Commit to open in a worktree", matchOnDescription: true },
  );
  return picked?.hash;
}

function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd }, (err, stdout, stderr) =>
      err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout),
    );
  });
}

// Graph right-click passes (sourceControl, historyItem); the palette passes nothing.
// `git gwta <hash>` (Git-aliases/Install-GitAliases.ps1 in backup-program-setting)
// makes a detached worktree at ../<project>-<hash>; this opens it as a repo.
async function openInWorktree(sourceControl, historyItem) {
  const api = await getGitApi();
  if (!api) return;

  const repo = await pickRepository(api, sourceControl);
  if (!repo) {
    vscode.window.showErrorMessage("No git repository is open.");
    return;
  }
  const fullHash = historyItem?.id ?? (await pickCommit(repo));
  if (!fullHash) return;

  // Short hash, so the folder matches what `git gwtr <hash>` expects when typed by hand.
  const hash = fullHash.slice(0, 7);
  const root = repo.rootUri.fsPath;
  const target = path.join(root, "..", `${path.basename(root)}-${hash}`);

  if (!isFolder(await statOrUndefined(vscode.Uri.file(target)))) {
    if (!(await runGit(["config", "--get", "alias.gwta"], root).catch(() => ""))) {
      vscode.window.showErrorMessage(
        "git alias gwta is missing: run Git-aliases/Install-GitAliases.ps1 from backup-program-setting.",
      );
      return;
    }
    await runGit(["gwta", hash], root);
  }

  await vscode.commands.executeCommand("git.openRepository", target);
  vscode.window.showInformationMessage(`Opened worktree: ${target}`);
}

// One maximized floating window for the working-tree diff, so the main window's
// layout is never touched. Every call closes any open diff tab first (its window
// closes with it), so there is only ever one. Reusing the old window does not
// work: git.viewChanges and "workbench.editor.revealIfOpen" do not look into
// another window, so the diff landed in the main window's active group instead.
// An empty window is opened first and the diff opens inside it (no tab is
// moved, so the wrong editor can never move), then the group is locked so other
// files never open in it.
//
// Maximizing: "New Empty Editor Window" always opens a small window and VS Code
// has no maximize command. Tried and dropped: _workbench.open with group -3
// (AUX_WINDOW_GROUP) and options.auxiliary.mode 0, which should start the
// window maximized, drew a blank, unpainted window (VS Code 1.10x, Windows).
// So Windows is asked directly, as soon as the new window has focus, while the
// diff loads.
async function showChangesWindow() {
  const api = await getGitApi();
  // Nothing uncommitted (the AI already committed): review commits instead.
  if (api && !api.repositories.some((r) => r.state.workingTreeChanges.length)) {
    return showCommitsWindow(api);
  }
  await openInDiffWindow(() => vscode.commands.executeCommand("git.viewChanges"));
}

// Review committed work: pick a commit, see everything from just before it up to
// HEAD in the same diff window. The list is --first-parent, so a task the AI
// merged in shows as one row (its merge commit), not as its inner commits.
async function showCommitsWindow(api) {
  api = api ?? (await getGitApi());
  if (!api) return;
  const active = vscode.window.activeTextEditor?.document.uri;
  const repo = (active && api.getRepository(active)) ?? (await pickRepository(api));
  if (!repo) {
    vscode.window.showErrorMessage("No git repository is open.");
    return;
  }
  const root = repo.rootUri.fsPath;

  const log = await runGit(["log", "--first-parent", "-50", "--format=%H%x00%P%x00%ar%x00%s"], root);
  const commits = log.split("\n").filter(Boolean).map((line) => {
    const [hash, parents, ago, subject] = line.split("\0");
    return { hash, parent: parents.split(" ")[0], ago, subject };
  });
  if (!commits.length) {
    vscode.window.showInformationMessage("No commits yet.");
    return;
  }
  const items = commits.map((c, i) => ({
    label: `${c.hash.slice(0, 7)}  ${c.subject}`,
    description: i ? `${c.ago}, with ${i} newer` : c.ago,
    commit: c,
  }));
  // One key for both reviews: uncommitted work, when there is any, is the top row.
  const dirty = repo.state.workingTreeChanges.length;
  if (dirty) items.unshift({ label: "Uncommitted changes", description: `${dirty} files` });
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Review from this commit up to HEAD",
    matchOnDescription: true,
  });
  if (!picked) return;
  if (!picked.commit) {
    await openInDiffWindow(() => vscode.commands.executeCommand("git.viewChanges"));
    return;
  }
  const base = picked.commit.parent;
  if (!base) {
    vscode.window.showInformationMessage("That is the repository's first commit; pick a newer one.");
    return;
  }
  const head = commits[0].hash;

  // Status values from the Git API (git.d.ts): 1 = added, 3 = renamed, 6 = deleted.
  const changes = await repo.diffBetween(base, head);
  if (!changes.length) {
    vscode.window.showInformationMessage("Those commits change no files.");
    return;
  }
  const resources = changes.map((c) => [
    c.uri,
    c.status === 1 ? undefined : api.toGitUri(c.status === 3 ? c.originalUri : c.uri, base),
    c.status === 6 ? undefined : api.toGitUri(c.uri, head),
  ]);
  const title = `Git: Commits ${base.slice(0, 7)}..${head.slice(0, 7)}`;
  await openInDiffWindow(() => vscode.commands.executeCommand("vscode.changes", title, resources));
}

async function openInDiffWindow(openDiff) {
  // The tab label carries a count, e.g. "Git: Changes (1 file)".
  const isChanges = (tab) => /^Git: (Changes|Commits)\b/.test(tab?.label ?? "");
  const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
  const groups = vscode.window.tabGroups.all;

  const stray = groups.flatMap((g) => g.tabs.filter(isChanges));
  if (stray.length) await vscode.window.tabGroups.close(stray).catch(() => {});

  const before = new Set(vscode.window.tabGroups.all);
  await vscode.commands.executeCommand("workbench.action.newEmptyEditorWindow");
  for (let i = 0; i < 40 && before.has(vscode.window.tabGroups.activeTabGroup); i++) await wait();
  const group = vscode.window.tabGroups.activeTabGroup;
  if (before.has(group)) {
    vscode.window.showErrorMessage("The new window did not get focus; nothing was opened.");
    return;
  }
  maximizeForegroundWindow();

  await openDiff();
  // Lock only once the diff is in, or a locked group would refuse it (the repo
  // picker can delay it when several repositories are open).
  for (let i = 0; i < 600 && !group.tabs.some(isChanges); i++) await wait();
  if (!group.tabs.some(isChanges)) return;
  await vscode.commands.executeCommand("workbench.action.lockEditorGroup");
}

// Maximize (not full screen: the taskbar stays) the window that has focus.
// ShowWindow 3 = SW_MAXIMIZE. Runs in the background; Windows only.
function maximizeForegroundWindow() {
  if (process.platform !== "win32") return;
  const script =
    'Add-Type -Name W -Namespace U -MemberDefinition \'[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);\'; [U.W]::ShowWindow([U.W]::GetForegroundWindow(), 3) | Out-Null';
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true }, () => {});
}

// Opt-in (openAsGitRepo.startupLayout): a window can open with Claude Code's
// side view in the secondary side bar and stray empty editor groups. Rebuild the
// owner's layout instead: code in group 1, Claude Code as an editor tab in group
// 2, secondary side bar closed, Explorer shown in the primary side bar. Works
// whichever side the primary side bar sits on (the owner's is on the right).
// Runs on every window open; it only opens a Claude tab, shows Explorer and moves
// focus when no Claude tab exists.
async function applyStartupLayout() {
  if (!vscode.workspace.getConfiguration("openAsGitRepo").get("startupLayout")) return;
  const tabGroups = vscode.window.tabGroups;
  const isClaude = (tab) =>
    tab?.input instanceof vscode.TabInputWebview && tab.input.viewType.includes("claudeVSCodePanel");
  const claudeOpen = () => tabGroups.all.some((g) => g.tabs.some(isClaude));
  const run = (id) => vscode.commands.executeCommand(id);

  await run("workbench.action.closeAuxiliaryBar");
  // Only a Claude tab opened here moves focus, so only then hand it back to the
  // code. A restored Claude tab may already hold the owner's typing: this runs at
  // onStartupFinished, about 3 s after the chat accepts keys.
  const opened = !claudeOpen();
  if (opened) {
    await run("workbench.action.focusFirstEditorGroup");
    await run("claude-vscode.editor.openLast");
    for (let i = 0; i < 100 && !claudeOpen(); i++) await new Promise((r) => setTimeout(r, 50));
  }
  // Empty groups past the first push Claude into a third column; drop them.
  const empty = tabGroups.all.slice(1).filter((g) => g.tabs.length === 0);
  if (empty.length) await tabGroups.close(empty).catch(() => {});
  // Claude opened inside the code group: move it to its own second group.
  const first = tabGroups.all[0];
  if (first && isClaude(first.activeTab) && first === tabGroups.activeTabGroup) {
    await run("workbench.action.moveEditorToSecondGroup");
  }
  if (opened) await run("workbench.view.explorer");
  // Claude Code can reopen its side view while it starts; close it once more.
  await run("workbench.action.closeAuxiliaryBar");
  if (opened) await run("workbench.action.focusFirstEditorGroup");
}

// Back in a text editor from a webview tab (the Claude chat): switch the keyboard to Vim's
// default input method. VSCodeVim switches only on insert -> normal; the editor is already
// in normal mode, so a Thai layout typed in the chat stayed on and Vim keys typed nothing.
// Uses VSCodeVim's own autoSwitchInputMethod settings, so the command path lives in one place.
// Each step logs to the "Open As Git Repo" output channel, to see why a switch did not happen.
function switchImOnEditorReturn(log) {
  // Each run of im-select costs 300-500 ms of .NET start time, long enough for the first Vim key
  // to land in Thai. So one `im-select --serve` stays running and gets "<id>\n" per switch.
  // An im-select without --serve exits at once; then fall back to one run per switch.
  let server = null;
  let serverExe = "";
  let noServe = false;

  function readConfig() {
    const vim = vscode.workspace.getConfiguration("vim.autoSwitchInputMethod");
    const cmd = vim.get("switchIMCmd");
    const im = vim.get("defaultIM");
    if (!vim.get("enable") || !cmd || !im) return null;
    // Start the program directly, not through a cmd.exe shell (the shell added up to ~0.5 s).
    const m = cmd.match(/^"([^"]+)"\s*(.*)$/) || cmd.match(/^(\S+)\s*(.*)$/);
    return { exe: m[1], args: m[2].split(/\s+/).filter(Boolean).map((a) => a.replace("{im}", im)), im };
  }

  function ensureServer(exe) {
    if (noServe) return null;
    if (server && serverExe === exe) return server;
    if (server) server.kill();
    serverExe = exe;
    const start = Date.now();
    const child = spawn(exe, ["--serve"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    child.on("error", (err) => log.error(`im: ${exe} --serve failed: ${err.message}`));
    // im-select prints one line per switch (the layout after it, any switch back it undid).
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => text.split(/\r?\n/).filter(Boolean).forEach((l) => log.info(`im: --serve ${l}`)));
    child.on("exit", (code) => {
      if (server === child) server = null;
      // Exit code 2 within a second = an older im-select that has no --serve.
      if (code === 2 && Date.now() - start < 1000) noServe = true;
      log.info(`im: ${exe} --serve exited (code ${code})${noServe ? ", using one run per switch" : ""}`);
    });
    child.stdin.on("error", () => {});
    server = child;
    log.info(`im: started ${exe} --serve`);
    return child;
  }

  const first = readConfig();
  if (first) ensureServer(first.exe);

  // Switch on every event that lands in a text editor. Do not wait for a "none" event first:
  // with the Claude chat in a second editor group, entering the chat fired no "none" event,
  // so a return looked like editor -> editor and was skipped.
  // Focus can also move chat -> editor with no active-editor change, which fires no event;
  // so the Esc that leaves the chat also runs the command `openAsGitRepo.switchToDefaultIm`
  // (keybindings.json: runCommands claude-vscode.blur, then this command).
  function switchNow() {
    const cfg = readConfig();
    if (!cfg) return log.info("im: vim.autoSwitchInputMethod is off or incomplete");
    const child = ensureServer(cfg.exe);
    if (child) {
      child.stdin.write(`${cfg.im}\n`);
      return log.info(`im: sent ${cfg.im} to --serve`);
    }
    const start = Date.now();
    execFile(cfg.exe, cfg.args, (err) => {
      const ms = Date.now() - start;
      if (err) log.error(`im: ${cfg.exe} ${cfg.args.join(" ")} failed after ${ms} ms: ${err.message}`);
      else log.info(`im: ran ${cfg.exe} ${cfg.args.join(" ")} in ${ms} ms`);
    });
  }

  const listener = vscode.window.onDidChangeActiveTextEditor((editor) => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    log.info(`im: active editor ${editor ? "text" : "none"}, tab "${tab ? tab.label : "-"}"`);
    if (editor) switchNow();
  });
  const command = vscode.commands.registerCommand("openAsGitRepo.switchToDefaultIm", () => {
    log.info("im: command switchToDefaultIm");
    switchNow();
  });
  return { dispose: () => { listener.dispose(); command.dispose(); if (server) server.kill(); } };
}

function activate(context) {
  applyStartupLayout().catch((err) => console.error("startup layout:", err));
  const log = vscode.window.createOutputChannel("Open As Git Repo", { log: true });
  context.subscriptions.push(
    log,
    switchImOnEditorReturn(log),
    registerBrowserLink(vscode),
    registerAgentProjects(vscode),
    vscode.commands.registerCommand("openAsGitRepo.run", async (arg) => {
      try {
        await openAsGitRepo(arg);
      } catch (err) {
        vscode.window.showErrorMessage(`Failed to open repository: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("openOnGitHub.run", async (arg) => {
      try {
        await openOnGitHub(arg);
      } catch (err) {
        vscode.window.showErrorMessage(`Open on GitHub failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("openInWorktree.run", async (sourceControl, historyItem) => {
      try {
        await openInWorktree(sourceControl, historyItem);
      } catch (err) {
        vscode.window.showErrorMessage(`Open in worktree failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("showChangesWindow.run", async () => {
      try {
        await showChangesWindow();
      } catch (err) {
        vscode.window.showErrorMessage(`Show changes window failed: ${err.message}`);
      }
    }),
    vscode.commands.registerCommand("showCommitsWindow.run", async () => {
      try {
        await showCommitsWindow();
      } catch (err) {
        vscode.window.showErrorMessage(`Show commits window failed: ${err.message}`);
      }
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
