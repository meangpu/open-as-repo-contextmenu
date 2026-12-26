const test = require("node:test");
const assert = require("node:assert/strict");
const { registerAgentProjects } = require("../agentProjects");

// A stand-in for the editor: `choose` picks from the shown items.
function editor(choose) {
  const seen = { items: null, errors: [] };
  const vscode = {
    commands: { registerCommand: (id, fn) => ({ id, fn }) },
    window: {
      showQuickPick: async (items) => choose((seen.items = items)),
      showErrorMessage: (text) => seen.errors.push(text),
    },
  };
  return { seen, vscode };
}
const LIST = JSON.stringify([
  { name: "persona-journey", detail: "running", value: "persona-journey" },
  { name: "none", detail: "no project", value: "--no-project" },
]);

test("the picker shows the skill's projects and hands the task the picked one", async () => {
  const { seen, vscode } = editor((items) => items[1]);
  const { id, fn } = registerAgentProjects(vscode, async () => LIST);
  assert.equal(id, "openAsGitRepo.pickAgentProject");
  assert.equal(await fn(), "--no-project");
  assert.deepEqual(seen.items[0], { label: "persona-journey", description: "running", value: "persona-journey" });
});

test("Esc stops the task; a list that cannot be read says so", async () => {
  const esc = editor(() => undefined);
  assert.equal(await registerAgentProjects(esc.vscode, async () => LIST).fn(), undefined);
  assert.deepEqual(esc.seen.errors, []);
  const broken = editor(() => undefined);
  assert.equal(await registerAgentProjects(broken.vscode, async () => { throw new Error("no such file"); }).fn(), undefined);
  assert.match(broken.seen.errors[0], /no such file/);
});
