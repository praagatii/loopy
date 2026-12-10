import path from "node:path"
import { computeMetrics } from "../core/metrics.js"
import { EventStore } from "../core/store.js"
import { fmtDuration, fmtNumber, resolveDataDir } from "../core/util.js"

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith("--")) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next && !next.startsWith("--")) {
        out[key] = next
        i += 1
      } else {
        out[key] = true
      }
    } else {
      out._.push(token)
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const dataDir = path.resolve(args.data || process.env.LOOPY_HOME || resolveDataDir())
const store = new EventStore(dataDir)
const events = store.readEvents()

function timeOf(call) {
  if (Number.isFinite(call.start)) return call.start
  const parsed = Date.parse(call.ts)
  return Number.isFinite(parsed) ? parsed : 0
}

function sessionIDs() {
  return [...new Set(events.filter((e) => e.kind === "tool_call").map((e) => e.sessionID))]
}

const persisted = store.loadSessions()
function titleOf(id) {
  const info = persisted[id]
  if (info?.title) return info.title
  const event = [...events].reverse().find((e) => e.kind === "session" && e.sessionID === id && e.title)
  return event?.title || "(untitled)"
}

function summarize(id) {
  const calls = events.filter((event) => event.kind === "tool_call" && event.sessionID === id)
  const usages = events.filter((event) => event.kind === "usage" && event.sessionID === id)
  const metrics = computeMetrics(calls, usages)
  const findings = store.loadFindings().filter((finding) => finding.sessionID === id)
  const sessions = calls.map(timeOf).filter((value) => value > 0)
  return {
    id,
    title: titleOf(id),
    ...metrics,
    firstCall: sessions.length ? Math.min(...sessions) : null,
    lastCall: sessions.length ? Math.max(...sessions) : null,
    findingsTotal: findings.length,
    surfaced: findings.filter((finding) => (finding.surfacedCount || 0) > 0).length,
    validatedFindings: findings.filter((finding) => finding.status === "validated").length,
    failedFindings: findings.filter((finding) => finding.status === "failed").length,
    loops: findings.filter((finding) => finding.type === "potential_loop").length,
  }
}

let baselineID = args.baseline
let loopyID = args.loopy
const available = sessionIDs().sort((a, b) => (summarize(a).firstCall || 0) - (summarize(b).firstCall || 0))

if (!baselineID || !loopyID) {
  if (available.length === 2) {
    baselineID = baselineID || available[0]
    loopyID = loopyID || available[1]
  } else {
    console.log(`Loopy data directory: ${dataDir}`)
    console.log(`\nCaptured sessions (${available.length}):`)
    for (const id of available) {
      const summary = summarize(id)
      console.log(
        `  ${id}  ${fmtNumber(summary.totalCalls)} calls  ${fmtNumber(summary.failed)} failed  ${summary.title}`,
      )
    }
    console.log(
      "\nUsage: npm run compare -- --baseline <sessionID> --loopy <sessionID> [--data <dir>] [--json]",
    )
    process.exit(0)
  }
}

if (!available.includes(baselineID) || !available.includes(loopyID)) {
  console.error("One or both session IDs were not found in the captured data.")
  console.error(`Available: ${available.join(", ") || "(none)"}`)
  process.exit(1)
}

const baseline = summarize(baselineID)
const assisted = summarize(loopyID)

function fmt(kind, value) {
  if (kind === "rate") return `${Math.round((Number(value) || 0) * 1000) / 10}%`
  if (kind === "duration") return fmtDuration(value)
  if (kind === "cost") return Number(value) ? `$${Number(value).toFixed(4)}` : "-"
  return fmtNumber(value)
}

function delta(kind, before, after) {
  const diff = (Number(after) || 0) - (Number(before) || 0)
  const sign = diff > 0 ? "+" : diff < 0 ? "-" : ""
  if (diff === 0) return "0"
  if (kind === "rate") return `${sign}${(Math.abs(diff) * 100).toFixed(1)}pp`
  if (kind === "duration") return `${sign}${fmtDuration(Math.abs(diff))}`
  if (kind === "cost") return `${sign}$${Math.abs(diff).toFixed(4)}`
  return `${sign}${fmtNumber(Math.abs(diff))}`
}

const rows = [
  ["tool calls", "totalCalls", "int"],
  ["failed calls", "failed", "int"],
  ["repeated calls", "repeated", "int"],
  ["distinct signatures", "distinct", "int"],
  ["success rate", "successRate", "rate"],
  ["tool duration", "toolDurationMs", "duration"],
  ["session span", "spanMs", "duration"],
  ["tokens", "tokensTotal", "int"],
  ["cost", "cost", "cost"],
  ["findings", "findingsTotal", "int"],
  ["surfaced recommendations", "surfaced", "int"],
  ["validated recoveries", "validatedFindings", "int"],
  ["failed recoveries", "failedFindings", "int"],
  ["loop findings", "loops", "int"],
  ["loopy assists (internal calls)", "internalCalls", "int"],
]

function get(summary, key) {
  return key === "tokensTotal" ? summary.tokens.total : summary[key]
}

const table = rows.map(([label, key, kind]) => ({
  label,
  kind,
  before: get(baseline, key),
  after: get(assisted, key),
}))

if (args.json) {
  const payload = {
    dataDir,
    baseline: { ...baseline, tokensTotal: baseline.tokens.total },
    loopy: { ...assisted, tokensTotal: assisted.tokens.total },
    delta: Object.fromEntries(
      table.map((row) => [
        row.label,
        (Number(row.after) || 0) - (Number(row.before) || 0),
      ]),
    ),
  }
  console.log(JSON.stringify(payload, null, 2))
  process.exit(0)
}

const labelWidth = Math.max(...table.map((row) => row.label.length)) + 2
const colWidth = 18
const header = `${"metric".padEnd(labelWidth)}${"baseline".padStart(colWidth)}${"loopy".padStart(colWidth)}${"delta".padStart(colWidth)}`
console.log(`\nLoopy comparison`)
console.log(`data: ${dataDir}`)
console.log(`baseline: ${baseline.id}  ${baseline.title}`)
console.log(`loopy:    ${assisted.id}  ${assisted.title}\n`)
console.log(header)
console.log("-".repeat(header.length))
for (const row of table) {
  console.log(
    `${row.label.padEnd(labelWidth)}${fmt(row.kind, row.before).padStart(colWidth)}${fmt(row.kind, row.after).padStart(colWidth)}${delta(row.kind, row.before, row.after).padStart(colWidth)}`,
  )
}

const learning = Object.values(store.loadLearning())
if (learning.length) {
  const attempts = learning.reduce((sum, entry) => sum + (entry.attempts || 0), 0)
  const successes = learning.reduce((sum, entry) => sum + (entry.successes || 0), 0)
  console.log(
    `\nlearning: ${successes}/${attempts} observed recoveries succeeded (${attempts ? Math.round((successes / attempts) * 100) : 0}%)`,
  )
}

console.log(
  "\nAll values are computed from captured events. Internal loopy_* calls are excluded from agent metrics.",
)
