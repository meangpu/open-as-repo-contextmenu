const test = require("node:test");
const assert = require("node:assert/strict");
const { parseBrowserQuery, parseSplitQuery, evenLayout, registerBrowserLink } = require("../browserLink");

// A stand-in for the editor: records what the link opened.
function editor() {
  const seen = { browser: [], panels: [] };
  const vscode = {
    ViewColumn: { One: 1 },
    commands: { executeCommand: async (id, url) => seen.browser.push(url) },
    window: {
      registerUriHandler: (handler) => handler,
      showWarningMessage: () => {},
      createWebviewPanel: () => {
        const panel = { webview: {}, reveals: 0, reveal: () => panel.reveals++, onDidDispose: (fn) => (panel.close = fn) };
        seen.panels.push(panel);
        return panel;
      },
    },
  };
  const link = registerBrowserLink(vscode);
  // As VS Code does it: a "#..." in the page's address arrives as the link's fragment, not in its query.
  const open = (url) => {
    const [query, fragment = ""] = `url=${url}`.split("#");
    return link.handleUri({ path: "/browser", query, fragment });
  };
  return { seen, open };
}

test("#panel opens one tab with no address bar and shows it again; other pages use the browser tab", async () => {
  const { seen, open } = editor();
  await open("http://127.0.0.1:9300/#panel");
  await open("http://127.0.0.1:9300/#panel");
  assert.equal(seen.panels.length, 1);
  assert.equal(seen.panels[0].reveals, 1);
  assert.match(seen.panels[0].webview.html, /<iframe src="http:\/\/127\.0\.0\.1:9300\/#panel"/);
  seen.panels[0].close();
  await open("http://127.0.0.1:9300/#panel");
  assert.equal(seen.panels.length, 2, "a closed tab opens again");
  await open("http://127.0.0.1:5173/#/app");
  assert.deepEqual(seen.browser, ["http://127.0.0.1:5173/#/app"]);
  await open("https://example.com/#panel");
  assert.equal(seen.panels.length, 2, "not local: refused");
});

const splitQuery = (pages) => `pages=${Buffer.from(JSON.stringify(pages)).toString("base64url")}`;

test("a split link takes two local pages, addresses unchanged, and refuses anything else", () => {
  const pages = { top: "http://127.0.0.1:5190/?a=1&b=%20", bottom: "http://127.0.0.1:9300/#panel", name: "persona" };
  assert.deepEqual(parseSplitQuery(splitQuery(pages)), pages);
  assert.ok(parseSplitQuery(splitQuery({ ...pages, top: "https://example.com/" })).error);
  assert.ok(parseSplitQuery(splitQuery({ top: pages.top })).error);
  assert.ok(parseSplitQuery("pages=nonsense").error);
});

test("the left column gets half the width in equal rows, the rest keeps its proportions", () => {
  const got = evenLayout({ orientation: 0, groups: [{ size: 200, groups: [{ size: 700 }, { size: 100 }] }, { size: 600 }, { size: 200 }] });
  assert.deepEqual(got.groups, [{ size: 500, groups: [{ size: 400 }, { size: 400 }] }, { size: 375 }, { size: 125 }]);
  const rows = evenLayout({ orientation: 1, groups: [{ size: 700 }, { size: 100 }] });
  assert.deepEqual(rows.groups, [{ size: 400 }, { size: 400 }]);
});

test("local pages open", () => {
  assert.deepEqual(parseBrowserQuery("url=http://127.0.0.1:9300/"), { url: "http://127.0.0.1:9300/" });
  assert.deepEqual(parseBrowserQuery("url=http://localhost:5173/#/app/caravan"), { url: "http://localhost:5173/#/app/caravan" });
  assert.deepEqual(parseBrowserQuery("url=http://[::1]:8080/"), { url: "http://[::1]:8080/" });
});

test("a page URL keeps its own query", () => {
  assert.deepEqual(parseBrowserQuery("url=http://127.0.0.1:5173/?a=1&b=2"), { url: "http://127.0.0.1:5173/?a=1&b=2" });
});

test("anything not local is refused", () => {
  for (const bad of [
    "url=https://example.com/",
    "url=http://127.0.0.1.evil.com/",
    "url=http://localhost@evil.com/",
    "url=file:///etc/passwd",
    "url=javascript:alert(1)",
    "url=not a url",
    "page=http://127.0.0.1:9300/",
    "",
  ]) {
    assert.ok(parseBrowserQuery(bad).error, `should refuse: ${bad}`);
  }
});
