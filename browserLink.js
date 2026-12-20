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

function registerBrowserLink(vscode) {
  return vscode.window.registerUriHandler({
    async handleUri(uri) {
      if (uri.path !== "/browser") {
        vscode.window.showWarningMessage(`Unknown link path: ${uri.path}`);
        return;
      }
      const { url, error } = parseBrowserQuery(uri.query);
      if (error) {
        vscode.window.showWarningMessage(`Browser link refused: ${error}`);
        return;
      }
      await vscode.commands.executeCommand("workbench.action.browser.open", url);
    },
  });
}

module.exports = { parseBrowserQuery, registerBrowserLink };
