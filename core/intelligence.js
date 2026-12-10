import { analyzeCalls } from "./detectors.js"
import { loadKnownErrors, publicKnownErrors } from "./known-errors.js"
import { computeMetrics } from "./metrics.js"
import { EventStore } from "./store.js"
import {
  higherSeverity,
  isoTs,
  shortId,
  truncate,
  uniq,
} from "./util.js"

const ACTION_TOOLS = new Set([
  "bash",
  "edit",
  "write",
  "patch",
  "multiedit",
  "apply_patch",
  "task",
  "todowrite",
])

const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }

function severityRank(value) {
  return SEVERITY_RANK[value] ?? 0
}

function isActionTool(tool) {
  return ACTION_TOOLS.has(String(tool || "").toLowerCase())
}

function timeOf(call) {
  if (Number.isFinite(call.start)) return call.start
  const parsed = Date.parse(call.ts)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Turns raw captured calls into findings, recommendations, validation outcomes
 * and a persistent learning store. Deliberately deterministic and local.
 */
export class Intelligence {
  constructor(store = new EventStore()) {
    this.store = store
    this.dataDir = store.dir
    this.knownErrors = loadKnownErrors(store.dir)
    this.findings = store.loadFindings()
    this.learning = store.loadLearning()
    this.callsBySession = new Map()
    this.usagesBySession = new Map()
    this.sessions = new Map()
    this.callSeen = new Set()
    this.usageSeen = new Set()
    this.load()
  }

  load() {
    for (const [id, info] of Object.entries(this.store.loadSessions())) {
      if (info && typeof info === "object") this.sessions.set(id, info)
    }
    for (const event of this.store.readEvents()) {
      if (!event || typeof event !== "object") continue
      if (event.kind === "tool_call") this.addCall(event)
      else if (event.kind === "usage") this.addUsage(event)
      else if (event.kind === "session") this.touchSession(event)
    }
  }

  pushTo(map, sessionID, value) {
    if (!map.has(sessionID)) map.set(sessionID, [])
    map.get(sessionID).push(value)
  }

  addCall(call) {
    if (!call || !call.callID || this.callSeen.has(call.callID)) return false
    this.callSeen.add(call.callID)
    this.pushTo(this.callsBySession, call.sessionID, call)
    return true
  }

  addUsage(usage) {
    if (!usage || !usage.messageID || this.usageSeen.has(usage.messageID)) return false
    this.usageSeen.add(usage.messageID)
    this.pushTo(this.usagesBySession, usage.sessionID, usage)
    return true
  }

  touchSession(info) {
    if (!info || !info.sessionID) return
    const id = info.sessionID
    const existing = this.sessions.get(id) || {}
    const next = {
      ...existing,
      id,
      sessionID: id,
      title: info.title || existing.title || null,
      directory: info.directory || existing.directory || null,
      createdAt: existing.createdAt || info.ts || isoTs(),
      updatedAt: info.ts || isoTs(),
    }
    this.sessions.set(id, next)
  }

  recordSession(info) {
    if (!info || !info.sessionID) return { changed: false }
    const id = info.sessionID
    const existing = this.sessions.get(id)
    const titleChanged = !existing || (info.title && info.title !== existing.title)
    this.touchSession(info)
    if (titleChanged) {
      this.store.appendEvent({
        id: shortId("sess"),
        kind: "session",
        sessionID: id,
        ts: isoTs(),
        title: info.title || existing?.title || null,
        directory: info.directory || existing?.directory || null,
      })
      this.persistSessions()
    }
    return { changed: titleChanged }
  }

  persistSessions() {
    const out = {}
    for (const [id, info] of this.sessions) out[id] = info
    this.store.saveSessions(out)
  }

  recordUsage(usage) {
    if (!usage || this.usageSeen.has(usage.messageID)) return { skipped: true }
    this.store.appendEvent(usage)
    this.addUsage(usage)
    return { skipped: false }
  }

  recordSessionError(event) {
    this.store.appendEvent(event)
  }

  recordCall(call) {
    if (!call || this.callSeen.has(call.callID)) return { skipped: true, findings: [] }
    this.store.appendEvent(call)
    this.addCall(call)

    const sessionCalls = this.callsBySession.get(call.sessionID) || []
    const drafts = analyzeCalls(sessionCalls, this.knownErrors)
    const touched = []
    const seenKeys = new Set()
    for (const draft of drafts) {
      const key = `${draft.type}::${draft.key}`
      if (seenKeys.has(key)) continue
      seenKeys.add(key)
      const result = this.mergeFinding(draft, call.sessionID)
      touched.push(result.finding)
    }

    this.validate(call)
    this.persist()
    return { skipped: false, findings: touched }
  }

  mergeFinding(draft, sessionID) {
    const key = `${draft.type}::${draft.key}`
    const now = isoTs()
    const open = this.findings.find(
      (finding) =>
        finding.sessionID === sessionID &&
        finding.key === key &&
        (finding.status === "open" || finding.status === "surfaced"),
    )

    if (open) {
      open.lastSeenAt = now
      open.updatedAt = now
      open.occurrenceCount = Math.max(open.occurrenceCount || 0, draft.count || 0)
      open.evidence = uniq([...(open.evidence || []), ...(draft.evidence || [])]).slice(-16)
      open.severity = higherSeverity(open.severity, draft.severity)
      open.summary = draft.summary
      open.likelyCause = draft.likelyCause
      open.recommendation = draft.recommendation
      open.knownErrorId = draft.knownErrorId || open.knownErrorId || null
      open.knownErrorLabel = draft.knownErrorLabel || open.knownErrorLabel || null
      open.knowledgeId = draft.knowledgeId || open.knowledgeId || null
      open.knowledgeLabel = draft.knowledgeLabel || open.knowledgeLabel || null
      open.confidence = draft.confidence ?? open.confidence ?? null
      open.effectiveness = draft.effectiveness ?? open.effectiveness ?? null
      open.risk = draft.risk || open.risk || null
      open.targetSignature = draft.targetSignature || open.targetSignature || null
      return { finding: open, created: false }
    }

    const previous = [...this.findings]
      .reverse()
      .find(
        (finding) =>
          finding.sessionID === sessionID &&
          finding.key === key &&
          (finding.status === "validated" || finding.status === "failed"),
      )

    const finding = {
      id: shortId("find"),
      sessionID,
      key,
      type: draft.type,
      status: "open",
      severity: draft.severity,
      title: draft.title,
      summary: draft.summary,
      likelyCause: draft.likelyCause,
      recommendation: draft.recommendation,
      knownErrorId: draft.knownErrorId || null,
      knownErrorLabel: draft.knownErrorLabel || null,
      knowledgeId: draft.knowledgeId || null,
      knowledgeLabel: draft.knowledgeLabel || null,
      confidence: draft.confidence ?? null,
      effectiveness: draft.effectiveness ?? null,
      risk: draft.risk || null,
      targetSignature: draft.targetSignature || null,
      evidence: uniq(draft.evidence || []).slice(-16),
      errorSample: draft.errorSample || "",
      errorNormalized: draft.errorNormalized || "",
      occurrenceCount: draft.count || 1,
      surfacedCount: 0,
      surfacedAt: null,
      recoveryAttempts: 0,
      validation: null,
      learningKey: draft.knownErrorId || `detector:${draft.knowledgeId || draft.type}`,
      recurrenceOf: previous?.id || null,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
    }
    this.findings.push(finding)
    return { finding, created: true }
  }

  validate(call) {
    if (!call || call.internal) return
    const callMs = timeOf(call)
    for (const finding of this.findings) {
      if (finding.sessionID !== call.sessionID) continue
      if (finding.status !== "open" && finding.status !== "surfaced") continue
      if (Array.isArray(finding.evidence) && finding.evidence.includes(call.callID)) continue
      const createdMs = Date.parse(finding.createdAt)
      if (Number.isFinite(createdMs) && Number.isFinite(callMs) && callMs < createdMs) continue

      const sameSignature = call.signature && call.signature === finding.targetSignature

      if (sameSignature && call.ok) {
        this.resolveFinding(
          finding,
          call,
          "direct_retry_succeeded",
          "The previously failing action now succeeds.",
        )
        continue
      }

      if (sameSignature && !call.ok && finding.status === "surfaced") {
        finding.recoveryAttempts = (finding.recoveryAttempts || 0) + 1
        finding.updatedAt = call.ts
        finding.validation = {
          outcome: "failed_attempt",
          note: "The same failing action was repeated after the recommendation.",
          recoveryCallIDs: uniq([...(finding.validation?.recoveryCallIDs || []), call.callID]).slice(-8),
          at: call.ts,
        }
        if (finding.recoveryAttempts >= 2) {
          finding.status = "failed"
          finding.validation.outcome = "failed"
          finding.validation.note =
            "Repeated the same failing action after the recommendation; recovery was not effective."
          this.learn(finding, "failure", call)
        }
        continue
      }

      if (!sameSignature && call.ok && isActionTool(call.tool) && finding.status === "surfaced") {
        this.resolveFinding(
          finding,
          call,
          "approach_changed",
          `A different successful action (${call.tool}) was taken after the recommendation, changing the failing approach.`,
        )
      }
    }
  }

  resolveFinding(finding, call, mode, note) {
    finding.status = "validated"
    finding.updatedAt = call.ts
    finding.validation = {
      outcome: "success",
      mode,
      note,
      resolvedAt: call.ts,
      recoveryCallIDs: uniq([...(finding.validation?.recoveryCallIDs || []), call.callID]).slice(-8),
      recoveryTool: call.tool,
      recoveryInput: call.inputPreview || null,
    }
    if (finding.surfacedCount > 0) this.learn(finding, "success", call)
  }

  learn(finding, outcome, call) {
    const key = finding.learningKey || finding.knownErrorId || `detector:${finding.type}`
    const existing = this.learning[key] || {
      key,
      label: finding.knowledgeLabel || finding.knownErrorLabel || finding.title,
      detectorType: finding.type,
      knownErrorId: finding.knownErrorId || null,
      attempts: 0,
      successes: 0,
      failures: 0,
      successRate: 0,
      lastOutcome: null,
      lastSeenAt: null,
      recommendedAction: null,
      recoveryPattern: null,
      examples: [],
    }
    existing.label = finding.knowledgeLabel || finding.knownErrorLabel || existing.label
    existing.attempts += 1
    if (outcome === "success") existing.successes += 1
    else existing.failures += 1
    existing.successRate = existing.attempts ? existing.successes / existing.attempts : 0
    existing.lastOutcome = outcome
    existing.lastSeenAt = isoTs()
    existing.recommendedAction = finding.recommendation
    if (call) {
      existing.recoveryPattern = {
        tool: call.tool,
        inputPreview: truncate(call.inputPreview, 200),
        signature: call.signature || null,
      }
      existing.examples = [
        {
          at: existing.lastSeenAt,
          outcome,
          tool: call.tool,
          note: finding.validation?.note || null,
        },
        ...(existing.examples || []),
      ].slice(0, 5)
    }
    this.learning[key] = existing
  }

  surface(sessionID) {
    const list = this.findings
      .filter(
        (finding) =>
          finding.sessionID === sessionID &&
          (finding.status === "open" || finding.status === "surfaced"),
      )
      .sort(
        (a, b) =>
          severityRank(b.severity) - severityRank(a.severity) ||
          Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt),
      )
    let changed = false
    for (const finding of list) {
      if (finding.status === "open") {
        finding.status = "surfaced"
        finding.surfacedCount = (finding.surfacedCount || 0) + 1
        finding.surfacedAt = isoTs()
        finding.updatedAt = finding.surfacedAt
        changed = true
      }
    }
    if (changed) this.persist()
    return list
  }

  persist() {
    if (this.findings.length > 500) {
      this.findings = [...this.findings]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 500)
    }
    this.store.saveFindings(this.findings)
    this.store.saveLearning(this.learning)
    this.persistSessions()
  }

  getMetrics(sessionID) {
    const calls = this.callsBySession.get(sessionID) || []
    const usages = this.usagesBySession.get(sessionID) || []
    const base = computeMetrics(calls, usages)
    const findings = this.findings.filter((finding) => finding.sessionID === sessionID)
    const open = findings.filter(
      (finding) => finding.status === "open" || finding.status === "surfaced",
    )
    return {
      ...base,
      findingsTotal: findings.length,
      openFindings: open.length,
      validatedFindings: findings.filter((finding) => finding.status === "validated").length,
      failedFindings: findings.filter((finding) => finding.status === "failed").length,
      loops: findings.filter((finding) => finding.type === "potential_loop").length,
      surfaced: findings.filter((finding) => (finding.surfacedCount || 0) > 0).length,
    }
  }

  getFindings(sessionID, includeClosed = false) {
    return this.findings
      .filter((finding) => finding.sessionID === sessionID)
      .filter(
        (finding) =>
          includeClosed ||
          finding.status === "open" ||
          finding.status === "surfaced" ||
          finding.status === "validated" ||
          finding.status === "failed",
      )
      .sort(
        (a, b) =>
          severityRank(b.severity) - severityRank(a.severity) ||
          Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      )
  }

  getLearning() {
    return this.learning
  }

  getKnownErrors() {
    return publicKnownErrors(this.knownErrors)
  }
}
