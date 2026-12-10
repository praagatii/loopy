import path from "node:path"
import { fileURLToPath } from "node:url"
import { EventStore } from "../core/store.js"
import {
  extractErrorMessage,
  isoTs,
  normalizeErrorText,
  readJsonl,
  resolveDataDir,
  safePreview,
  shortId,
  signatureFor,
  summarizeInput,
} from "../core/util.js"

function classify(state) {
  if (!state) return { ok: false, error: "missing tool state", exitCode: null }
  if (state.status === "error") {
    return {
      ok: false,
      error: safePreview(
        state.error || extractErrorMessage(state.metadata?.output, "tool execution error"),
        500,
      ),
      exitCode: null,
    }
  }
  const exitCode = typeof state.metadata?.exit === "number" ? state.metadata.exit : null
  const output = state.output ?? state.metadata?.output ?? ""
  if (exitCode !== null && exitCode !== 0) {
    return {
      ok: false,
      error: extractErrorMessage(output, `exit code ${exitCode}`),
      exitCode,
    }
  }
  return { ok: true, error: null, exitCode }
}

function callFromPart(part, timestamp) {
  const state = part.state || {}
  const start = Number.isFinite(state.time?.start) ? state.time.start : null
  const end = Number.isFinite(state.time?.end) ? state.time.end : null
  const { ok, error, exitCode } = classify(state)
  const input = state.input || {}
  const output = state.output ?? state.metadata?.output ?? ""
  return {
    id: shortId("call"),
    kind: "tool_call",
    ts: isoTs(end === null ? timestamp || Date.now() : end),
    sessionID: part.sessionID,
    messageID: part.messageID,
    callID: part.callID,
    tool: part.tool,
    internal: String(part.tool || "").startsWith("loopy_"),
    inputPreview: summarizeInput(input),
    signature: signatureFor(part.tool, input),
    status: state.status,
    ok,
    error: ok ? null : safePreview(error, 500),
    errorNormalized: ok ? null : normalizeErrorText(error),
    outputPreview: safePreview(output, 700),
    exitCode,
    title: safePreview(
      state.title || (typeof input.command === "string" ? input.command : ""),
      200,
    ),
    start,
    end,
    durationMs: start !== null && end !== null ? end - start : null,
    metadata: { exit: exitCode, truncated: state.metadata?.truncated === true },
  }
}

function usageFromStep(part, timestamp) {
  const tokens = part.tokens || {}
  const cache = tokens.cache || {}
  return {
    id: shortId("usage"),
    kind: "usage",
    ts: isoTs(timestamp || Date.now()),
    sessionID: part.sessionID,
    messageID: part.id || `${part.sessionID}:${timestamp}`,
    providerID: part.providerID || null,
    modelID: part.modelID || null,
    cost: Number(part.cost) || 0,
    tokens: {
      input: Number(tokens.input) || 0,
      output: Number(tokens.output) || 0,
      reasoning: Number(tokens.reasoning) || 0,
      cache: { read: Number(cache.read) || 0, write: Number(cache.write) || 0 },
      total:
        Number(tokens.total) ||
        (Number(tokens.input) || 0) +
          (Number(tokens.output) || 0) +
          (Number(tokens.reasoning) || 0),
    },
    durationMs: null,
  }
}

export function recordsFromJsonl(file) {
  const calls = []
  const usages = []
  for (const line of readJsonl(file)) {
    if (!line || typeof line.type !== "string") continue
    const timestamp = Number.isFinite(line.timestamp) ? line.timestamp : null
    if (line.type === "tool_use") {
      const part = line.part
      if (!part || part.type !== "tool") continue
      const status = part.state?.status
      if (status !== "completed" && status !== "error") continue
      const record = callFromPart(part, timestamp)
      if (record.sessionID && record.callID) calls.push(record)
    } else if (line.type === "step_finish") {
      const part = line.part
      if (!part || !part.sessionID) continue
      usages.push(usageFromStep(part, timestamp))
    }
  }
  return { calls, usages }
}

export function ingestJsonl({ file, dataDir = resolveDataDir(), title, directory } = {}) {
  if (!file) throw new Error("ingestJsonl requires a file")
  const store = new EventStore(dataDir)
  const existing = store.readEvents()
  const callIDs = new Set(
    existing.filter((event) => event.kind === "tool_call").map((event) => event.callID),
  )
  const messageIDs = new Set(
    existing.filter((event) => event.kind === "usage").map((event) => event.messageID),
  )
  const sessionIDs = new Set(
    existing.filter((event) => event.kind === "session").map((event) => event.sessionID),
  )

  const { calls, usages } = recordsFromJsonl(file)
  let addedCalls = 0
  let addedUsages = 0
  let skippedCalls = 0
  let skippedUsages = 0
  let sessionID = null

  for (const call of calls) {
    sessionID = sessionID || call.sessionID
    if (callIDs.has(call.callID)) {
      skippedCalls += 1
      continue
    }
    callIDs.add(call.callID)
    store.appendEvent(call)
    addedCalls += 1
  }
  for (const usage of usages) {
    sessionID = sessionID || usage.sessionID
    if (messageIDs.has(usage.messageID)) {
      skippedUsages += 1
      continue
    }
    messageIDs.add(usage.messageID)
    store.appendEvent(usage)
    addedUsages += 1
  }

  if (sessionID && !sessionIDs.has(sessionID)) {
    store.appendEvent({
      id: shortId("sess"),
      kind: "session",
      sessionID,
      ts: isoTs(),
      title: title || "Ingested OpenCode session",
      directory: directory || null,
    })
  }

  return {
    sessionID,
    dataDir: store.dir,
    addedCalls,
    addedUsages,
    skippedCalls,
    skippedUsages,
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2)
  const get = (name) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : null
  }
  const file = get("--file")
  if (!file) {
    console.error(
      "Usage: node scripts/ingest-json.js --file <opencode-json.jsonl> [--title <name>] [--dir <project>] [--data <dir>]",
    )
    process.exit(1)
  }
  const result = ingestJsonl({
    file: path.resolve(file),
    dataDir: get("--data") ? path.resolve(get("--data")) : resolveDataDir(),
    title: get("--title"),
    directory: get("--dir"),
  })
  console.log(`Ingested into ${result.dataDir}`)
  console.log(`  session: ${result.sessionID || "unknown"}`)
  console.log(`  calls:   +${result.addedCalls} (${result.skippedCalls} duplicates skipped)`)
  console.log(`  usage:   +${result.addedUsages} (${result.skippedUsages} duplicates skipped)`)
}
