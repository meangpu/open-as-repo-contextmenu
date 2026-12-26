// install-local - installs this version's .vsix into every VS Code profile on this PC.
// Usage:  npm run install-local     (after `vsce package`; `npm run release` runs both)
// `code --install-extension` alone reaches the default profile only, so the other profiles keep an old version.
// Exit:   0 every profile has it, 1 one failed or the .vsix is missing
const { execSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const CONFIG = {
  win32: process.env.APPDATA ?? "",
  darwin: path.join(os.homedir(), "Library", "Application Support"),
  linux: process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
};

// The names of the profiles made by hand; the default one has no entry there.
function profileNames(storageFile) {
  if (!fs.existsSync(storageFile)) return [];
  return (JSON.parse(fs.readFileSync(storageFile, "utf8")).userDataProfiles ?? []).map((p) => p.name);
}

function main() {
  const vsix = path.join(__dirname, `open-as-git-repo-${require("./package.json").version}.vsix`);
  if (!fs.existsSync(vsix)) throw new Error(`no ${vsix}: run npm run release`);
  const names = profileNames(path.join(CONFIG[process.platform] ?? CONFIG.linux, "Code", "User", "globalStorage", "storage.json"));
  for (const name of [null, ...names]) {
    const profile = name === null ? "" : ` --profile ${JSON.stringify(name)}`;
    console.log(`== ${name ?? "default profile"}`);
    // Through a shell: on Windows `code` is code.cmd.
    execSync(`code --install-extension ${JSON.stringify(vsix)} --force${profile}`, { stdio: "inherit" });
  }
}

module.exports = { profileNames };
if (require.main === module) main();
