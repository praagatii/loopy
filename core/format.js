import { fmtDuration, fmtNumber, truncate } from "./util.js"

function statusLine(finding) {
  if (finding.status === "open") return "detected"
  if (finding.status === "surfaced") {
    return `surfaced to agent${finding.surfacedCount ? ` (${finding.surfacedCount}x)` : ""} - awaiting a changed action`
  }
  if (finding.status === "validated") {
    const v = finding.validation || {}
    return `RESOLVED (${v.mode || "validated"})${v.recoveryTool ? ` via ${v.recoveryTool}` : ""}`
  }
  if (finding.status === "failed") return "RECOVERY INEFFECTIVE"
  return finding.status
}

export function buildInsightsText({ sessionID, metrics, findings }) {
  const lines = []
  lines.push(`LOOPY INSIGHTS - session ${sessionID}`)
  lines.push(
    `Observed: ${metrics.totalCalls} agent tool calls | ${metrics.success} ok | ${metrics.failed} failed | ${metrics.repeated} repeated | ${fmtNumber(metrics.tokens.total)} tokens`,
  )

  if (!findings.length) {
    lines.push("")
    lines.push("No open execution problems detected in this session. Continue with the task.")
    lines.push(
      "If a tool call fails twice with the same result, Loopy will surface a finding here instead of recommending another retry.",
    )
    return lines.join("\n")
  }

  lines.push("")
  lines.push("DETECTED PROBLEMS (highest severity first):")
  const top = findings.slice(0, 4)
  top.forEach((finding, index) => {
    lines.push("")
    lines.push(
      `[${index + 1}] ${String(finding.severity || "info").toUpperCase()} - ${finding.title || finding.type}`,
    )
    lines.push(`    Why detected: ${finding.summary || "repeated execution pattern"}`)
    if (finding.evidence?.length) {
      lines.push(`    Evidence callIDs: ${finding.evidence.slice(-6).join(", ")}`)
    }
    if (finding.errorSample) {
      lines.push(`    Error sample: ${truncate(finding.errorSample, 240)}`)
    }
    lines.push(`    Likely cause (hint, not proof): ${finding.likelyCause || "unclear"}`)
    if (finding.knownErrorLabel) {
      const conf =
        typeof finding.confidence === "number"
          ? `, confidence ${finding.confidence.toFixed(2)}`
          : ""
      lines.push(`    Known-error match: ${finding.knownErrorLabel}${conf}`)
    }
    lines.push(`    Validation: ${statusLine(finding)}`)
    lines.push(`    RECOMMENDED NEXT ACTION: ${finding.recommendation}`)
    const quality = []
    if (finding.effectiveness !== null && finding.effectiveness !== undefined) {
      quality.push(`expected effectiveness ${Math.round(finding.effectiveness * 100)}%`)
    }
    if (finding.risk) quality.push(`risk ${finding.risk}`)
    if (quality.length) lines.push(`    ${quality.join(" | ")}`)
  })

  lines.push("")
  lines.push(
    "DO NOT repeat the exact failing action. Change the approach (fix the missing prerequisite, investigate, or ask the user), then re-run to let Loopy validate the recovery.",
  )
  return lines.join("\n")
}

export function buildStatusText({ sessionID, metrics, findings }) {
  const open = findings.filter(
    (finding) => finding.status === "open" || finding.status === "surfaced",
  )
  const lines = [
    `LOOPY STATUS - session ${sessionID}`,
    `Tool calls: ${metrics.totalCalls} (success ${metrics.success}, failed ${metrics.failed}, repeated ${metrics.repeated}, distinct ${metrics.distinct})`,
    `Tool time: ${fmtDuration(metrics.toolDurationMs)} | Session span: ${fmtDuration(metrics.spanMs)}`,
    `Tokens: ${fmtNumber(metrics.tokens.total)} (in ${fmtNumber(metrics.tokens.input)}, out ${fmtNumber(metrics.tokens.output)}, reasoning ${fmtNumber(metrics.tokens.reasoning)}) | Cost: ${metrics.cost}`,
    `Findings: ${metrics.findingsTotal} total, ${metrics.openFindings} open, ${metrics.validatedFindings} validated, ${metrics.failedFindings} failed | Loops detected: ${metrics.loops}`,
  ]
  if (open.length) {
    lines.push("")
    lines.push("Open findings:")
    for (const finding of open.slice(0, 5)) {
      lines.push(`- [${finding.severity}] ${finding.title}: ${truncate(finding.summary, 160)}`)
    }
    lines.push("Call the loopy_insights tool for evidence, likely cause and a recovery recommendation.")
  } else {
    lines.push("No open findings. Execution looks healthy.")
  }
  return lines.join("\n")
}
