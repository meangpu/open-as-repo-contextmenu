// Opens a local page in VS Code's browser tab from a link, so a script or agent can show the owner a page:
//   code --open-url "vscode://meangpu.open-as-git-repo/browser?url=http://127.0.0.1:9300/"
// Kept free of require("vscode") so test/browserLink.test.js runs in plain node.

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// Any website can fire a vscode:// link, so only local http(s) pages pass.
// Returns { url } to open, or { error } to show.
function parseBrowserQuery(query) {
  // uri.query arrives decoded, so take everything after "url=" (a page URL may hold its own "&").
  const raw = query.startsWith("url=") ? query.slice(4) : "";
  let target;
  try {
    target = new URL(raw);
  } catch {
    return { error: `not a URL: ${raw}` };
  }
  if (!/^https?:$/.test(target.protocol) || !LOOPBACK_HOSTS.has(target.hostname)) {
    return { error: `only local http pages may open, got ${raw}` };
  }
  return { url: target.href };
}

// A page whose address ends in #panel opens in a plain tab, with no address bar above it.
const wantsPanel = (url) => new URL(url).hash === "#panel";

// The panel's page: only a frame, filling the tab. This page keeps the keyboard, not the frame: VS Code hears its own
// shortcuts (Ctrl, Alt, Meta) only from here. Plain keys go down to the frame as { agentViewKey }; the frame sends
// { agentViewFocus } after a click, to hand the keyboard back.
function panelHtml(url) {
  const { origin } = new URL(url);
  const src = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: #000; } iframe { display: block; width: 100%; height: 100%; border: 0; }</style>
</head><body><iframe src="${src}" allow="clipboard-write"></iframe>
<script>
  const page = ${JSON.stringify(origin)};
  window.addEventListener("message", (e) => {
    if (e.origin === page && e.data && e.data.agentViewFocus) window.focus();
  });
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    const { key, code, repeat } = e;
    document.querySelector("iframe").contentWindow.postMessage({ agentViewKey: { key, code, repeat } }, page);
  });
</script></body></html>`;
}

const panels = new Map(); // page address -> its open tab, so a second link shows that tab instead of adding one

function openPanel(vscode, url, viewColumn = vscode.ViewColumn.One, name = "") {
  const open = panels.get(url);
  if (open) return open.reveal(undefined, true);
  // Alone it goes to the first group, where the browser tab goes too; the chat keeps the focus.
  const column = { viewColumn, preserveFocus: true };
  const panel = vscode.window.createWebviewPanel("openAsGitRepo.page", name ? `agent view: ${name}` : "agent view", column, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panels.set(url, panel);
  panel.onDidDispose(() => panels.delete(url));
  panel.webview.html = panelHtml(url);
}

// "/split?pages=<base64url of {"top","bottom","name"}>": two local pages in one fixed place, whatever was open before.
// `name` (a project's) goes in the lower tab's title, so two projects can be told apart.
function parseSplitQuery(query) {
  let pages;
  try {
    pages = JSON.parse(Buffer.from(query.replace(/^pages=/, ""), "base64url").toString("utf8"));
  } catch {
    return { error: "not a pair of pages" };
  }
  const [top, bottom] = [pages?.top, pages?.bottom].map((url) => parseBrowserQuery(`url=${url}`));
  if (top.error || bottom.error) return { error: top.error || bottom.error };
  return { top: top.url, bottom: bottom.url, name: String(pages.name ?? "").slice(0, 40) };
}

const leaves = (groups) => groups.flatMap((g) => (g.groups?.length ? leaves(g.groups) : [{}]));

const total = (groups) => groups.reduce((sum, g) => sum + g.size, 0);
const evenSizes = (groups) => groups.map((g) => ({ ...g, size: total(groups) / groups.length }));

// VS Code's editor layout is columns of rows (orientation 0), or plain rows when there is only one column (1).
const isRows = (l) => l.orientation === 1 && l.groups.length >= 2 && !l.groups.some((g) => g.groups?.length);
const isSplit = (l) => isRows(l) || (l.orientation === 0 && l.groups[0]?.groups?.length >= 2);

// The left column takes half the width, its rows share the height; columns to the right keep their proportions.
function evenLayout({ orientation, groups }) {
  if (orientation === 1) return { orientation, groups: evenSizes(groups) };
  const [left, ...right] = groups;
  const half = total(groups) / 2;
  const rest = right.map((g) => ({ ...g, size: (g.size / total(right)) * half }));
  return { orientation, groups: [{ ...left, groups: evenSizes(left.groups), size: half }, ...rest] };
}

const FOCUS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
const topTabs = new Map(); // a site's origin -> the owner's tab a split opened for it, so running it again does not reload it

// The site's own tab in the first group: shown again when it is still there, else opened.
async function showTop(vscode, top) {
  const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);
  const { origin } = new URL(top);
  const tabs = () => vscode.window.tabGroups.all[0].tabs;
  await run("workbench.action.focusFirstEditorGroup");
  const at = tabs().indexOf(topTabs.get(origin));
  if (at >= 0) return run("workbench.action.openEditorAtIndex", at);
  await run("workbench.action.browser.open", { url: top, reuseUrlFilter: origin });
  topTabs.set(origin, vscode.window.tabGroups.all[0].activeTab);
}

// Left column: the owner's own page on top, the shared one below. The chat's column and its focus stay as they were.
// Several projects share the two groups, a tab each in both; the last one opened is on screen.
async function openSplit(vscode, { top, bottom, name }) {
  const { tabGroups } = vscode.window;
  const run = (id, ...args) => vscode.commands.executeCommand(id, ...args);
  const layoutNow = () => run("vscode.getEditorLayout");
  const isClaude = (tab) => Boolean(tab.input?.viewType?.includes("claudeVSCodePanel"));
  const before = tabGroups.activeTabGroup.activeTab;

  if (!isSplit(await layoutNow()) || panels.get(bottom)?.viewColumn !== 2) {
    panels.get(bottom)?.dispose();
    await new Promise((r) => setTimeout(r, 200)); // its empty group closes by itself
    const layout = await layoutNow();
    if (layout.orientation === 1 && !isRows(layout)) await run("vscode.setEditorLayout", { orientation: 0, groups: leaves(layout.groups) });
    await run("workbench.action.focusFirstEditorGroup");
    if (tabGroups.all[0].tabs.some(isClaude)) await run("workbench.action.newGroupLeft");
    if (!isSplit(await layoutNow())) {
      await run("workbench.action.focusFirstEditorGroup");
      await run("workbench.action.newGroupBelow");
    }
  }
  await showTop(vscode, top);
  openPanel(vscode, bottom, 2, name);
  const home = tabGroups.all.find((g) => before && g.tabs.includes(before));
  // VS Code's browser tab takes the focus a moment after it opens, with no option against it: watch for that, give it back.
  for (let i = 0; home && FOCUS[home.viewColumn - 1] && i < 10; i++) {
    if (tabGroups.activeTabGroup.viewColumn !== home.viewColumn) await run(`workbench.action.focus${FOCUS[home.viewColumn - 1]}EditorGroup`);
    await new Promise((r) => setTimeout(r, 50));
  }
  // Last: a focus change can widen a group that is still small.
  await run("vscode.setEditorLayout", evenLayout(await layoutNow()));
}

function registerBrowserLink(vscode) {
  return vscode.window.registerUriHandler({
    async handleUri(uri) {
      if (uri.path === "/split") {
        const pages = parseSplitQuery(uri.query);
        if (pages.error) return void vscode.window.showWarningMessage(`Split link refused: ${pages.error}`);
        return openSplit(vscode, pages);
      }
      if (uri.path !== "/browser") {
        vscode.window.showWarningMessage(`Unknown link path: ${uri.path}`);
        return;
      }
      // VS Code reads the page's own "#..." as the link's fragment, so put it back.
      const { url, error } = parseBrowserQuery(uri.fragment ? `${uri.query}#${uri.fragment}` : uri.query);
      if (error) {
        vscode.window.showWarningMessage(`Browser link refused: ${error}`);
        return;
      }
      if (wantsPanel(url)) return openPanel(vscode, url);
      await vscode.commands.executeCommand("workbench.action.browser.open", url);
    },
  });
}

module.exports = { parseBrowserQuery, parseSplitQuery, evenLayout, registerBrowserLink };
