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

function openPanel(vscode, url) {
  const open = panels.get(url);
  if (open) return open.reveal(undefined, true);
  // First group, where the browser tab goes too; the chat keeps the focus.
  const column = { viewColumn: vscode.ViewColumn.One, preserveFocus: true };
  const panel = vscode.window.createWebviewPanel("openAsGitRepo.page", "agent view", column, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panels.set(url, panel);
  panel.onDidDispose(() => panels.delete(url));
  panel.webview.html = panelHtml(url);
}

function registerBrowserLink(vscode) {
  return vscode.window.registerUriHandler({
    async handleUri(uri) {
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

module.exports = { parseBrowserQuery, registerBrowserLink };
