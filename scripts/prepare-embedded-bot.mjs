// Stages the match bot for the Windows app to run itself (no Docker): Node's runtime plus the
// bot's code and its runtime packages, in apps/desktop/src-tauri/resources/embedded-bot, which the
// app bundles. Runs before every desktop dev/build (apps/desktop/package.json).
//
// node.exe is copied from the Node running this script (no download), so build with Node 22.18 or
// newer: the bot's TypeScript runs directly on Node's type stripping.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bot = path.join(root, "match-bot");
const out = path.join(root, "apps", "desktop", "src-tauri", "resources", "embedded-bot");

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`The embedded bot needs Node 22.18+ (type stripping); this is Node ${process.versions.node}.`);
  process.exit(1);
}
if (process.platform !== "win32") {
  console.warn("prepare-embedded-bot: not on Windows, so there's no node.exe to bundle; skipping (the app is Windows-only).");
  fs.mkdirSync(out, { recursive: true });
  process.exit(0);
}

const npm = (args, cwd) => execFileSync(`npm ${args.join(" ")}`, { cwd, stdio: "inherit", shell: true });

// The bot's packages: install them in match-bot once if needed (CI), then copy and drop dev ones.
if (!fs.existsSync(path.join(bot, "node_modules", "steam-user"))) {
  console.log("prepare-embedded-bot: installing the bot's packages");
  npm(["ci", "--ignore-scripts"], bot);
}

// Don't ship packages with known high or critical vulnerabilities. If the audit can't run (offline),
// say so and carry on; set ALLOW_VULNERABLE_BOT=1 to build anyway (e.g. while waiting for a fix).
{
  let report = null;
  try {
    report = JSON.parse(execFileSync("npm audit --omit=dev --json", { cwd: bot, encoding: "utf8", shell: true, stdio: ["ignore", "pipe", "ignore"] }));
  } catch (e) {
    // npm audit exits non-zero when it finds something; its report is still on stdout.
    try {
      report = JSON.parse(e.stdout);
    } catch {
      report = null;
    }
  }
  const counts = report?.metadata?.vulnerabilities;
  if (!counts) {
    console.warn("prepare-embedded-bot: couldn't run npm audit (offline?); not checking the bot's packages for vulnerabilities.");
  } else if (counts.high + counts.critical > 0) {
    const names = Object.entries(report.vulnerabilities)
      .filter(([, v]) => v.severity === "high" || v.severity === "critical")
      .map(([n, v]) => `${n} (${v.severity})`);
    const msg = `prepare-embedded-bot: the bot's packages have known vulnerabilities: ${names.join(", ")}. Run npm audit in match-bot.`;
    if (process.env.ALLOW_VULNERABLE_BOT !== "1") {
      console.error(msg);
      process.exit(1);
    }
    console.warn(msg + " Building anyway (ALLOW_VULNERABLE_BOT=1).");
  } else {
    console.log(`prepare-embedded-bot: npm audit found no high or critical issues (${counts.total} lower).`);
  }
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(process.execPath, path.join(out, "node.exe"));
fs.cpSync(path.join(bot, "src"), path.join(out, "src"), { recursive: true });
for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(bot, f), path.join(out, f));
fs.cpSync(path.join(bot, "node_modules"), path.join(out, "node_modules"), { recursive: true });
npm(["prune", "--omit=dev", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"], out);
fs.writeFileSync(path.join(out, "node-version.txt"), process.versions.node);

// Never ship secrets or runtime data, even if they were lying around.
for (const name of [".env", "data", "demos"]) {
  if (fs.existsSync(path.join(out, name))) throw new Error(`prepare-embedded-bot: ${name} ended up in the bundle`);
}
const size = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
console.log(`prepare-embedded-bot: staged Node ${process.versions.node} and the bot (${(size(out) / 1e6).toFixed(0)} MB) in ${path.relative(root, out)}`);
