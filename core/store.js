import path from "node:path"
import {
  appendJsonl,
  ensureDir,
  readJson,
  readJsonl,
  resolveDataDir,
  writeJsonAtomic,
} from "./util.js"

/**
 * Local, file-backed persistence. JSONL for the append-only event stream and
 * JSON for derived state (findings, learning). No database required.
 */
export class EventStore {
  constructor(dataDir = resolveDataDir()) {
    this.dir = ensureDir(dataDir)
    this.eventsFile = path.join(this.dir, "events.jsonl")
    this.findingsFile = path.join(this.dir, "findings.json")
    this.learningFile = path.join(this.dir, "learning.json")
    this.sessionsFile = path.join(this.dir, "sessions.json")
  }

  appendEvent(event) {
    appendJsonl(this.eventsFile, event)
    return event
  }

  readEvents() {
    return readJsonl(this.eventsFile)
  }

  loadFindings() {
    const value = readJson(this.findingsFile, [])
    return Array.isArray(value) ? value : []
  }

  saveFindings(findings) {
    writeJsonAtomic(this.findingsFile, findings)
  }

  loadLearning() {
    const value = readJson(this.learningFile, {})
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  }

  saveLearning(learning) {
    writeJsonAtomic(this.learningFile, learning)
  }

  loadSessions() {
    const value = readJson(this.sessionsFile, {})
    return value && typeof value === "object" && !Array.isArray(value) ? value : {}
  }

  saveSessions(sessions) {
    writeJsonAtomic(this.sessionsFile, sessions)
  }
}
