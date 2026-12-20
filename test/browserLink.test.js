const test = require("node:test");
const assert = require("node:assert/strict");
const { parseBrowserQuery } = require("../browserLink");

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
