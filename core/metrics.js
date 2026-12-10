function timeOf(call) {
  if (Number.isFinite(call.start)) return call.start
  const parsed = Date.parse(call.ts)
  return Number.isFinite(parsed) ? parsed : 0
}

export function emptyTokens() {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
}

export function sumTokens(usages) {
  const tokens = emptyTokens()
  let cost = 0
  for (const usage of usages) {
    const t = usage.tokens || {}
    const input = Number(t.input) || 0
    const output = Number(t.output) || 0
    const reasoning = Number(t.reasoning) || 0
    const cacheRead = Number(t.cache?.read ?? t.cacheRead) || 0
    const cacheWrite = Number(t.cache?.write ?? t.cacheWrite) || 0
    tokens.input += input
    tokens.output += output
    tokens.reasoning += reasoning
    tokens.cacheRead += cacheRead
    tokens.cacheWrite += cacheWrite
    tokens.total += Number(t.total) || input + output + reasoning
    cost += Number(usage.cost) || 0
  }
  return { tokens, cost }
}

/**
 * All metrics are derived from captured events. Nothing is synthesized.
 * `internal` calls are Loopy's own tools and are excluded from agent metrics.
 */
export function computeMetrics(calls = [], usages = []) {
  const action = calls.filter((call) => !call.internal)
  const internal = calls.filter((call) => call.internal)
  const ordered = [...action].sort((a, b) => timeOf(a) - timeOf(b))

  const seen = new Set()
  let repeated = 0
  for (const call of ordered) {
    if (seen.has(call.signature)) repeated += 1
    else seen.add(call.signature)
  }

  const success = action.filter((call) => call.ok).length
  const failed = action.filter((call) => !call.ok).length
  const durations = action
    .map((call) => call.durationMs)
    .filter((value) => Number.isFinite(value) && value >= 0)
  const toolDurationMs = durations.reduce((sum, value) => sum + value, 0)

  const times = []
  for (const call of action) {
    if (Number.isFinite(call.start)) times.push(call.start)
    if (Number.isFinite(call.end)) times.push(call.end)
  }
  const spanMs = times.length ? Math.max(...times) - Math.min(...times) : 0

  const { tokens, cost } = sumTokens(usages)

  return {
    totalCalls: action.length,
    internalCalls: internal.length,
    success,
    failed,
    repeated,
    distinct: seen.size,
    successRate: action.length ? success / action.length : 0,
    toolDurationMs,
    spanMs,
    tokens,
    cost,
    firstTs: times.length ? Math.min(...times) : null,
    lastTs: times.length ? Math.max(...times) : null,
  }
}

export function countRepeatedCalls(calls = []) {
  const seen = new Set()
  let repeated = 0
  for (const call of [...calls].sort((a, b) => timeOf(a) - timeOf(b))) {
    if (call.internal) continue
    if (seen.has(call.signature)) repeated += 1
    else seen.add(call.signature)
  }
  return repeated
}
