const state = {
  dataset: null,
  selected: null,
  tab: "overview",
  onlyFailed: false,
  hideLoopy: false,
  live: "connecting",
}

const $ = (selector) => document.querySelector(selector)

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;"
      case "<":
        return "&lt;"
      case ">":
        return "&gt;"
      case '"':
        return "&quot;"
      default:
        return "&#39;"
    }
  })
}

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toLocaleString("en-US") : "0"
}

function pct(value) {
  const n = Number(value)
  return Number.isFinite(n) ? `${Math.round(n * 100)}%` : "0%"
}

function dur(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return "0s"
  if (n < 1000) return `${Math.round(n)}ms`
  const seconds = n / 1000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  if (minutes < 60) return `${minutes}m ${rest}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function timeOf(ts) {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return "-"
  return date.toLocaleTimeString("en-US", { hour12: false })
}

function dateOf(ts) {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return "-"
  return date.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
}

function shortId(value, length = 10) {
  const text = String(value || "")
  return text.length > length ? text.slice(0, length) : text
}

function callBadge(call) {
  if (call.internal) return '<span class="badge loopy">loopy</span>'
  if (!call.ok) return '<span class="badge fail">failed</span>'
  if (call.status === "completed") return '<span class="badge ok">ok</span>'
  return `<span class="badge warn">${esc(call.status || "unknown")}</span>`
}

function findingStatusBadge(status) {
  const map = {
    open: ["open", "info"],
    surfaced: ["surfaced", "warn"],
    validated: ["validated", "ok"],
    failed: ["failed", "fail"],
  }
  const [label, cls] = map[status] || [status || "unknown", ""]
  return `<span class="badge ${cls}">${esc(label)}</span>`
}

function sevBadge(severity) {
  const level = ["critical", "high", "medium", "low", "info"].includes(severity)
    ? severity
    : "info"
  return `<span class="sev ${level}">${esc(level)}</span>`
}

function view() {
  const dataset = state.dataset
  if (!dataset) return null
  if (state.selected === "all") {
    const calls = dataset.sessions
      .flatMap((session) => session.calls)
      .sort((a, b) => (b.start || Date.parse(b.ts)) - (a.start || Date.parse(a.ts)))
      .slice(0, 800)
    return {
      id: "all",
      title: "All sessions",
      directory: dataset.dataDir,
      createdAt: null,
      updatedAt: dataset.generatedAt,
      metrics: dataset.totals,
      calls,
      findings: dataset.findings,
      errors: [],
      aggregate: true,
    }
  }
  return dataset.sessions.find((session) => session.id === state.selected) || null
}

function setLive(kind) {
  state.live = kind
  const dot = $("#live-dot")
  const label = $("#live-label")
  dot.className = `dot ${kind === "live" ? "dot-live" : kind === "polling" ? "dot-poll" : kind === "error" ? "dot-error" : "dot-idle"}`
  label.textContent = kind === "live" ? "live" : kind === "polling" ? "polling" : kind === "error" ? "offline" : "connecting"
}

function renderSelect() {
  const dataset = state.dataset
  const select = $("#session-select")
  const options = [
    { value: "all", label: `All sessions (${dataset.sessions.length})` },
    ...dataset.sessions.map((session) => ({
      value: session.id,
      label: `${session.title || "Untitled session"} · ${shortId(session.id, 8)} · ${dateOf(session.updatedAt || session.createdAt)}`,
    })),
  ]
  const signature = options.map((option) => `${option.value}\u0001${option.label}`).join("\u0002")
  if (select.dataset.signature !== signature) {
    select.innerHTML = options
      .map((option) => `<option value="${esc(option.value)}">${esc(option.label)}</option>`)
      .join("")
    select.dataset.signature = signature
  }
  select.value = state.selected
}

function renderMeta(current) {
  const meta = $("#session-meta")
  if (!current) {
    meta.textContent = ""
    return
  }
  const parts = []
  if (!current.aggregate) parts.push(`id ${current.id}`)
  if (current.directory) parts.push(current.directory)
  if (current.createdAt) parts.push(`started ${dateOf(current.createdAt)}`)
  if (current.aggregate) parts.push(`${num(current.metrics.sessionCount)} sessions`)
  meta.innerHTML = parts.map((part) => esc(part)).join("<br>")
}

function card(label, value, sub, tone = "") {
  return `<div class="card ${tone ? `tone-${tone}` : ""}">
    <div class="label">${esc(label)}</div>
    <div class="value">${value}</div>
    <div class="sub">${sub}</div>
  </div>`
}

function renderOverview(current) {
  const metrics = current.metrics
  const findings = current.findings || []
  const open = findings.filter(
    (finding) => finding.status === "open" || finding.status === "surfaced",
  )
  const withRecommendation = findings.filter((finding) => (finding.surfacedCount || 0) > 0)
  const recentFindings = findings.slice(0, 4)
  const recentCalls = (current.calls || []).slice(0, 8)

  const cards = [
    card(
      "agent tool calls",
      num(metrics.totalCalls),
      `${num(metrics.internalCalls)} loopy calls excluded`,
    ),
    card("successful", num(metrics.success), `${pct(metrics.successRate)} success rate`, "green"),
    card("failed", num(metrics.failed), "non-zero exit or error state", metrics.failed ? "red" : ""),
    card(
      "repeated calls",
      num(metrics.repeated),
      `${num(metrics.distinct)} distinct signatures`,
      metrics.repeated ? "amber" : "",
    ),
    card("detected loops", num(metrics.loops), "potential loop findings", metrics.loops ? "amber" : ""),
    card(
      "recovery recs",
      num(withRecommendation.length),
      `${num(open.length)} open findings`,
      withRecommendation.length ? "purple" : "",
    ),
    card(
      "tokens used",
      num(metrics.tokens.total),
      `in ${num(metrics.tokens.input)} / out ${num(metrics.tokens.output)}`,
      "blue",
    ),
    card("session span", dur(metrics.spanMs), `tool time ${dur(metrics.toolDurationMs)}`),
  ].join("")

  const findingsList = recentFindings.length
    ? recentFindings
        .map(
          (finding) => `<div class="mini-row">
            <span>${sevBadge(finding.severity)}</span>
            <span class="clip" style="grid-column: span 3" title="${esc(finding.title)}">${esc(finding.title)}</span>
          </div>`,
        )
        .join("")
    : '<div class="muted small">No findings detected for this session.</div>'

  const callsList = recentCalls.length
    ? recentCalls
        .map(
          (call) => `<div class="mini-row">
            <span class="t">${esc(timeOf(call.start || Date.parse(call.ts)))}</span>
            <span class="nowrap">${esc(call.tool)}</span>
            <span>${callBadge(call)}</span>
            <span class="clip faint" title="${esc(call.error || call.inputPreview || "")}">${esc(call.error || call.inputPreview || call.title || "")}</span>
          </div>`,
        )
        .join("")
    : '<div class="muted small">No tool calls captured yet.</div>'

  $("#panel-overview").innerHTML = `
    <div class="panel-head">
      <h2>Overview</h2>
      <span class="note">${current.aggregate ? "aggregate of all captured sessions" : `session ${esc(shortId(current.id, 14))}`}</span>
    </div>
    <div class="cards">${cards}</div>
    <div class="columns" style="margin-top:14px">
      <div class="panel-box">
        <div class="box-head"><span>recent findings</span><span class="count-pill">${num(findings.length)}</span></div>
        <div class="box-body">${findingsList}</div>
      </div>
      <div class="panel-box">
        <div class="box-head"><span>recent executions</span><span class="count-pill">${num((current.calls || []).length)}</span></div>
        <div class="box-body">${callsList}</div>
      </div>
    </div>`
}

function renderExecution(current) {
  const calls = current.calls || []
  const filtered = calls.filter(
    (call) => (!state.onlyFailed || !call.ok) && (!state.hideLoopy || !call.internal),
  )
  const rows = filtered.slice(0, 300)
  const body = rows.length
    ? rows
        .map((call) => {
          const exit =
            !call.ok && call.exitCode !== null && call.exitCode !== undefined
              ? ` <span class="chip">exit ${esc(call.exitCode)}</span>`
              : ""
          const detail = call.ok
            ? esc(call.outputPreview || "")
            : esc(call.error || "call failed")
          return `<tr>
            <td class="nowrap faint">${esc(timeOf(call.start || Date.parse(call.ts)))}</td>
            <td class="nowrap">${esc(call.tool)}</td>
            <td class="nowrap"><div class="chips">${callBadge(call)}${exit}</div></td>
            <td class="right nowrap faint">${call.durationMs !== null && call.durationMs !== undefined ? dur(call.durationMs) : "-"}</td>
            <td class="clip dim" title="${esc(call.inputPreview || call.title || "")}">${esc(call.inputPreview || call.title || "")}</td>
            <td class="clip ${call.ok ? "faint" : ""}" title="${detail}">${detail}</td>
          </tr>`
        })
        .join("")
    : '<tr><td colspan="6" class="muted">No tool calls match the current filters.</td></tr>'

  $("#panel-execution").innerHTML = `
    <div class="panel-head">
      <h2>Execution monitor</h2>
      <span class="note">newest first · ${num(filtered.length)} of ${num(calls.length)} calls</span>
    </div>
    <div class="filters">
      <label><input type="checkbox" id="filter-failed" ${state.onlyFailed ? "checked" : ""}> failures only</label>
      <label><input type="checkbox" id="filter-loopy" ${state.hideLoopy ? "checked" : ""}> hide loopy internals</label>
      <span class="count-pill">${rows.length < filtered.length ? `showing ${num(rows.length)}` : "all shown"}</span>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>time</th><th>tool</th><th>status</th><th class="right">duration</th><th>input</th><th>result / error</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`
}

function renderFinding(finding) {
  const known = finding.knownErrorId
    ? `${esc(finding.knownErrorLabel || finding.knownErrorId)} <span class="faint">(${esc(finding.knownErrorId)})</span>`
    : '<span class="faint">no library match</span>'
  const evidence =
    finding.evidence && finding.evidence.length
      ? `<div class="k">evidence</div><div class="v"><div class="chips">${finding.evidence
          .map((id) => `<span class="chip">${esc(shortId(id, 14))}</span>`)
          .join("")}</div></div>`
      : ""
  const validation = finding.validation
    ? `<div class="validation ${finding.validation.success ? "success" : "failure"}">
        <strong>${finding.validation.outcome === "success" ? "recovery validated" : finding.validation.outcome === "failed" ? "recovery failed" : "recovery attempt failed"}</strong>
        <span class="dim"> · ${esc(finding.validation.mode || finding.validation.outcome || "unknown")}</span>
        ${finding.validation.recoveryTool ? `<span class="dot-sep">/</span><span class="dim">via ${esc(finding.validation.recoveryTool)}</span>` : ""}
        ${finding.validation.note ? `<div class="faint small" style="margin-top:4px">${esc(finding.validation.note)}</div>` : ""}
      </div>`
    : ""
  return `<div class="finding sev-border-${esc(finding.severity)}">
    <div class="finding-head">
      ${sevBadge(finding.severity)}
      <span class="finding-title">${esc(finding.title)}</span>
      ${findingStatusBadge(finding.status)}
      <span class="badge info">confidence ${finding.confidence === null || finding.confidence === undefined ? "n/a" : pct(finding.confidence)}</span>
      <span class="chip">${esc(String(finding.type || "").replace(/_/g, " "))}</span>
    </div>
    <div class="finding-summary">${esc(finding.summary)}</div>
    <div class="kv">
      <div class="k">likely cause</div><div class="v">${esc(finding.likelyCause)}</div>
      <div class="k">known match</div><div class="v">${known}</div>
      <div class="k">occurrences</div><div class="v">${num(finding.occurrenceCount)} seen · surfaced ${num(finding.surfacedCount)} · recovery attempts ${num(finding.recoveryAttempts)}</div>
      <div class="k">effectiveness</div><div class="v">${esc(finding.effectiveness || "-")} <span class="dot-sep">/</span> risk ${esc(finding.risk || "-")}</div>
      ${evidence}
    </div>
    ${finding.errorSample ? `<pre class="code">${esc(finding.errorSample)}</pre>` : ""}
    ${finding.recommendation ? `<div class="rec"><div class="rec-label">recommendation</div>${esc(finding.recommendation)}</div>` : ""}
    ${validation}
  </div>`
}

function renderIntelligence(current) {
  const findings = current.findings || []
  const open = findings.filter(
    (finding) => finding.status === "open" || finding.status === "surfaced",
  ).length
  const validated = findings.filter((finding) => finding.status === "validated").length
  const failed = findings.filter((finding) => finding.status === "failed").length
  const body = findings.length
    ? findings.map(renderFinding).join("")
    : `<div class="panel-box"><div class="box-body muted">No problems detected. Loopy is monitoring this session and will report structured findings with evidence.</div></div>`

  $("#panel-intelligence").innerHTML = `
    <div class="panel-head">
      <h2>Loopy intelligence</h2>
      <span class="note">${num(findings.length)} findings · ${num(open)} open · ${num(validated)} validated · ${num(failed)} failed</span>
    </div>
    ${body}`
}

function barRow(label, ratio, value, tone) {
  const width = Math.max(0, Math.min(100, Math.round((Number(ratio) || 0) * 100)))
  return `<div class="bar-row">
    <div class="dim">${esc(label)}</div>
    <div class="bar-track"><div class="bar-fill ${tone}" style="width:${width}%"></div></div>
    <div class="right">${value}</div>
  </div>`
}

function renderEfficiency(current) {
  const metrics = current.metrics
  const tokens = metrics.tokens || {}
  const totalTokens = Number(tokens.total) || 0
  const repeatedRatio = metrics.totalCalls ? metrics.repeated / metrics.totalCalls : 0
  const failedRatio = metrics.totalCalls ? metrics.failed / metrics.totalCalls : 0
  const maxToken = Math.max(
    Number(tokens.input) || 0,
    Number(tokens.output) || 0,
    Number(tokens.reasoning) || 0,
    Number(tokens.cacheRead) || 0,
    Number(tokens.cacheWrite) || 0,
    1,
  )
  const tokenBars = totalTokens
    ? [
        ["input", tokens.input, "blue"],
        ["output", tokens.output, "green"],
        ["reasoning", tokens.reasoning, "purple"],
        ["cache read", tokens.cacheRead, "amber"],
        ["cache write", tokens.cacheWrite, "amber"],
      ]
        .map(([label, value, tone]) =>
          barRow(
            label,
            (Number(value) || 0) / maxToken,
            num(value),
            tone,
          ),
        )
        .join("")
    : '<div class="muted small">No token usage reported by the provider yet.</div>'

  const cards = [
    card("tool calls", num(metrics.totalCalls), "agent calls only"),
    card("success rate", pct(metrics.successRate), `${num(metrics.success)} ok / ${num(metrics.failed)} failed`, metrics.successRate >= 0.8 ? "green" : "amber"),
    card("repeated", num(metrics.repeated), `${pct(repeatedRatio)} of calls`),
    card("distinct signatures", num(metrics.distinct), "unique tool inputs"),
    card("tool duration", dur(metrics.toolDurationMs), "summed execution time"),
    card("session span", dur(metrics.spanMs), "first to last call"),
    card("tokens", num(tokens.total), `${num(tokens.cacheRead)} cache hits`, "blue"),
    card("cost", metrics.cost ? `$${Number(metrics.cost).toFixed(4)}` : "-", "provider-reported"),
  ].join("")

  $("#panel-efficiency").innerHTML = `
    <div class="panel-head">
      <h2>Efficiency</h2>
      <span class="note">computed from captured events · loopy internals excluded</span>
    </div>
    <div class="cards">${cards}</div>
    <div class="section-title">execution ratios</div>
    <div class="bars">
      ${barRow("success", metrics.successRate, pct(metrics.successRate), "green")}
      ${barRow("failure", failedRatio, pct(failedRatio), "red")}
      ${barRow("repetition", repeatedRatio, pct(repeatedRatio), "amber")}
    </div>
    <div class="section-title">token breakdown</div>
    <div class="bars">${tokenBars}</div>
    <p class="faint small" style="margin-top:18px">
      Metrics are derived only from captured events. Internal Loopy calls are excluded. Tokens and
      cost appear only when the provider reports them. For a baseline comparison run
      <span class="chip">npm run compare</span> after capturing a baseline session.
    </p>`
}

function renderLearning() {
  const dataset = state.dataset
  const entries = Object.values(dataset.learning || {}).sort(
    (a, b) => (b.successRate || 0) - (a.successRate || 0) || (b.attempts || 0) - (a.attempts || 0),
  )
  const library = (dataset.knownErrors || []).slice().sort((a, b) => a.label.localeCompare(b.label))

  const learningBody = entries.length
    ? `<div class="table-wrap"><table>
        <thead><tr><th>pattern</th><th class="right">attempts</th><th class="right">success</th><th class="right">fail</th><th>rate</th><th class="right">last</th><th>recovery pattern</th></tr></thead>
        <tbody>${entries
          .map((entry) => {
            const rate = Number(entry.successRate) || 0
            const pattern = entry.recoveryPattern
              ? `${entry.recoveryPattern.tool ? `${entry.recoveryPattern.tool} ` : ""}${entry.recoveryPattern.inputPreview || ""}`
              : "-"
            return `<tr>
              <td><div>${esc(entry.label || entry.key)}</div><div class="faint small">${esc(entry.key)}</div></td>
              <td class="right">${num(entry.attempts)}</td>
              <td class="right" style="color:var(--green)">${num(entry.successes)}</td>
              <td class="right" style="color:var(--red)">${num(entry.failures)}</td>
              <td><div class="chips" style="align-items:center"><div class="bar-track" style="width:90px"><div class="bar-fill ${rate >= 0.5 ? "green" : "red"}" style="width:${Math.round(rate * 100)}%"></div></div><span class="faint small">${pct(rate)}</span></div></td>
              <td class="right">${entry.lastOutcome ? `<span class="badge ${entry.lastOutcome === "success" ? "ok" : "fail"}">${esc(entry.lastOutcome)}</span>` : "-"}</td>
              <td class="clip dim" title="${esc(pattern)}">${esc(pattern)}</td>
            </tr>`
          })
          .join("")}</tbody>
      </table></div>`
    : `<div class="panel-box"><div class="box-body muted">No validated recovery outcomes yet. Learning updates only after a finding has been surfaced to the agent and a recovery outcome is observed.</div></div>`

  const libraryBody = `<div class="table-wrap"><table>
      <thead><tr><th>id</th><th>label</th><th>severity</th><th>likely cause</th><th>suggested recovery</th></tr></thead>
      <tbody>${library
        .map(
          (entry) => `<tr>
            <td class="nowrap"><span class="chip">${esc(entry.id)}</span></td>
            <td class="nowrap">${esc(entry.label)}</td>
            <td>${sevBadge(entry.severity)}</td>
            <td class="dim wrap">${esc(entry.cause)}</td>
            <td class="dim wrap">${esc(entry.recovery)}</td>
          </tr>`,
        )
        .join("")}</tbody>
    </table></div>`

  $("#panel-learning").innerHTML = `
    <div class="panel-head">
      <h2>Learning &amp; library</h2>
      <span class="note">${num(entries.length)} learned patterns · ${num(library.length)} known errors</span>
    </div>
    <div class="section-title">recovery learning</div>
    ${learningBody}
    <div class="section-title">known-error library</div>
    ${libraryBody}
    <p class="faint small" style="margin-top:14px">
      Extend the catalogue locally with <span class="chip">&lt;dataDir&gt;/known-errors.json</span>
      using <span class="chip">{ "errors": [ { "id", "label", "containsAny": [] } ] }</span>. Matches are
      evidence for investigation, not proof of root cause.
    </p>`
}

function applyTab() {
  for (const button of document.querySelectorAll(".tab")) {
    button.classList.toggle("active", button.dataset.tab === state.tab)
  }
  for (const name of ["overview", "execution", "intelligence", "efficiency", "learning"]) {
    $(`#panel-${name}`).classList.toggle("hidden", state.tab !== name)
  }
}

function render() {
  const dataset = state.dataset
  if (!dataset) return
  const current = view()
  const empty = !dataset.sessions.length
  $("#empty").classList.toggle("hidden", !empty)
  $("#content").classList.toggle("hidden", empty)
  $("#datadir").textContent = dataset.dataDir || "-"
  $("#updated").textContent = `updated ${timeOf(dataset.generatedAt)}`
  if (empty) {
    $("#session-meta").textContent = ""
    return
  }
  renderSelect()
  renderMeta(current)
  renderOverview(current)
  renderExecution(current)
  renderIntelligence(current)
  renderEfficiency(current)
  renderLearning()
  applyTab()
}

let reloadTimer = null
function scheduleReload() {
  if (reloadTimer) return
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    load()
  }, 250)
}

async function load() {
  try {
    const response = await fetch("/api/data", { cache: "no-store" })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const dataset = await response.json()
    state.dataset = dataset
    const ids = dataset.sessions.map((session) => session.id)
    if (state.selected === null) state.selected = dataset.sessions[0]?.id || "all"
    if (state.selected !== "all" && !ids.includes(state.selected)) {
      state.selected = dataset.sessions[0]?.id || "all"
    }
    render()
    if (state.live === "connecting" || state.live === "error") setLive("polling")
  } catch {
    setLive("error")
  }
}

function connectLive() {
  if (!("EventSource" in window)) {
    setLive("polling")
    return
  }
  const source = new EventSource("/api/stream")
  source.onopen = () => setLive("live")
  source.onmessage = (message) => {
    if (message.data === "changed" || message.data === "connected") scheduleReload()
  }
  source.onerror = () => setLive("polling")
}

function init() {
  $("#tabs").addEventListener("click", (event) => {
    const button = event.target.closest(".tab")
    if (!button) return
    state.tab = button.dataset.tab
    applyTab()
  })

  $("#session-select").addEventListener("change", (event) => {
    state.selected = event.target.value
    render()
  })

  $("#refresh").addEventListener("click", () => load())

  $("#panel-execution").addEventListener("change", (event) => {
    if (event.target.id === "filter-failed") {
      state.onlyFailed = event.target.checked
      renderExecution(view())
    } else if (event.target.id === "filter-loopy") {
      state.hideLoopy = event.target.checked
      renderExecution(view())
    }
  })

  setLive("connecting")
  load()
  connectLive()
  setInterval(() => {
    if (document.visibilityState === "visible") load()
  }, 5000)
}

init()
