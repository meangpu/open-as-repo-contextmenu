const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { profileNames } = require("../install-local.js");

test("the release goes into every profile VS Code lists, and a PC with none is fine", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "install-local-"));
  const file = path.join(dir, "storage.json");
  assert.deepEqual(profileNames(file), []);
  fs.writeFileSync(file, "{}");
  assert.deepEqual(profileNames(file), []);
  fs.writeFileSync(file, JSON.stringify({ userDataProfiles: [{ location: "a1", name: "Unity" }, { location: "b2", name: "My Game" }] }));
  assert.deepEqual(profileNames(file), ["Unity", "My Game"]);
  fs.rmSync(dir, { recursive: true });
});
