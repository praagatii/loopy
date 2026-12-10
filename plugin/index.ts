import type { Plugin } from "@opencode-ai/plugin"
import { buildInsightsText, buildStatusText } from "../core/format.js"
import { Intelligence } from "../core/intelligence.js"
import { EventStore } from "../core/store.js"
import {
  extractErrorMessage,
  isoTs,
  normalizeErrorText,
  safePreview,
  shortId,
  signatureFor,
  summarizeInput,
} from "../core/util.js"

const NUDGE =
  "Loopy is monitoring this session for inefficient execution (repeated failing tool calls and retry loops). " +
  "If the same action fails twice, or you are about to repeat an action that already failed, call the `loopy_insights` tool before retrying. " +
  "Use its recommendation to change the approach instead of repeating the same call."

function classifyState(state: any) {
  if (!state) return { ok: false, error: "missing tool state", exitCode: null }
  if (state.status === "error") {
    const message =
      state.error || extractErrorMessage(state.metadata?.output, "tool execution error")
    return { ok: false, error: safePreview(message, 500), exitCode: null }
  }
  const exitCode =
    typeof state.metadata?.exit === "number" ? state.metadata.exit : null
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

function buildCallRecord(part: any) {
  const state = part.state || {}
  const start = Number.isFinite(state.time?.start) ? state.time.start : null
  const end = Number.isFinite(state.time?.end) ? state.time.end : null
  const { ok, error, exitCode } = classifyState(state)
  const input = state.input || {}
  const output = state.output ?? state.metadata?.output ?? ""
  return {
    id: shortId("call"),
    kind: "tool_call",
    ts: isoTs(end === null ? Date.now() : end),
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
    metadata: {
      exit: exitCode,
      truncated: state.metadata?.truncated === true,
    },
  }
}

function buildUsageRecord(info: any) {
  const tokens = info.tokens || {}
  const completed = info.time?.completed
  const created = info.time?.created
  return {
    id: shortId("usage"),
    kind: "usage",
    ts: isoTs(completed || Date.now()),
    sessionID: info.sessionID,
    messageID: info.id,
    providerID: info.providerID || null,
    modelID: info.modelID || null,
    cost: Number(info.cost) || 0,
    tokens: {
      input: Number(tokens.input) || 0,
      output: Number(tokens.output) || 0,
      reasoning: Number(tokens.reasoning) || 0,
      cache: {
        read: Number(tokens.cache?.read) || 0,
        write: Number(tokens.cache?.write) || 0,
      },
      total:
        Number(tokens.total) ||
        (Number(tokens.input) || 0) +
          (Number(tokens.output) || 0) +
          (Number(tokens.reasoning) || 0),
    },
    durationMs:
      Number.isFinite(completed) && Number.isFinite(created) ? completed - created : null,
  }
}

function sessionInfoFrom(event: any) {
  const info = event?.properties?.info
  if (!info?.id) return null
  return {
    sessionID: info.id,
    title: info.title || null,
    directory: info.directory || null,
    ts: isoTs(info.time?.updated || info.time?.created || Date.now()),
  }
}

export const LoopyPlugin: Plugin = async (_input, options) => {
  let intelligence: Intelligence
  let store: EventStore
  try {
    const dataDir =
      options && typeof (options as any).dataDir === "string"
        ? (options as any).dataDir
        : undefined
    store = new EventStore(dataDir)
    intelligence = new Intelligence(store)
  } catch (error) {
    // Never break the host agent because Loopy failed to initialise.
    console.error("[loopy] init failed:", error)
    return {}
  }

  const seenTerminal = new Set<string>()
  const seenUsage = new Set<string>()

  const logError = (where: string, error: unknown) => {
    try {
      console.error(`[loopy] ${where} error:`, error)
    } catch {
      // ignore
    }
  }

  const onEvent = async (input: { event: any }) => {
    const event = input?.event
    if (!event || typeof event.type !== "string") return
    try {
      switch (event.type) {
        case "session.created":
        case "session.updated": {
          const info = sessionInfoFrom(event)
          if (info) intelligence.recordSession(info)
          break
        }
        case "message.part.updated": {
          const part = event.properties?.part
          if (!part || part.type !== "tool") break
          const state = part.state
          if (!state || (state.status !== "completed" && state.status !== "error")) break
          if (!part.callID || seenTerminal.has(part.callID)) break
          seenTerminal.add(part.callID)
          intelligence.recordCall(buildCallRecord(part))
          break
        }
        case "message.updated": {
          const info = event.properties?.info
          if (!info || info.role !== "assistant" || !info.time?.completed) break
          if (!info.id || seenUsage.has(info.id)) break
          seenUsage.add(info.id)
          intelligence.recordUsage(buildUsageRecord(info))
          break
        }
        case "session.error": {
          const payload = event.properties || {}
          const err = payload.error
          let message = "session error"
          if (err && typeof err === "object") {
            message =
              err.data?.message || err.name || safePreview(JSON.stringify(err), 500)
          } else if (typeof err === "string") {
            message = err
          }
          intelligence.recordSessionError({
            id: shortId("err"),
            kind: "session_error",
            sessionID: payload.sessionID || null,
            ts: isoTs(),
            error: safePreview(message, 800),
          })
          break
        }
        default:
          break
      }
    } catch (error) {
      logError(`event ${event.type}`, error)
    }
  }

  const tools = {
    loopy_insights: {
      description:
        "Get Loopy's analysis of the current session: detected repeated failures, loops and inefficiencies with execution evidence, a likely cause, and a recommended recovery action. Call this after the same action fails twice, or before retrying something that already failed.",
      args: {},
      async execute(_args: any, context: any) {
        try {
          const sessionID = context?.sessionID
          if (!sessionID) return { title: "Loopy insights", output: "No active session." }
          const findings = intelligence.surface(sessionID)
          const metrics = intelligence.getMetrics(sessionID)
          return {
            title: `Loopy insights (${findings.length} finding${findings.length === 1 ? "" : "s"})`,
            output: buildInsightsText({ sessionID, metrics, findings }),
          }
        } catch (error: any) {
          return {
            title: "Loopy insights",
            output: `Loopy could not analyse this session: ${error?.message || error}`,
          }
        }
      },
    },
    loopy_status: {
      description:
        "Get Loopy's live efficiency status for the current session (tool calls, failures, repeats, findings, tokens). Read-only.",
      args: {},
      async execute(_args: any, context: any) {
        try {
          const sessionID = context?.sessionID
          if (!sessionID) return { title: "Loopy status", output: "No active session." }
          const metrics = intelligence.getMetrics(sessionID)
          const findings = intelligence.getFindings(sessionID)
          return {
            title: "Loopy status",
            output: buildStatusText({ sessionID, metrics, findings }),
          }
        } catch (error: any) {
          return {
            title: "Loopy status",
            output: `Loopy could not read status: ${error?.message || error}`,
          }
        }
      },
    },
  }

  const onSystemTransform = async (
    input: { sessionID?: string; model?: any },
    output: { system: string[] },
  ) => {
    try {
      if (!output || !Array.isArray(output.system)) return
      output.system.push(NUDGE)
      const sessionID = input?.sessionID
      if (!sessionID) return
      const active = intelligence.surface(sessionID)
      if (!active.length) return
      const top = active.slice(0, 2)
      const lines = [
        "LOOPY ALERT: execution problems were detected in this session.",
      ]
      for (const finding of top) {
        lines.push(
          `- ${String(finding.severity).toUpperCase()} ${finding.title}: ${finding.recommendation}`,
        )
      }
      lines.push(
        "Do NOT repeat the same failing call. Change approach, then continue. Call loopy_insights for evidence and validation status.",
      )
      output.system.push(lines.join("\n"))
    } catch (error) {
      logError("system transform", error)
    }
  }

  return {
    event: onEvent,
    tool: tools as any,
    "experimental.chat.system.transform": onSystemTransform as any,
  }
}

export default LoopyPlugin
