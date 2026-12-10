import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, "..")

/**
 * The plugin and the dashboard resolve the same data directory.
 * Priority: LOOPY_HOME env var, then <repo>/data.
 */
export function resolveDataDir() {
  const override = process.env.LOOPY_HOME
  if (override && override.trim()) return path.resolve(override.trim())
  return path.join(REPO_ROOT, "data")
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
  return dir
}

export function isoTs(ms = Date.now()) {
  return new Date(ms).toISOString()
}

export function truncate(value, max = 400) {
  if (value === null || value === undefined) return ""
  const s = String(value)
  if (s.length <= max) return s
  return `${s.slice(0, max)}...(+${s.length - max} chars)`
}

export function sha1(value) {
  return createHash("sha1").update(String(value)).digest("hex")
}

export function shortId(prefix = "id") {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function stableStringify(value) {
  const seen = new WeakSet()
  function normalize(node) {
    if (node === null || typeof node !== "object") return node
    if (seen.has(node)) return "[circular]"
    seen.add(node)
    if (Array.isArray(node)) return node.map(normalize)
    const out = {}
    for (const key of Object.keys(node).sort()) out[key] = normalize(node[key])
    return out
  }
  try {
    return JSON.stringify(normalize(value))
  } catch {
    return JSON.stringify(String(value))
  }
}

const SECRET_PATTERNS = [
  [/\b(sk|pk|rk|ghp|gho|ghs|ghu|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, "$1_***REDACTED***"],
  [/\b(Bearer)\s+[A-Za-z0-9._-]{10,}/gi, "$1 ***REDACTED***"],
  [
    /((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\s*[=:]\s*)["']?[^\s"'&]{4,}/gi,
    "$1***REDACTED***",
  ],
  [/([?&](?:token|key|secret|password|access_token)=)[^&\s]+/gi, "$1***REDACTED***"],
  [/\/\/[^/@\s]+:[^/@\s]+@/g, "//***REDACTED***@"],
]

export function redactSecrets(value) {
  let s = value === null || value === undefined ? "" : String(value)
  for (const [re, replacement] of SECRET_PATTERNS) s = s.replace(re, replacement)
  return s
}

export function safePreview(value, max = 400) {
  return truncate(redactSecrets(value), max)
}

export function normalizeInput(input) {
  try {
    return stableStringify(input === undefined ? {} : input)
  } catch {
    return String(input)
  }
}

export function signatureFor(tool, input) {
  return sha1(`${tool}::${normalizeInput(input)}`).slice(0, 16)
}

export function summarizeInput(input) {
  if (input === null || input === undefined) return ""
  if (typeof input !== "object") return safePreview(input, 220)
  if (typeof input.command === "string") return safePreview(input.command, 220)
  if (typeof input.filePath === "string") return safePreview(input.filePath, 220)
  if (typeof input.path === "string") return safePreview(input.path, 220)
  if (typeof input.pattern === "string") return safePreview(`pattern: ${input.pattern}`, 220)
  if (typeof input.query === "string") return safePreview(`query: ${input.query}`, 220)
  if (typeof input.description === "string") return safePreview(input.description, 220)
  return safePreview(stableStringify(input), 220)
}

export function normalizeErrorText(text) {
  let s = String(text || "").toLowerCase()
  s = s.replace(/[a-z]:\\[^\s"']+/g, "<path>")
  s = s.replace(/(?:\.{0,2}\/|\/)[^\s"'()]+/g, "<path>")
  s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
  s = s.replace(/0x[0-9a-f]+/g, "<hex>")
  s = s.replace(/\b\d+(?:\.\d+)?\b/g, "<n>")
  s = s.replace(/\s+/g, " ").trim()
  return s.slice(0, 300)
}

export function errorSignature(text) {
  return sha1(normalizeErrorText(text)).slice(0, 16)
}

export function extractErrorMessage(output, fallback) {
  const text = String(output || "")
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const strong = lines.find((line) =>
    /(error|exception|cannot find|not found|denied|refused|failed|enoent|eaddrinuse|enotfound|fatal|unauthorized|forbidden)/i.test(
      line,
    ),
  )
  const picked = strong || lines[lines.length - 1] || fallback || "unknown error"
  return safePreview(picked, 500)
}

export function higherSeverity(a, b) {
  const rank = { info: 0, low: 1, medium: 2, high: 3, critical: 4 }
  return (rank[b] || 0) > (rank[a] || 0) ? b : a
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

export function writeJsonAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, file)
}

export function appendJsonl(file, value) {
  appendFileSync(file, `${JSON.stringify(value)}\n`)
}

export function readJsonl(file) {
  if (!existsSync(file)) return []
  const raw = readFileSync(file, "utf8")
  const out = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // skip corrupt line
    }
  }
  return out
}

export function uniq(values) {
  return [...new Set(values)]
}

export function toMs(value) {
  if (Number.isFinite(value)) return value
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "n/a"
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const m = Math.floor(ms / 60000)
  const s = Math.round((ms % 60000) / 1000)
  return `${m}m ${s}s`
}

export function fmtNumber(n) {
  if (!Number.isFinite(n)) return "0"
  return n.toLocaleString("en-US")
}
