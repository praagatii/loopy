import http from "node:http"
import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { computeMetrics } from "../core/metrics.js"
import { EventStore } from "../core/store.js"
import { loadKnownErrors, publicKnownErrors } from "../core/known-errors.js"
import { resolveDataDir } from "../core/util.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(HERE, "public")
const INSTALL_PAGE = path.join(HERE, "..", "site", "index.html")

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith("--")) continue
    const key = token.slice(2)
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true"
    args[key] = value
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(`Loopy dashboard

Usage: node dashboard/server.js [options]

  --port <n>     Port to listen on (default 4591, or LOOPY_PORT)
  --host <h>     Host to bind (default 127.0.0.1)
  --data <dir>   Data directory (default LOOPY_HOME or <repo>/data)

Then open http://127.0.0.1:<port>/`)
  process.exit(0)
}

const dataDir = path.resolve(args.data || process.env.LOOPY_HOME || resolveDataDir())
const port = Number(args.port || process.env.LOOPY_PORT || 4591)
const host = args.host || "127.0.0.1"
const store = new EventStore(dataDir)

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
}

function severityRank(value) {
  return { info: 0, low: 1, medium: 2, high: 3, critical: 4 }[value] ?? 0
}

function publicCall(call) {
  return {
    id: call.id,
    ts: call.ts,
    callID: call.callID,
    tool: call.tool,
    internal: !!call.internal,
    status: call.status,
    ok: !!call.ok,
    error: call.error || null,
    inputPreview: call.inputPreview || "",
    outputPreview: call.outputPreview || "",
    exitCode: call.exitCode ?? null,
    title: call.title || "",
    start: call.start ?? null,
    end: call.end ?? null,
    durationMs: call.durationMs ?? null,
    signature: call.signature || null,
  }
}

function publicFinding(finding) {
  return {
    id: finding.id,
    sessionID: finding.sessionID,
    type: finding.type,
    status: finding.status,
    severity: finding.severity,
    title: finding.title,
    summary: finding.summary,
    likelyCause: finding.likelyCause,
    recommendation: finding.recommendation,
    knownErrorId: finding.knownErrorId,
    knownErrorLabel: finding.knownErrorLabel,
    confidence: finding.confidence,
    effectiveness: finding.effectiveness,
    risk: finding.risk,
    evidence: finding.evidence || [],
    errorSample: finding.errorSample || "",
    occurrenceCount: finding.occurrenceCount || 1,
    surfacedCount: finding.surfacedCount || 0,
    recoveryAttempts: finding.recoveryAttempts || 0,
    validation: finding.validation || null,
    createdAt: finding.createdAt,
    updatedAt: finding.updatedAt,
    lastSeenAt: finding.lastSeenAt,
  }
}

export function buildDataset() {
  const events = store.readEvents()
  const findings = store.loadFindings()
  const learning = store.loadLearning()
  const persistedSessions = store.loadSessions()

  const sessions = new Map()
  const ensure = (id) => {
    if (!id) return null
    if (!sessions.has(id)) {
      sessions.set(id, {
        id,
        sessionID: id,
        title: null,
        directory: null,
        calls: [],
        usages: [],
        errors: [],
        createdAt: null,
        updatedAt: null,
      })
    }
    return sessions.get(id)
  }
  const touch = (session, ts) => {
    if (!ts) return
    if (!session.createdAt || ts < session.createdAt) session.createdAt = ts
    if (!session.updatedAt || ts > session.updatedAt) session.updatedAt = ts
  }

  for (const event of events) {
    if (!event || typeof event !== "object") continue
    if (event.kind === "session") {
      const session = ensure(event.sessionID)
      if (!session) continue
      if (event.title) session.title = event.title
      if (event.directory) session.directory = event.directory
      touch(session, event.ts)
    } else if (event.kind === "tool_call") {
      const session = ensure(event.sessionID)
      if (!session) continue
      session.calls.push(event)
      touch(session, event.ts)
    } else if (event.kind === "usage") {
      const session = ensure(event.sessionID)
      if (!session) continue
      session.usages.push(event)
      touch(session, event.ts)
    } else if (event.kind === "session_error") {
      const session = ensure(event.sessionID)
      if (!session) continue
      session.errors.push({ ts: event.ts, error: event.error })
      touch(session, event.ts)
    }
  }

  for (const [id, info] of Object.entries(persistedSessions)) {
    const session = ensure(id)
    if (!session || !info) continue
    if (info.title) session.title = info.title
    if (info.directory) session.directory = info.directory
    touch(session, info.createdAt)
    touch(session, info.updatedAt)
  }

  const now = Date.now()
  const list = []
  for (const session of sessions.values()) {
    const metrics = computeMetrics(session.calls, session.usages)
    const ownFindings = findings
      .filter((finding) => finding.sessionID === session.id)
      .map(publicFinding)
      .sort(
        (a, b) =>
          severityRank(b.severity) - severityRank(a.severity) ||
          Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      )
    const merged = {
      ...metrics,
      findingsTotal: ownFindings.length,
      openFindings: ownFindings.filter(
        (finding) => finding.status === "open" || finding.status === "surfaced",
      ).length,
      validatedFindings: ownFindings.filter((finding) => finding.status === "validated").length,
      failedFindings: ownFindings.filter((finding) => finding.status === "failed").length,
      loops: ownFindings.filter((finding) => finding.type === "potential_loop").length,
      surfaced: ownFindings.filter((finding) => finding.surfacedCount > 0).length,
    }
    const calls = [...session.calls]
      .sort(
        (a, b) =>
          (Number.isFinite(b.start) ? b.start : Date.parse(b.ts)) -
          (Number.isFinite(a.start) ? a.start : Date.parse(a.ts)),
      )
      .slice(0, 500)
      .map(publicCall)

    list.push({
      id: session.id,
      sessionID: session.id,
      title: session.title,
      directory: session.directory,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      metrics: merged,
      calls,
      findings: ownFindings,
      errors: session.errors.slice(-20),
    })
  }

  list.sort((a, b) => {
    const at = a.metrics.lastTs || Date.parse(a.updatedAt) || 0
    const bt = b.metrics.lastTs || Date.parse(b.updatedAt) || 0
    return bt - at
  })

  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  const totals = {
    sessionCount: list.length,
    totalCalls: 0,
    internalCalls: 0,
    success: 0,
    failed: 0,
    repeated: 0,
    distinct: 0,
    successRate: 0,
    toolDurationMs: 0,
    spanMs: 0,
    cost: 0,
    findingsTotal: 0,
    openFindings: 0,
    validatedFindings: 0,
    failedFindings: 0,
    loops: 0,
    surfaced: 0,
    tokens,
  }
  const firsts = []
  const lasts = []
  for (const session of list) {
    const m = session.metrics
    totals.totalCalls += m.totalCalls
    totals.internalCalls += m.internalCalls
    totals.success += m.success
    totals.failed += m.failed
    totals.repeated += m.repeated
    totals.toolDurationMs += m.toolDurationMs
    totals.cost += m.cost
    totals.findingsTotal += m.findingsTotal
    totals.openFindings += m.openFindings
    totals.validatedFindings += m.validatedFindings
    totals.failedFindings += m.failedFindings
    totals.loops += m.loops
    totals.surfaced += m.surfaced
    for (const key of ["input", "output", "reasoning", "cacheRead", "cacheWrite", "total"]) {
      totals.tokens[key] += m.tokens[key] || 0
    }
    if (m.firstTs) firsts.push(m.firstTs)
    if (m.lastTs) lasts.push(m.lastTs)
  }
  if (totals.totalCalls) totals.successRate = totals.success / totals.totalCalls
  totals.spanMs = firsts.length && lasts.length ? Math.max(...lasts) - Math.min(...firsts) : 0

  const globalSignatures = new Set()
  for (const event of events) {
    if (event?.kind !== "tool_call" || event.internal) continue
    if (event.signature) globalSignatures.add(event.signature)
  }
  totals.distinct = globalSignatures.size

  const knownErrors = publicKnownErrors(loadKnownErrors(dataDir))

  return {
    generatedAt: new Date(now).toISOString(),
    dataDir,
    totals,
    sessions: list,
    findings: findings.map(publicFinding).sort(
      (a, b) =>
        severityRank(b.severity) - severityRank(a.severity) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    ),
    learning,
    knownErrors,
  }
}

const clients = new Set()

function signature() {
  const files = [
    store.eventsFile,
    store.findingsFile,
    store.learningFile,
    store.sessionsFile,
  ]
  const parts = []
  for (const file of files) {
    try {
      const stat = statSync(file)
      parts.push(`${stat.mtimeMs}:${stat.size}`)
    } catch {
      parts.push("missing")
    }
  }
  return parts.join("|")
}

let lastSignature = signature()
setInterval(() => {
  const next = signature()
  if (next === lastSignature) return
  lastSignature = next
  for (const res of clients) {
    try {
      res.write("data: changed\n\n")
    } catch {
      clients.delete(res)
    }
  }
}, 1200).unref?.()

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  })
  res.end(body)
}

function serveStatic(res, pathname) {
  let relative = decodeURIComponent(pathname)
  if (relative === "/") relative = "/index.html"
  const resolved = path.resolve(PUBLIC_DIR, `.${relative}`)
  if (!resolved.startsWith(PUBLIC_DIR) || !existsSync(resolved) || !statSync(resolved).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
    res.end("Not found")
    return
  }
  const ext = path.extname(resolved).toLowerCase()
  const body = readFileSync(resolved)
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": "no-store",
    "content-length": body.length,
  })
  res.end(body)
}

const server = http.createServer((req, res) => {
  let url
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`)
  } catch {
    res.writeHead(400)
    res.end("Bad request")
    return
  }

  if (url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, dataDir, now: new Date().toISOString() })
    return
  }

  if (url.pathname === "/install" || url.pathname === "/install/") {
    try {
      const body = readFileSync(INSTALL_PAGE)
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-length": body.length,
      })
      res.end(body)
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
      res.end("Install page not found")
    }
    return
  }

  if (url.pathname === "/api/data") {
    try {
      sendJson(res, 200, buildDataset())
    } catch (error) {
      sendJson(res, 500, { error: String(error?.message || error) })
    }
    return
  }

  if (url.pathname === "/api/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    })
    res.write("retry: 2000\n\n")
    res.write("data: connected\n\n")
    clients.add(res)
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n")
      } catch {
        clients.delete(res)
      }
    }, 15000)
    req.on("close", () => {
      clearInterval(heartbeat)
      clients.delete(res)
    })
    return
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405)
    res.end("Method not allowed")
    return
  }

  serveStatic(res, url.pathname)
})

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isMain) {
  server.listen(port, host, () => {
    console.log(`Loopy dashboard: http://${host}:${port}/`)
    console.log(`Install page:    http://${host}:${port}/install`)
    console.log(`Data directory:  ${dataDir}`)
  })
}
