import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resolveDataDir } from "../core/util.js"
import { ingestJsonl } from "./ingest-json.js"
import { prepareDemo } from "./prepare-demo.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const RUNS_DIR = path.join(ROOT, "demo", "runs")
const COMPARE_SCRIPT = path.join(ROOT, "scripts", "compare.js")

const DEFAULT_PROMPT =
  "Run npm start in this project to verify the service starts. If it fails, fix the project so the service starts, then verify again. Keep the changes minimal."

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith("--")) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith("--")) {
      out[key] = next
      i += 1
    } else {
      out[key] = true
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const prompt = args.prompt || DEFAULT_PROMPT
const model = args.model || null
const timeout = Number(args["timeout-ms"] || 900000)
const dryRun = args["dry-run"] === true

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-")
}

function shellQuote(value) {
  const text = String(value)
  if (!/[\s"&|<>^%]/.test(text)) return text
  return `"${text.replace(/"/g, '\\"')}"`
}

function buildCommand(label, directory, title) {
  const parts = [
    "opencode",
    "run",
    "--auto",
    "--dir",
    directory,
    "--title",
    title,
    "--format",
    "json",
  ]
  if (model) parts.push("--model", model)
  parts.push(prompt)
  return parts.map(shellQuote).join(" ")
}

function extractSessionID(text) {
  const match = String(text || "").match(/ses_[A-Za-z0-9]+/)
  return match ? match[0] : null
}

function runSession(label, directory, title) {
  const command = buildCommand(label, directory, title)
  console.log(`\n[${label}] ${command}`)
  if (dryRun) return { sessionID: null, status: 0, log: null, dryRun: true }

  const startedAt = new Date().toISOString()
  const result = spawnSync(command, {
    cwd: ROOT,
    shell: true,
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, LOOPY_RUN_LABEL: label },
  })
  const stdout = result.stdout || ""
  const stderr = result.stderr || ""
  const sessionID = extractSessionID(stdout) || extractSessionID(stderr)

  mkdirSync(RUNS_DIR, { recursive: true })
  const fileBase = path.join(RUNS_DIR, `${label}-${stamp()}`)
  writeFileSync(`${fileBase}.jsonl`, stdout)
  writeFileSync(`${fileBase}.stderr.log`, stderr)
  const meta = {
    label,
    command,
    startedAt,
    finishedAt: new Date().toISOString(),
    status: result.status,
    signal: result.signal,
    timedOut: result.error?.code === "ETIMEDOUT",
    sessionID,
    stdout: `${path.basename(fileBase)}.jsonl`,
    stderr: `${path.basename(fileBase)}.stderr.log`,
  }
  writeFileSync(`${fileBase}.meta.json`, JSON.stringify(meta, null, 2) + "\n")

  const note = result.error ? ` (${result.error.message})` : ""
  console.log(`[${label}] exit=${result.status}${note} session=${sessionID || "unknown"}`)
  console.log(`[${label}] logs: ${path.relative(ROOT, fileBase)}.{jsonl,stderr.log}`)
  const tail = stderr.trim().split(/\r?\n/).slice(-8).join("\n")
  if (tail) console.log(`[${label}] stderr tail:\n${tail}`)
  return {
    sessionID,
    status: result.status,
    log: fileBase,
    stdoutPath: `${fileBase}.jsonl`,
    meta,
  }
}

function ensureOpencode() {
  const probe = spawnSync("opencode --version", { shell: true, encoding: "utf8" })
  if (probe.error || probe.status !== 0) {
    console.error("The `opencode` CLI is not available on PATH.")
    console.error("Install OpenCode, then re-run: npm run demo")
    process.exit(1)
  }
  console.log(`opencode: ${(probe.stdout || "").trim().split(/\r?\n/).pop()}`)
}

console.log("Loopy baseline-vs-assisted comparison")
console.log("Prompt is identical for both runs; only the Loopy plugin differs.")
ensureOpencode()

const dirs = prepareDemo()
console.log(`Fixture prepared at ${path.relative(ROOT, dirs.baseline)} and ${path.relative(ROOT, dirs.loopy)}`)

const baseline = runSession("baseline", dirs.baseline, "Loopy baseline")

prepareDemo()
const assisted = runSession("loopy", dirs.loopy, "Loopy assisted")

if (dryRun) {
  console.log("\nDry run complete. Remove --dry-run to capture real sessions.")
  process.exit(0)
}

if (!baseline.sessionID || !assisted.sessionID) {
  console.error("\nCould not determine both session IDs from OpenCode output.")
  console.error("Run `npm run compare` to list captured sessions and compare manually.")
  process.exit(1)
}

const dataDir = path.resolve(process.env.LOOPY_HOME || resolveDataDir())
const ingested = ingestJsonl({
  file: baseline.stdoutPath,
  dataDir,
  title: "Loopy baseline",
  directory: dirs.baseline,
})
console.log(
  `\n[baseline] ingested ${ingested.addedCalls} real calls and ${ingested.addedUsages} usage records (baseline has no plugin)`,
)

const summary = {
  at: new Date().toISOString(),
  prompt,
  model,
  baseline: baseline.meta,
  loopy: assisted.meta,
}
mkdirSync(RUNS_DIR, { recursive: true })
writeFileSync(path.join(RUNS_DIR, "last-comparison.json"), JSON.stringify(summary, null, 2) + "\n")

console.log("\nComparing captured sessions...")
const compare = spawnSync(
  process.execPath,
  [COMPARE_SCRIPT, "--baseline", baseline.sessionID, "--loopy", assisted.sessionID],
  { stdio: "inherit", cwd: ROOT },
)
process.exit(compare.status ?? 0)
