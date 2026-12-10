import {
  DETECTOR_KNOWLEDGE,
  bestKnownError,
} from "./known-errors.js"
import { errorSignature, higherSeverity, normalizeErrorText, truncate, uniq } from "./util.js"

export const DEFAULT_THRESHOLDS = {
  recentWindow: 40,
  repeatedCall: 3,
  repeatedFailure: 2,
  recurringError: 2,
  excessiveRetries: 4,
  loopWindow: 8,
  loopMinCalls: 6,
  loopMaxDistinct: 2,
}

function ordered(calls) {
  return [...calls].sort((a, b) => {
    const at = Number.isFinite(a.start) ? a.start : Date.parse(a.ts) || 0
    const bt = Number.isFinite(b.start) ? b.start : Date.parse(b.ts) || 0
    return at - bt
  })
}

function groupBy(items, keyFn) {
  const map = new Map()
  for (const item of items) {
    const key = keyFn(item)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(item)
  }
  return map
}

function commonTool(group) {
  const counts = new Map()
  for (const call of group) counts.set(call.tool, (counts.get(call.tool) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "tool"
}

function enrich(detectorType, errorText, tool, knownErrors) {
  const knowledge = DETECTOR_KNOWLEDGE[detectorType]
  const match = errorText ? bestKnownError(errorText, tool, knownErrors) : null
  const known = match?.entry || null
  const recommendation = known
    ? `${knowledge.recovery} Matched known pattern "${known.label}": ${known.recovery}`
    : knowledge.recovery
  return {
    severity: knowledge.severity,
    likelyCause: known ? known.cause : knowledge.cause,
    recommendation,
    knownErrorId: known?.id || null,
    knownErrorLabel: known?.label || null,
    knowledgeId: knowledge.id,
    knowledgeLabel: knowledge.label,
    confidence: known ? match.confidence : null,
    effectiveness: known ? known.effectiveness : knowledge.effectiveness,
    risk: known ? known.risk : knowledge.risk,
  }
}

/**
 * Rule-based detection. Pure and deterministic: given the same call history it
 * returns the same drafts. `draft.key` identifies the recurring condition so
 * the intelligence layer can merge duplicates.
 */
export function analyzeCalls(calls, knownErrors, thresholds = {}) {
  const t = { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) }
  const action = calls.filter((call) => !call.internal)
  const recent = ordered(action).slice(-t.recentWindow)
  const drafts = []
  const suppressedRepeatedCallSignatures = new Set()
  const bySignature = groupBy(recent, (call) => call.signature)

  for (const [signature, group] of bySignature) {
    const failures = group.filter((call) => !call.ok)
    const tool = commonTool(group)
    const lastFailure = failures[failures.length - 1]
    const errorText = lastFailure?.error || ""

    if (failures.length >= t.repeatedFailure) {
      const info = enrich("repeated_failure", errorText, tool, knownErrors)
      suppressedRepeatedCallSignatures.add(signature)
      const evidence = failures.map((call) => call.callID).filter(Boolean)
      drafts.push({
        type: "repeated_failure",
        key: signature,
        title: `Repeated execution failure (${tool})`,
        summary: `The same ${tool} action failed ${failures.length} times with no meaningful change. Last error: ${truncate(errorText, 220)}`,
        targetSignature: signature,
        evidence,
        errorSample: truncate(errorText, 500),
        errorNormalized: normalizeErrorText(errorText),
        count: failures.length,
        severity: failures.length >= 5 ? "critical" : info.severity,
        likelyCause: info.likelyCause,
        recommendation: info.recommendation,
        knownErrorId: info.knownErrorId,
        knownErrorLabel: info.knownErrorLabel,
        knowledgeId: info.knowledgeId,
        knowledgeLabel: info.knowledgeLabel,
        confidence: info.confidence,
        effectiveness: info.effectiveness,
        risk: info.risk,
      })

      if (group.length >= t.excessiveRetries) {
        const retryInfo = enrich("excessive_retries", errorText, tool, knownErrors)
        drafts.push({
          type: "excessive_retries",
          key: signature,
          title: `Excessive retries without progress (${tool})`,
          summary: `${tool} was attempted ${group.length} times; ${failures.length} failed. The approach has not changed.`,
          targetSignature: signature,
          evidence: group.map((call) => call.callID).filter(Boolean),
          errorSample: truncate(errorText, 500),
          errorNormalized: normalizeErrorText(errorText),
          count: group.length,
          severity: retryInfo.severity,
          likelyCause: retryInfo.likelyCause,
          recommendation: retryInfo.recommendation,
          knownErrorId: retryInfo.knownErrorId,
          knownErrorLabel: retryInfo.knownErrorLabel,
          knowledgeId: retryInfo.knowledgeId,
          knowledgeLabel: retryInfo.knowledgeLabel,
          confidence: retryInfo.confidence,
          effectiveness: retryInfo.effectiveness,
          risk: retryInfo.risk,
        })
      }
    } else if (group.length >= t.repeatedCall && !suppressedRepeatedCallSignatures.has(signature)) {
      const info = enrich("repeated_tool_call", errorText, tool, knownErrors)
      drafts.push({
        type: "repeated_tool_call",
        key: signature,
        title: `Repeated identical tool call (${tool})`,
        summary: `${tool} was called ${group.length} times with the same input.`,
        targetSignature: signature,
        evidence: group.map((call) => call.callID).filter(Boolean),
        errorSample: truncate(errorText, 400),
        errorNormalized: normalizeErrorText(errorText),
        count: group.length,
        severity: group.length >= 5 ? "high" : info.severity,
        likelyCause: info.likelyCause,
        recommendation: info.recommendation,
        knownErrorId: info.knownErrorId,
        knownErrorLabel: info.knownErrorLabel,
        knowledgeId: info.knowledgeId,
        knowledgeLabel: info.knowledgeLabel,
        confidence: info.confidence,
        effectiveness: info.effectiveness,
        risk: info.risk,
      })
    }
  }

  // Recurring error text across different actions.
  const failures = recent.filter((call) => !call.ok && call.error)
  const byError = groupBy(failures, (call) => call.errorNormalized || errorSignature(call.error))
  for (const [errorKey, group] of byError) {
    const distinctSignatures = new Set(group.map((call) => call.signature))
    if (group.length < t.recurringError || distinctSignatures.size < 2) continue
    const tool = commonTool(group)
    const info = enrich("recurring_error", group[group.length - 1].error, tool, knownErrors)
    drafts.push({
      type: "recurring_error",
      key: errorKey,
      title: "Recurring error pattern",
      summary: `The same error appeared ${group.length} times across ${distinctSignatures.size} different actions.`,
      targetSignature: group[group.length - 1].signature,
      evidence: group.map((call) => call.callID).filter(Boolean),
      errorSample: truncate(group[group.length - 1].error, 500),
      errorNormalized: group[group.length - 1].errorNormalized,
      count: group.length,
      severity: info.severity,
      likelyCause: info.likelyCause,
      recommendation: info.recommendation,
      knownErrorId: info.knownErrorId,
      knownErrorLabel: info.knownErrorLabel,
      knowledgeId: info.knowledgeId,
      knowledgeLabel: info.knowledgeLabel,
      confidence: info.confidence,
      effectiveness: info.effectiveness,
      risk: info.risk,
    })
  }

  // Loop signature: a short window dominated by very few distinct actions.
  const window = ordered(action).slice(-t.loopWindow)
  if (window.length >= t.loopMinCalls) {
    const counts = new Map()
    for (const call of window) counts.set(call.signature, (counts.get(call.signature) || 0) + 1)
    if (counts.size <= t.loopMaxDistinct) {
      const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
      const info = enrich("potential_loop", "", commonTool(window), knownErrors)
      drafts.push({
        type: "potential_loop",
        key: [...counts.keys()].sort().join("|"),
        title: "Potential execution loop",
        summary: `The last ${window.length} actions use only ${counts.size} distinct call signature(s).`,
        targetSignature: dominant,
        evidence: window.map((call) => call.callID).filter(Boolean),
        errorSample: "",
        errorNormalized: "",
        count: window.length,
        severity: window.length >= t.loopWindow ? "high" : info.severity,
        likelyCause: info.likelyCause,
        recommendation: info.recommendation,
        knownErrorId: info.knownErrorId,
        knownErrorLabel: info.knownErrorLabel,
        knowledgeId: info.knowledgeId,
        knowledgeLabel: info.knowledgeLabel,
        confidence: info.confidence,
        effectiveness: info.effectiveness,
        risk: info.risk,
      })
    }
  }

  // De-duplicate identical drafts, keeping the higher severity.
  const merged = new Map()
  for (const draft of drafts) {
    const key = `${draft.type}::${draft.key}`
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, { ...draft, evidence: uniq(draft.evidence) })
    } else {
      existing.evidence = uniq([...existing.evidence, ...draft.evidence])
      existing.severity = higherSeverity(existing.severity, draft.severity)
    }
  }
  return [...merged.values()]
}
