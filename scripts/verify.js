import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { resolveDataDir } from "../core/util.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)

function getArg(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : null
}

const project = path.resolve(getArg("--project") || process.cwd())
const configPath = path.join(project, "opencode.json")
const dataDir = path.resolve(getArg("--data") || process.env.LOOPY_HOME || resolveDataDir())

const checks = []

function check(ok, label, detail) {
  checks.push({ ok, label, detail })
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`)
  if (detail) console.log(`      ${detail}`)
}

console.log("Loopy connection check\n")

const probe = spawnSync("opencode --version", { shell: true, encoding: "utf8" })
const version = (probe.stdout || "").trim().split(/\r?\n/).pop() || ""
check(probe.status === 0, "OpenCode CLI available", version || "opencode not found on PATH")

check(existsSync(configPath), "opencode.json found", configPath)

let pluginOk = false
let pluginPath = null
if (existsSync(configPath)) {
  try {
    const config = JSON.parse(readFileSync(configPath, "utf8"))
    const plugins = Array.isArray(config.plugin) ? config.plugin : []
    const entry = plugins.find(
      (value) => typeof value === "string" && /(^|\/)plugin\/index\.ts$/.test(value.replace(/\\/g, "/")),
    )
    pluginOk = !!entry
    pluginPath = entry ? path.resolve(project, entry) : null
    check(pluginOk, "Loopy plugin configured", entry || "no plugin/index.ts entry in plugin[]")
    if (pluginPath) check(existsSync(pluginPath), "Plugin file exists", pluginPath)
  } catch (error) {
    check(false, "opencode.json parses", String(error?.message || error))
  }
} else {
  check(false, "Loopy plugin configured", "skipped (no config)")
}

check(
  existsSync(path.join(ROOT, "plugin", "index.ts")),
  "Loopy core present",
  path.join(ROOT, "plugin", "index.ts"),
)
check(
  existsSync(dataDir),
  "Data directory exists",
  dataDir + (existsSync(dataDir) ? "" : " (created after the first captured session)"),
)

const events = path.join(dataDir, "events.jsonl")
check(
  existsSync(events),
  "Events captured",
  existsSync(events) ? events : "no events yet; run an OpenCode session that uses a tool",
)

const failed = checks.filter((entry) => !entry.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
if (failed.length) {
  console.log("Next steps:")
  if (!pluginOk) {
    console.log("  - Add ../loopy/plugin/index.ts (or an absolute path) to opencode.json plugin[]")
  }
  if (!existsSync(events)) {
    console.log("  - Start OpenCode in the configured project, run a task, then re-check")
  }
  process.exit(1)
}
