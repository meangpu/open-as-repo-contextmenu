// The picker of the "agent view" task: tasks.json names this command as its input, so the task lists every project the
// skill knows (meAIPipelines, skills/me-agent-view/scripts/projects.ts) and nobody keeps a list in tasks.json.
// Kept free of require("vscode") so test/agentProjects.test.js runs in plain node.
const { execFile } = require("child_process");
const os = require("os");
const path = require("path");

const LIST = path.join(os.homedir(), ".claude", "skills", "me-agent-view", "scripts", "projects.ts");

const readList = () =>
  new Promise((resolve, reject) => {
    execFile("node", [LIST, "--json"], { windowsHide: true, timeout: 15000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

// Returns the picked project's argument for the task's command, or undefined (the task does not run) on Esc or an error.
function registerAgentProjects(vscode, list = readList) {
  return vscode.commands.registerCommand("openAsGitRepo.pickAgentProject", async () => {
    try {
      const items = JSON.parse(await list()).map(({ name, detail, value }) => ({ label: name, description: detail, value }));
      const picked = await vscode.window.showQuickPick(items, { title: "Agent view: which project?" });
      return picked?.value;
    } catch (err) {
      vscode.window.showErrorMessage(`No project list for the agent view (pull meAIPipelines?): ${err.message}`);
      return undefined;
    }
  });
}

module.exports = { registerAgentProjects };
