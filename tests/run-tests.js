import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Intelligence } from "../core/intelligence.js"
import { EventStore } from "../core/store.js"
import { computeMetrics } from "../core/metrics.js"
import { publicKnownErrors, loadKnownErrors } from "../core/known-errors.js"
import {
  normalizeErrorText,
  safePreview,
  signatureFor,
  summarizeInput,
} from "../core/util.js"

const tmpDirs = []
let sequence = 0
const BASE = Date.parse("2026-01-01T00:00:00.000Z")

function makeHarness(name = "test") {
  const dir = mkdtempSync(path.join(tmpdir(), `loopy-${name}-`))
  tmpDirs.push(dir)
  const store = new EventStore(dir)
  const intel = new Intelligence(store)
  return { dir, store, intel }
}

function makeCall(sessionID, tool, input, options = {}) {
  sequence += 1
  const start = options.start ?? BASE + sequence * 1000
  const end = start + 120
  const ok = options.ok !== false
  const error = ok ? null : options.error || "tool failed"
  return {
    id: `call_${sequence}`,
    kind: "tool_call",
    ts: new Date(end).toISOString(),
    sessionID,
    messageID: `msg_${sequence}`,
    callID: `call_${sequence}`,
    tool,
    internal: String(tool).startsWith("loopy_"),
    inputPreview: summarizeInput(input),
    signature: signatureFor(tool, input),
    status: "completed",
    ok,
    error,
    errorNormalized: ok ? null : normalizeErrorText(error),
    outputPreview: options.output || "",
    exitCode: options.exitCode ?? (ok ? 0 : 1),
    title: "",
    start,
    end,
    durationMs: end - start,
    metadata: { exit: options.exitCode ?? (ok ? 0 : 1), truncated: false },
  }
}

function makeUsage(sessionID, messageID, tokens, cost = 0) {
  return {
    id: `usage_${messageID}`,
    kind: "usage",
    ts: new Date(BASE + 500000).toISOString(),
    sessionID,
    messageID,
    providerID: "test",
    modelID: "test-model",
    cost,
    tokens: {
      input: tokens.input || 0,
      output: tokens.output || 0,
      reasoning: tokens.reasoning || 0,
      cache: { read: tokens.cacheRead || 0, write: tokens.cacheWrite || 0 },
      total:
        tokens.total ||
        (tokens.input || 0) + (tokens.output || 0) + (tokens.reasoning || 0),
    },
    durationMs: 1000,
  }
}

function recordFailure(intel, sessionID, tool, input, error) {
  return intel.recordCall(makeCall(sessionID, tool, input, { ok: false, error }))
}

function findingsOf(intel, sessionID, type) {
  return intel
    .getFindings(sessionID, true)
    .filter((finding) => (type ? finding.type === type : true))
}

const results = []

function test(name, fn) {
  try {
    fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error?.message || error}`)
  }
}

function section(title) {
  console.log(`\n== ${title} ==`)
}

section("Phase 1 acceptance tests")

test("1. normal execution is captured, persisted and retrievable", () => {
  const { store, intel } = makeHarness("normal")
  const sessionID = "ses_normal"
  intel.recordSession({ sessionID, title: "Normal", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordCall(makeCall(sessionID, "bash", { command: "npm test" }))
  intel.recordCall(makeCall(sessionID, "read", { filePath: "package.json" }))

  const events = store.readEvents()
  assert.equal(events.filter((event) => event.kind === "tool_call").length, 3)
  assert.ok(events.some((event) => event.kind === "session"))

  const metrics = intel.getMetrics(sessionID)
  assert.equal(metrics.totalCalls, 3)
  assert.equal(metrics.success, 3)
  assert.equal(metrics.failed, 0)
  assert.equal(metrics.successRate, 1)

  const reloaded = new Intelligence(new EventStore(store.dir))
  assert.equal(reloaded.getMetrics(sessionID).totalCalls, 3)
  assert.equal(reloaded.getFindings(sessionID).length, 0)
})

test("2. failed execution produces a structured finding", () => {
  const { intel } = makeHarness("failed")
  const sessionID = "ses_failed"
  intel.recordSession({ sessionID, title: "Failed", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  const error = "Error: ENOENT: no such file or directory, open 'config/service.json'"
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)

  const findings = findingsOf(intel, sessionID)
  assert.equal(findings.length, 1)
  const finding = findings[0]
  assert.equal(finding.type, "repeated_failure")
  assert.equal(finding.status, "open")
  assert.equal(finding.severity, "high")
  assert.equal(finding.occurrenceCount, 2)
  assert.ok(finding.evidence.length >= 2)
  assert.ok(finding.likelyCause)
  assert.ok(finding.recommendation)
  assert.ok(finding.title.includes("bash"))
  assert.ok(finding.errorSample.includes("ENOENT"))
})

test("3. repeated failure updates one issue instead of duplicating", () => {
  const { intel } = makeHarness("repeat")
  const sessionID = "ses_repeat"
  intel.recordSession({ sessionID, title: "Repeat", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  const error = "Error: EAGAIN: resource temporarily unavailable"
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)

  const findings = findingsOf(intel, sessionID)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].occurrenceCount, 3)
  assert.equal(new Set(findings[0].evidence).size, 3)
})

test("4. known-error catalogue is matched with confidence and recovery", () => {
  const { intel } = makeHarness("known")
  const sessionID = "ses_known"
  intel.recordSession({ sessionID, title: "Known", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  const error = "Error: ENOENT: no such file or directory, open 'config/service.json'"
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, error)

  const finding = findingsOf(intel, sessionID, "repeated_failure")[0]
  assert.equal(finding.knownErrorId, "missing_file")
  assert.equal(finding.knownErrorLabel, "Missing file or path")
  assert.ok(finding.confidence > 0.8)
  assert.ok(finding.recommendation.includes("known pattern"))
  assert.ok(finding.recommendation.toLowerCase().includes("path"))
})

test("5. distinct error categories are not merged", () => {
  const { intel } = makeHarness("distinct")
  const sessionID = "ses_distinct"
  intel.recordSession({ sessionID, title: "Distinct", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  recordFailure(intel, sessionID, "bash", { command: "cat missing.txt" }, "ENOENT: no such file or directory")
  recordFailure(intel, sessionID, "bash", { command: "cat missing.txt" }, "ENOENT: no such file or directory")
  recordFailure(intel, sessionID, "bash", { command: "cat secret.txt" }, "EACCES: permission denied")
  recordFailure(intel, sessionID, "bash", { command: "cat secret.txt" }, "EACCES: permission denied")

  const findings = findingsOf(intel, sessionID, "repeated_failure")
  assert.equal(findings.length, 2)
  assert.equal(new Set(findings.map((finding) => finding.key)).size, 2)
  assert.deepEqual(
    new Set(findings.map((finding) => finding.knownErrorId)),
    new Set(["missing_file", "permission_denied"]),
  )
})

test("6. persistence survives a restart", () => {
  const { store, intel } = makeHarness("persist")
  const sessionID = "ses_persist"
  intel.recordSession({ sessionID, title: "Persist", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, "EAGAIN: resource temporarily unavailable")
  recordFailure(intel, sessionID, "bash", { command: "npm start" }, "EAGAIN: resource temporarily unavailable")
  intel.recordUsage(makeUsage(sessionID, "msg_persist", { input: 100, output: 40, total: 140 }, 0.002))

  const before = intel.getMetrics(sessionID)
  const restartedStore = new EventStore(store.dir)
  const restarted = new Intelligence(restartedStore)
  const after = restarted.getMetrics(sessionID)

  assert.equal(after.totalCalls, before.totalCalls)
  assert.equal(after.tokens.input, 100)
  assert.equal(after.tokens.output, 40)
  assert.equal(after.cost, 0.002)
  assert.equal(restarted.getFindings(sessionID).length, 1)
  assert.equal(restarted.getFindings(sessionID)[0].knownErrorId, "resource_unavailable")
})

test("7. legitimate repetition is not misclassified as failure or loop", () => {
  const { intel } = makeHarness("falsepositive")
  const sessionID = "ses_fp"
  intel.recordSession({ sessionID, title: "False positive", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordCall(makeCall(sessionID, "bash", { command: "ls" }))
  intel.recordCall(makeCall(sessionID, "read", { filePath: "package.json" }))

  const findings = findingsOf(intel, sessionID)
  assert.equal(findings.length, 0)
  assert.equal(intel.getMetrics(sessionID).failed, 0)
})

section("Additional core checks")

test("loop detection fires on a dominated call window", () => {
  const { intel } = makeHarness("loop")
  const sessionID = "ses_loop"
  intel.recordSession({ sessionID, title: "Loop", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  for (let i = 0; i < 6; i += 1) {
    intel.recordCall(makeCall(sessionID, "bash", { command: i % 2 === 0 ? "npm start" : "npm test" }))
  }
  assert.ok(findingsOf(intel, sessionID, "potential_loop").length >= 1)
})

test("duplicate events are ignored by callID and messageID", () => {
  const { store, intel } = makeHarness("dedupe")
  const sessionID = "ses_dedupe"
  intel.recordSession({ sessionID, title: "Dedupe", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  const call = makeCall(sessionID, "bash", { command: "git status" })
  intel.recordCall(call)
  const second = intel.recordCall(call)
  assert.equal(second.skipped, true)
  assert.equal(store.readEvents().filter((event) => event.callID === call.callID).length, 1)

  const usage = makeUsage(sessionID, "msg_dedupe", { input: 10, output: 5, total: 15 })
  intel.recordUsage(usage)
  const duplicate = intel.recordUsage(usage)
  assert.equal(duplicate.skipped, true)
  assert.equal(store.readEvents().filter((event) => event.kind === "usage").length, 1)
})

test("internal loopy calls are stored but excluded from metrics", () => {
  const { intel } = makeHarness("internal")
  const sessionID = "ses_internal"
  intel.recordSession({ sessionID, title: "Internal", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  intel.recordCall(makeCall(sessionID, "loopy_insights", {}))
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  const metrics = intel.getMetrics(sessionID)
  assert.equal(metrics.totalCalls, 1)
  assert.equal(metrics.internalCalls, 1)
})

test("token usage and repeated-call metrics are accurate", () => {
  const { intel } = makeHarness("metrics")
  const sessionID = "ses_metrics"
  intel.recordSession({ sessionID, title: "Metrics", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordCall(makeCall(sessionID, "bash", { command: "git status" }))
  intel.recordUsage(
    makeUsage(sessionID, "msg_metrics", {
      input: 1000,
      output: 250,
      reasoning: 50,
      cacheRead: 400,
      cacheWrite: 100,
      total: 1300,
    }, 0.01),
  )
  const metrics = intel.getMetrics(sessionID)
  assert.equal(metrics.repeated, 2)
  assert.equal(metrics.distinct, 1)
  assert.equal(metrics.tokens.input, 1000)
  assert.equal(metrics.tokens.output, 250)
  assert.equal(metrics.tokens.reasoning, 50)
  assert.equal(metrics.tokens.cacheRead, 400)
  assert.equal(metrics.tokens.cacheWrite, 100)
  assert.equal(metrics.tokens.total, 1300)
  assert.equal(metrics.cost, 0.01)
})

test("known-error library is extensible without code changes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "loopy-custom-"))
  tmpDirs.push(dir)
  writeFileSync(
    path.join(dir, "known-errors.json"),
    JSON.stringify({
      errors: [
        {
          id: "custom_deploy",
          label: "Deploy blocked",
          severity: "high",
          containsAny: ["deployment blocked"],
          cause: "A release gate blocked the deployment.",
          recovery: "Open the gate or fix the blocking check before redeploying.",
          effectiveness: 0.6,
          risk: "low",
        },
      ],
    }),
  )
  const store = new EventStore(dir)
  const intel = new Intelligence(store)
  const sessionID = "ses_custom"
  intel.recordSession({ sessionID, title: "Custom", directory: "C:/demo", ts: new Date(BASE).toISOString() })
  recordFailure(intel, sessionID, "bash", { command: "deploy" }, "deployment blocked by policy")
  recordFailure(intel, sessionID, "bash", { command: "deploy" }, "deployment blocked by policy")

  const finding = findingsOf(intel, sessionID, "repeated_failure")[0]
  assert.equal(finding.knownErrorId, "custom_deploy")
  assert.equal(finding.knownErrorLabel, "Deploy blocked")

  const library = publicKnownErrors(loadKnownErrors(dir))
  assert.ok(library.some((entry) => entry.id === "custom_deploy"))
  assert.ok(library.some((entry) => entry.id === "missing_file"))
})

test("secrets are redacted from captured previews", () => {
  const preview = safePreview("api_key=supersecret123 token=abcdefgh")
  assert.ok(!preview.includes("supersecret123"))
  assert.ok(!preview.includes("abcdefgh"))
  assert.ok(preview.includes("REDACTED"))
})

test("metrics module ignores internal calls directly", () => {
  const sessionID = "ses_direct"
  const calls = [
    makeCall(sessionID, "loopy_status", {}),
    makeCall(sessionID, "bash", { command: "git status" }),
  ]
  const metrics = computeMetrics(calls, [])
  assert.equal(metrics.totalCalls, 1)
  assert.equal(metrics.internalCalls, 1)
})

for (const dir of tmpDirs) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // ignore cleanup failures
  }
}

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} tests passed`)
if (failed.length) {
  console.log("Failed:")
  for (const result of failed) console.log(`  - ${result.name}: ${result.error?.message || result.error}`)
  process.exitCode = 1
}
