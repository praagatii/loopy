import path from "node:path"
import { readJson, resolveDataDir } from "./util.js"

/**
 * Built-in deterministic knowledge base. Each entry is a *hint*, not proof of
 * root cause. Matching is intentionally simple and explainable.
 */
export const BUILTIN_KNOWN_ERRORS = [
  {
    id: "module_not_found",
    label: "Module not found",
    severity: "high",
    containsAny: ["cannot find module", "module not found", "no module named", "module_not_found"],
    regexAny: ["erc\\b"],
    cause: "A required module or file is missing from the project or runtime environment.",
    recovery:
      "Stop retrying the same command. Identify the missing module, confirm whether it should be installed or created locally, then install/create it before re-running.",
    effectiveness: 0.82,
    risk: "low",
  },
  {
    id: "missing_file",
    label: "Missing file or path",
    severity: "high",
    containsAny: ["enoent", "no such file", "cannot find path", "file not found"],
    cause: "A command or tool references a path that does not exist.",
    recovery:
      "Inspect the expected path and create or correct the missing file/directory before re-running the failing action.",
    effectiveness: 0.78,
    risk: "low",
  },
  {
    id: "permission_denied",
    label: "Permission denied",
    severity: "high",
    containsAny: ["permission denied", "eacces", "access is denied", "operation not permitted"],
    cause: "The current user does not have sufficient access to the target resource.",
    recovery:
      "Check file permissions and ownership, or choose a writable location. Do not escalate privileges blindly.",
    effectiveness: 0.6,
    risk: "medium",
  },
  {
    id: "connection_refused",
    label: "Connection refused",
    severity: "high",
    containsAny: ["econnrefused", "connection refused", "connection refused"],
    cause: "The target service is not running or is not reachable on the expected address/port.",
    recovery:
      "Check whether the required service is running, verify host/port configuration, then start or point to the correct service before retrying.",
    effectiveness: 0.7,
    risk: "low",
  },
  {
    id: "command_not_found",
    label: "Command not found",
    severity: "high",
    containsAny: ["command not found", "is not recognized as an internal or external command", "not recognized"],
    cause: "The command is not installed or is not on the PATH available to the agent.",
    recovery:
      "Locate the correct executable or package, confirm installation, and invoke it with the right path instead of repeating the same command.",
    effectiveness: 0.72,
    risk: "low",
  },
  {
    id: "port_in_use",
    label: "Port already in use",
    severity: "medium",
    containsAny: ["eaddrinuse", "address already in use", "port is already in use"],
    cause: "Another process is already listening on the requested port.",
    recovery:
      "Pick a different port, or identify and stop the process holding the port. Verify the change instead of retrying the same bind.",
    effectiveness: 0.68,
    risk: "medium",
  },
  {
    id: "network_dns",
    label: "Network/DNS failure",
    severity: "medium",
    containsAny: ["enotfound", "eai_again", "getaddrinfo", "could not resolve host", "network is unreachable"],
    cause: "DNS resolution or the network path is unavailable.",
    recovery:
      "Verify the hostname, check network connectivity, and retry only after confirming the endpoint is reachable.",
    effectiveness: 0.5,
    risk: "low",
  },
  {
    id: "auth_error",
    label: "Authentication/authorization error",
    severity: "high",
    containsAny: ["unauthorized", "forbidden", "401", "403", "invalid api key", "authentication failed"],
    cause: "Credentials are missing, invalid, or lack permission for the requested operation.",
    recovery:
      "Check that the required credentials are configured and valid. Do not print secrets; verify access with a safe read-only call first.",
    effectiveness: 0.55,
    risk: "medium",
  },
  {
    id: "syntax_error",
    label: "Syntax error",
    severity: "medium",
    containsAny: ["syntaxerror", "unexpected token", "unexpected identifier", "parse error"],
    cause: "The code or command contains invalid syntax.",
    recovery: "Read the exact error location, fix the syntax, then re-run. Repeating the same command will not help.",
    effectiveness: 0.8,
    risk: "low",
  },
  {
    id: "test_failure",
    label: "Test/assertion failure",
    severity: "medium",
    containsAny: ["assertion failed", "assertionerror", "tests failed", "test failed"],
    cause: "The implementation or environment does not satisfy an assertion.",
    recovery:
      "Read the failing assertion and the code under test. Fix the underlying behavior before re-running the tests.",
    effectiveness: 0.65,
    risk: "low",
  },
  {
    id: "git_not_repo",
    label: "Not a git repository",
    severity: "low",
    containsAny: ["not a git repository", "fatal: not a git"],
    cause: "The command expects a git repository but the current directory is not one.",
    recovery: "Run the command in the correct repository, initialize one if appropriate, or avoid git-specific commands.",
    effectiveness: 0.7,
    risk: "low",
  },
  {
    id: "resource_unavailable",
    label: "Resource temporarily unavailable",
    severity: "medium",
    containsAny: ["eagain", "resource temporarily unavailable", "temporarily unavailable"],
    cause: "A required resource or initialization step is missing. The error can look transient, which invites ineffective retries.",
    recovery:
      "Stop retrying. Check the service's initialization and state, run the documented setup/init step, then re-run the check.",
    effectiveness: 0.72,
    risk: "low",
  },
  {
    id: "out_of_memory",
    label: "Out of memory",
    severity: "critical",
    containsAny: ["heap out of memory", "javascript heap", "out of memory", "allocation failed"],
    cause: "The process exceeded available memory.",
    recovery:
      "Reduce the workload or input size, increase the memory limit deliberately, or process data in smaller batches.",
    effectiveness: 0.5,
    risk: "high",
  },
  {
    id: "timeout",
    label: "Operation timed out",
    severity: "medium",
    containsAny: ["etimedout", "timed out", "timeout"],
    cause: "The operation did not complete within the allowed time.",
    recovery:
      "Check whether the dependency is responsive. Increase the timeout only if the operation is known to be slow; otherwise fix the underlying stall.",
    effectiveness: 0.55,
    risk: "low",
  },
]

/** Knowledge for findings produced by behavioural detectors (not error text). */
export const DETECTOR_KNOWLEDGE = {
  repeated_tool_call: {
    id: "repeated_identical_tool_calls",
    label: "Repeated identical tool calls",
    severity: "medium",
    cause: "The agent is invoking the same tool with the same input repeatedly, suggesting an execution loop.",
    recovery:
      "Stop repeating the action. Reassess the approach, gather the missing information, and try a meaningfully different action.",
    effectiveness: 0.75,
    risk: "low",
  },
  repeated_failure: {
    id: "repeated_execution_failure",
    label: "Repeated execution failure",
    severity: "high",
    cause: "The same action is failing repeatedly with the same result. Further retries are unlikely to help.",
    recovery:
      "Stop retrying. Inspect the underlying cause (missing dependency, configuration, path, or access) and change the action before executing again.",
    effectiveness: 0.85,
    risk: "low",
  },
  recurring_error: {
    id: "recurring_error_pattern",
    label: "Recurring error pattern",
    severity: "high",
    cause: "The same error keeps appearing across actions, indicating an unresolved root cause.",
    recovery:
      "Treat the recurring error as the root cause. Investigate the shared failure condition instead of trying more variants.",
    effectiveness: 0.8,
    risk: "low",
  },
  excessive_retries: {
    id: "excessive_retries",
    label: "Excessive retries without progress",
    severity: "high",
    cause: "The agent has attempted the same action many times without a meaningful change.",
    recovery:
      "Abandon the current retry strategy. Diagnose the failure, then apply a targeted fix or ask the user for the missing prerequisite.",
    effectiveness: 0.85,
    risk: "low",
  },
  potential_loop: {
    id: "execution_loop",
    label: "Potential execution loop",
    severity: "medium",
    cause: "Recent execution is dominated by a very small set of repeated actions, a classic loop signature.",
    recovery:
      "Break the loop: change the approach, gather new information, or report the blocker instead of continuing the same cycle.",
    effectiveness: 0.8,
    risk: "low",
  },
}

function compile(entry) {
  return {
    ...entry,
    _regexes: (entry.regexAny || []).map((pattern) => {
      try {
        return new RegExp(pattern, "i")
      } catch {
        return null
      }
    }).filter(Boolean),
  }
}

export function loadKnownErrors(dataDir = resolveDataDir()) {
  const customFile = path.join(dataDir, "known-errors.json")
  const custom = readJson(customFile, null)
  const extra = custom && Array.isArray(custom.errors) ? custom.errors : []
  const byId = new Map()
  for (const entry of [...BUILTIN_KNOWN_ERRORS, ...extra]) {
    if (!entry || typeof entry.id !== "string") continue
    byId.set(entry.id, entry)
  }
  return [...byId.values()]
}

/**
 * Returns scored matches. A match is evidence for investigation, not a
 * guaranteed root cause.
 */
export function matchKnownErrors(text, tool, knownErrors) {
  const hay = String(text || "").toLowerCase()
  if (!hay.trim()) return []
  const entries = knownErrors || BUILTIN_KNOWN_ERRORS.map(compile)
  const compiled = entries.map((entry) =>
    entry._regexes ? entry : compile(entry),
  )
  const results = []
  for (const entry of compiled) {
    if (Array.isArray(entry.tools) && entry.tools.length && !entry.tools.includes(tool)) continue
    let hits = 0
    for (const needle of entry.containsAny || []) {
      if (needle && hay.includes(String(needle).toLowerCase())) hits += 1
    }
    for (const re of entry._regexes || []) {
      if (re.test(hay)) hits += 1
    }
    if (hits > 0) {
      results.push({
        entry,
        confidence: Math.min(0.95, 0.5 + 0.18 * hits),
        hits,
      })
    }
  }
  results.sort((a, b) => b.confidence - a.confidence || b.hits - a.hits)
  return results
}

export function bestKnownError(text, tool, knownErrors) {
  return matchKnownErrors(text, tool, knownErrors)[0] || null
}

export function publicKnownErrors(knownErrors) {
  return (knownErrors || BUILTIN_KNOWN_ERRORS).map((entry) => ({
    id: entry.id,
    label: entry.label,
    severity: entry.severity,
    cause: entry.cause,
    recovery: entry.recovery,
    effectiveness: entry.effectiveness,
    risk: entry.risk,
  }))
}
