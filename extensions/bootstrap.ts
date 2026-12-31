// Request-local routing for the enabled Principal skills via Pi's structured system prompt.
// Uses systemPromptOptions in before_agent_start (never context user-message splicing) to preserve
// strict role alternation on open-weight Jinja chat templates and RadixAttention/APC prefix caching.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const names = new Set([
  "architect",
  "build",
  "review",
  "debug",
  "git-ops",
  "plan",
  "investigate",
  "review-security",
  "review-perf",
  "test-engineer",
  "orchestrator",
  "refactor",
]);

/** Does this command come from the package pi-director? Its commands have other names in each version. */
function fromDirector({ sourceInfo }) {
  if (!isAbsolute(sourceInfo?.path ?? "")) return false;
  for (let dir = dirname(sourceInfo.path); ; dir = dirname(dir)) {
    try { return JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")).name === "pi-director"; }
    catch { if (dirname(dir) === dir) return false; }
  }
}

export default function bootstrapExtension(pi) {
  pi.registerCommand?.("principal", {
    description: "Practice offline with fictional data.",
    async handler(args, ctx) {
      try {
        const { openPractice } = await import(pathToFileURL(resolve(root, "practice/menu.mjs")).href);
        // The exercises for Computer and Director only help where those packages are installed.
        const commands = pi.getCommands?.() ?? [], there = new Set(commands.map(command => command.name));
        if (commands.some(fromDirector)) there.add("director");
        const missing = [["computer-review", "lab"], ["director", "check"]].filter(([name]) => !there.has(name)).map(([, key]) => key);
        await openPractice(args, { ui: ctx.ui, missing });
      } catch {
        ctx.ui.notify("Practice stopped without a verified result. Check the installation, Node 24 and Git. No production approval was granted.", "error");
      }
    },
  });

  let loadedVersion;
  try {
    const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    if (manifest.name === "principal-pi-skills") loadedVersion = manifest.version;
  } catch { /* Optional diagnostic only. */ }

  const removeVersionReporter = pi.events?.on("pi-daddy:ecosystem-versions:v1", request => {
    if (typeof request?.report === "function" && typeof loadedVersion === "string")
      request.report({ id: "principal-pi-skills", version: loadedVersion, root });
  });
  pi.on("session_shutdown", () => { removeVersionReporter?.(); });

  let cached;
  let failed = false;

  const refuse = (error, ctx) => {
    if (failed) return;
    failed = true;
    const message = `Principal routing unavailable: ${error.message}. Correct the resource and explicitly /reload before retrying.`;
    console.error(message);
    if (ctx?.hasUI && ctx.ui?.notify) ctx.ui.notify(message, "error");
  };

  pi.on("before_agent_start", async (event, ctx) => {
    if (failed) return;
    try {
      const commands = pi.getCommands();
      if (!Array.isArray(commands)) throw new Error("selected skill discovery is unavailable");
      const selected = new Set();
      for (const command of commands) {
        const name = typeof command.name === "string" && command.name.startsWith("skill:") ? command.name.slice(6) : null;
        if (command.source !== "skill" || !names.has(name)) continue;
        if (typeof command.sourceInfo?.path !== "string") continue;
        const expected = resolve(root, name, "SKILL.md");
        try {
          if (realpathSync(command.sourceInfo.path) !== realpathSync(expected)) continue;
        } catch (error) {
          if (resolve(command.sourceInfo.path) === expected) throw error;
          continue;
        }
        selected.add(name);
      }
      if (!selected.size) return;
      if (cached === undefined) {
        cached = readFileSync(resolve(root, "bootstrap", "BOOTSTRAP.md"), "utf8").trim()
          .replace(/references\/(learning|research|checkpoints)\.md/g, (p) => resolve(root, p));
        if (!cached) throw new Error("bootstrap file is empty");
      }
      // Tools are promised by search only where Pi's tool_search is on; it is off by default.
      const active = pi.getActiveTools?.() ?? [];
      const found = active.includes("tool_search") ? cached : cached.split("\n").filter((line) => !line.includes("`tool_search`")).join("\n");
      // Where Director leads, its own tool starts the sub-agents, and the search does not find delegate.
      const body = active.includes("subagent") ? found.replace("sub-agents (`delegate`), ", "") : found;
      const opts = event?.systemPromptOptions;
      if (opts && opts.forceSystemPrompt !== undefined) {
        opts.forceSystemPrompt += `\n\n<principal_routing>\n${body}\n</principal_routing>`;
      } else if (opts && typeof opts === "object") {
        opts.sections = { ...(opts.sections ?? {}), principal_routing: body };
      }
    } catch (error) {
      refuse(error, ctx);
    }
  });
}
