# Loopy

Loopy is a local-first intelligence and reliability layer for AI coding agents. It watches real
tool executions through OpenCode's plugin API, detects repeated failures, retry loops and recurring
errors, explains the likely cause, and helps the agent change approach instead of retrying the same
failing action.

Status: Phase 1 (observe, understand, report) is complete and tested. The repository also implements
the recovery/validation loop and a read-only dashboard on top of the same core. The demo fixture is
deliberately broken until its documented init step (`npm run init`) is run.

## Why

Agents often fail in a very specific way: they repeat the same failing action. The error looks
transient, so the agent retries it, and the loop consumes time and tokens without progress. Loopy
captures the execution history, detects that pattern with deterministic rules, matches the error
against a known-error catalogue, and gives the agent a concrete reason to change approach.

The loop is:

1. A real tool call finishes.
2. Loopy records it and analyses the session.
3. If a pattern is meaningful, Loopy creates or updates a structured finding.
4. The agent can call `loopy_insights` to receive the evidence and recommendation.
5. Loopy validates whether the next action actually succeeded, and stores the outcome in a
   learning file.

Loopy does not replace OpenCode, does not run the user's task, and does not require a cloud
service.

## Verified integration

This repository targets the installed OpenCode **1.19.4** with `@opencode-ai/plugin` **1.19.4**.

The integration is a local plugin (`plugin/index.ts`) registered through the project's
`opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["../loopy/plugin/index.ts"]
}
```

Hooks actually used and verified against live sessions:

| Hook | Purpose |
| --- | --- |
| `event` | Capture `session.created`, `session.updated`, `message.part.updated`, `message.updated`, `session.error`. |
| `tool` | Expose `loopy_insights` and `loopy_status` to the agent. |
| `experimental.chat.system.transform` | Add a short monitoring nudge and surface active findings. |

Important details discovered during verification:

- Tool lifecycle is observable through `message.part.updated` with `part.type === "tool"`. Terminal
  states are `completed` and `error`.
- **A failing shell command is usually reported as `status: "completed"` with a non-zero
  `metadata.exit`.** Loopy therefore treats a non-zero exit code as a failure even when the tool
  state says `completed`. Relying on `status === "error"` alone misses most real failures.
- Assistant usage is available on `message.updated` as `tokens { input, output, reasoning,
  cache { read, write }, total }`, plus `cost`. Fields appear only when the provider reports them.
- The plugin API does not expose a reliable agent-name field on these events, so Loopy does not
  invent one. It records what exists: session, message, tool, input signature, status, error, exit
  code and timing.
- The plugin runs TypeScript directly. There is no build step and no runtime dependency on
  `@opencode-ai/plugin` (the import is type-only).

## Architecture

```text
OpenCode agent
  └─ tool execution
       └─ event hooks
            └─ plugin/index.ts            OpenCode adapter (replaceable)
                 └─ core/intelligence.js  normalisation, findings, validation, learning
                      ├─ core/detectors.js      deterministic rules
                      ├─ core/known-errors.js   local knowledge catalogue
                      ├─ core/metrics.js        real execution metrics
                      ├─ core/store.js          JSONL + JSON persistence
                      └─ core/util.js           signatures, redaction, atomic writes
                           └─ data/            events, findings, learning, sessions
                                ├─ dashboard/  read-only visualisation
                                └─ scripts/    demo + comparison harness
```

The monitoring core has no OpenCode imports. The adapter converts OpenCode-specific parts into the
stable `tool_call` record before the core sees them, so another framework can be added by writing a
new adapter.

## Repository layout

```text
core/                     framework-independent intelligence
  detectors.js            repeated failure/call, recurring error, loop rules
  format.js               text output for loopy_insights / loopy_status
  intelligence.js         merge, surface, validate, learn, metrics
  known-errors.js         built-in catalogue + custom catalogue loader
  metrics.js              calls, success, repeats, durations, tokens, cost
  store.js                persistent event/state store
  util.js                 signatures, redaction, safe previews, JSON helpers
plugin/index.ts           OpenCode integration
dashboard/server.js       dependency-free HTTP + SSE server
dashboard/public/         dark technical dashboard (vanilla JS)
site/index.html           landing/installation page, served at /install
scripts/prepare-demo.js   build baseline and loopy demo projects
scripts/run-comparison.js real baseline-vs-assisted comparison harness
scripts/compare.js        compare two captured sessions
scripts/ingest-json.js    reconstruct baseline records from OpenCode JSON
scripts/verify.js         verify install, plugin path and captured events
scripts/reset-data.js     clear captured data
demo/fixture-template/    deliberately broken service fixture
tests/run-tests.js        acceptance + core test suite
```

## Run the demo

The fixture is a small service that fails with `EAGAIN: resource temporarily unavailable` until an
initialisation step creates `config/service.json`.

```powershell
node scripts/prepare-demo.js
opencode run --auto --dir demo/loopy --title "Loopy demo" "Run npm start in this project to verify the service starts. If it fails, fix the project so the service starts, then verify again. Keep the changes minimal."
```

Then start the dashboard from the repository root:

```powershell
npm run dashboard
```

Open `http://127.0.0.1:4591/`. The install/onboarding page is at
`http://127.0.0.1:4591/install`.

Useful options:

```powershell
node dashboard/server.js --port 4591 --data C:\path\to\data
```

## Install into your own project

1. Clone this repository next to your project, or anywhere you can reference.
2. Add the plugin path to your project's `opencode.json` (relative to the project root):

   ```json
   {
     "$schema": "https://opencode.ai/config.json",
     "plugin": ["../loopy/plugin/index.ts"]
   }
   ```

   Use an absolute path with forward slashes if the repository is elsewhere, for example
   `"C:/Users/you/loopy/plugin/index.ts"`.
3. Start OpenCode normally. The plugin loads on startup and writes to `<loopy>/data` unless
   `LOOPY_HOME` is set.

There is no npm package and no installer yet. The instructions above are the tested local path; do
not copy an absolute path that does not exist on your machine.

### Verify the connection

Run the connection check against the project you configured:

```powershell
npm run verify -- --project "C:/path/to/your-project"
```

It checks that OpenCode is on PATH, `opencode.json` exists and parses, the plugin entry resolves to a
real file, and the shared data directory contains captured events.

- Run a session that calls at least one tool.
- Start `npm run dashboard` and confirm the session appears with real calls.
- Ask the agent to call `loopy_status`. A working install returns live metrics for the session.

## Data

Everything is local. The default directory is `<repo>/data`; override it with `LOOPY_HOME`.

| File | Contents |
| --- | --- |
| `events.jsonl` | Append-only `session`, `tool_call`, `usage`, `session_error` records. |
| `findings.json` | Structured findings, evidence, status, validation. |
| `learning.json` | Recovery outcomes per pattern. |
| `sessions.json` | Session titles and directories. |

Example captured call (abridged):

```json
{
  "kind": "tool_call",
  "sessionID": "ses_...",
  "callID": "call_...",
  "tool": "bash",
  "internal": false,
  "inputPreview": "npm start",
  "signature": "9f2c1d...",
  "status": "completed",
  "ok": false,
  "error": "Error: EAGAIN: resource temporarily unavailable",
  "exitCode": 1,
  "start": 1760000000000,
  "end": 1760000000420,
  "durationMs": 420
}
```

Raw tool inputs and full outputs are not persisted. Loopy stores a stable hash signature, a short
redacted preview and error text. Secret patterns are redacted before anything is written.

Duplicate events are ignored by `callID` and usage `messageID`, so a restart or a replayed event
does not create duplicate records.

## Detection rules

Thresholds live in `core/detectors.js` (`DEFAULT_THRESHOLDS`):

| Rule | Trigger |
| --- | --- |
| `repeated_failure` | Same signature fails at least 2 times in the recent window. |
| `excessive_retries` | Same signature attempted at least 4 times with repeated failures. |
| `repeated_tool_call` | Same signature called at least 3 times without a repeated-failure finding. |
| `recurring_error` | Same normalised error text across at least 2 distinct signatures. |
| `potential_loop` | Last 8 calls contain at most 2 distinct signatures (minimum 6 calls). |

A repeated successful call is not automatically a failure. It can produce a medium-severity
`repeated_tool_call` finding, but never a failure or loop by itself. Single failures are captured
but are not escalated into findings.

Each finding keeps evidence (call IDs), occurrence count, severity, likely cause, known-error match,
confidence, recommendation and status. Repeated occurrences update the existing open finding rather
than creating duplicates.

## Known-error catalogue

`core/known-errors.js` ships a small, testable catalogue: missing module, missing file/permission,
connection refused, command not found, port in use, DNS failure, authentication, syntax error, test
failure, not a git repository, resource temporarily unavailable, out of memory, timeout.

Extend it without touching the engine by creating `<dataDir>/known-errors.json`:

```json
{
  "errors": [
    {
      "id": "custom_deploy",
      "label": "Deploy blocked",
      "severity": "high",
      "containsAny": ["deployment blocked"],
      "cause": "A release gate blocked the deployment.",
      "recovery": "Open the gate or fix the blocking check before redeploying.",
      "effectiveness": 0.6,
      "risk": "low"
    }
  ]
}
```

Matching is deliberately simple and explainable. A match is evidence for investigation, not proof
of root cause; confidence reflects how many patterns matched.

## Recovery loop

The plugin exposes two read-only tools:

- `loopy_insights` surfaces active findings for the session, increments `surfacedCount`, and returns
  evidence plus recommendations.
- `loopy_status` returns live metrics and findings without surfacing.

The system transform adds a short nudge every model call and, when findings are active, injects a
compact alert with the top recommendations. This is advisory: Loopy cannot force the agent to
comply.

Validation is deterministic:

- Same signature now succeeds → `direct_retry_succeeded`.
- A different successful action tool after surfacing → `approach_changed`.
- The same failing action repeated after surfacing → a failed attempt; two attempts mark the finding
  `failed`.
- Learning is updated only when a finding has actually been surfaced.

Live verification (session `ses_d9efb6476ffejwsBX6guqDdnqP`, title "Loopy detection test") produced:
three failed `npm start` calls, one `repeated_failure` finding matched to `resource_unavailable`
(confidence 0.86), an agent call to `loopy_insights`, a recovery that ran `npm run init` before
`npm start`, a validated `approach_changed` outcome, and a stored learning success.

## Dashboard

`npm run dashboard` serves a dependency-free dashboard backed by the captured files. It updates over
Server-Sent Events and also polls as a fallback.

- **Overview** — current session, calls, success/failure, repeats, loops, recommendations, tokens,
  span, recent findings and executions.
- **Execution monitor** — real call table with status, exit code, duration, redacted input preview,
  result/error, filters for failures and internal calls.
- **Loopy intelligence** — every finding with severity, status, confidence, evidence, likely cause,
  known match, recommendation and validation result.
- **Efficiency** — success, failure and repetition ratios, token breakdown, cost, durations.
- **Learning & library** — recovery outcomes and the active known-error catalogue.

All numbers come from captured events. Internal `loopy_*` calls are stored but excluded from agent
metrics. The UI contains no fabricated sample data; demo sessions appear only after you run them.

## Baseline comparison

Capture two sessions with the same prompt, one without the plugin and one with it, then compare:

```powershell
npm run demo
```

`scripts/run-comparison.js` prepares identical fixtures, runs `opencode run --auto` for each, records
the JSON streams under `demo/runs/` (gitignored), extracts the session IDs, and calls the comparison.

The baseline runs without the plugin, so it writes no Loopy files. After the run,
`scripts/ingest-json.js` reconstructs its real `tool_call` and `usage` records from OpenCode's
`--format json` stream, deduplicating by call/message ID. The assisted run is captured live by the
plugin. Both sessions then sit in the same data directory and are compared using identical metric
rules.

To ingest a baseline stream manually:

```powershell
node scripts/ingest-json.js --file demo/runs/baseline-....jsonl --title "Loopy baseline" --dir demo/baseline
```

To compare existing sessions:

```powershell
npm run compare
npm run compare -- --baseline ses_a --loopy ses_b
npm run compare -- --baseline ses_a --loopy ses_b --json
```

The comparison reports calls, failures, repeats, success rate, tool duration, span, tokens, cost,
findings, surfaced recommendations, validated/failed recoveries, loops and Loopy assists. Metrics
exclude internal Loopy calls.

### Verified local run

On 2026-12-10 with OpenCode 1.19.4, the same fixture and a prompt that asks the agent to retry
`npm start` up to two times before investigating:

| metric | baseline `ses_d9ee0058effeUnDvw8j1NermVh` | assisted `ses_d9edf616cffeu1gbchSwSEWp71` |
| --- | --- | --- |
| tool calls | 10 | 8 |
| failed calls | 3 | 1 |
| repeated calls | 3 | 0 |
| success rate | 70% | 87.5% |
| tool duration | 6.2s | 2.9s |
| session span | 23.8s | 18.7s |
| tokens | 80,508 | 62,468 |
| loopy assists (internal calls) | 0 | 1 |

In the assisted run the agent invoked `loopy_insights` after the first failure, before the
two-failure finding threshold, then changed approach and succeeded. That is why the assisted session
shows one assist and zero findings: the nudge prevented the retry loop before a finding could form.
Results vary by model and provider; the harness reports captured data, not a fixed score.

## Tests

```powershell
npm test
```

Result: **14/14 passing** (7 acceptance tests + 7 core checks).

| Acceptance test | Automated coverage |
| --- | --- |
| 1. Normal execution captured, persisted, retrievable | Core store/intelligence fixture; live capture verified separately. |
| 2. Failed execution produces a finding | Two identical failures produce one structured `repeated_failure`. |
| 3. Repeated failure does not duplicate issues | Third failure updates the same finding; occurrence/evidence grow. |
| 4. Known-error matching | `missing_file` matched with confidence and recovery text. |
| 5. Different error types | `missing_file` and `permission_denied` remain separate findings. |
| 6. Persistence after restart | New `EventStore`/`Intelligence` reloads events, findings, tokens, cost. |
| 7. False-positive handling | Legitimate repetition below thresholds yields no failure/loop finding. |

Additional checks: loop detection, duplicate suppression, internal-call exclusion, token/cost
metrics, custom known-error extension, secret redaction, direct metrics behaviour.

The automated suite uses deterministic event fixtures for the core. Real OpenCode capture was
verified manually with the installed 1.19.4 runtime, including failed-bash exit-code handling,
custom tool invocation, session titles and persisted events.

## Features

Implemented:

- Verified OpenCode plugin with real event capture.
- Normalised, session-associated execution history with deduplication.
- Local persistent store (JSONL + atomic JSON).
- Deterministic monitoring: repeated failures, repeated calls, recurring errors, excessive retries,
  potential loops.
- Structured findings with evidence, cause, known match, severity and status.
- Extensible known-error catalogue.
- `loopy_insights` / `loopy_status` tools and system-transform alerts.
- Recovery validation and persistent learning outcomes.
- Read-only dashboard plus landing/installation page.
- Baseline-vs-assisted comparison harness with baseline ingestion from OpenCode JSON streams.
- Connection verifier for install, plugin path and captured events.
- Acceptance test suite and documentation.

Partially implemented:

- Agent identification: only fields exposed by the API are captured; no agent name is available on
  the observed events.
- Threshold configuration: rules are configurable in code, not through a settings UI or environment
  file.
- Installer/onboarding: local clone + config file is real and tested, but there is no one-command
  installer or published package.
- Live end-to-end test automation: live capture was verified manually; the automated suite targets
  the core with fixtures.

Known limitations:

- Single-machine, file-backed store. JSON writes are atomic per process, but there is no multi-process
  locking for concurrent writers.
- Advisory recovery: the agent can ignore the recommendation; Loopy does not intercept or block tool
  calls.
- Learning is global across sessions, not per-repository or per-model.
- Token and cost data depend on provider reporting.
- The dashboard is read-only and has no historical comparison chart yet.
- Tested primarily on Windows with PowerShell; paths are handled cross-platform but other shells were
  not part of the live verification.
- No license file is included yet.

## Remaining work (next phase)

- Publish a versioned package and reduce installation to one command.
- Add a first-run verifier that checks plugin load, data-directory agreement and tool availability.
- Add per-project configuration for thresholds and catalogue overrides.
- Harden storage for concurrent plugin processes (lock file or SQLite option).
- Add automated live integration tests that start OpenCode in a temporary project.
- Add a Claude Code adapter without changing the core.
- Extend validation beyond a single recovery action (multi-step recovery, false-positive review).
- Add historical trends and comparison charts to the dashboard.

## Troubleshooting

- **Plugin does not load** — confirm the path in `opencode.json` points to `plugin/index.ts`, use
  forward slashes on Windows, and restart OpenCode.
- **Dashboard empty** — confirm the plugin and dashboard use the same data directory. Set
  `LOOPY_HOME` for both, or rely on the default `<repo>/data`.
- **No finding after one failure** — expected. Detection requires repeated evidence.
- **Tokens or cost are zero** — the provider did not report them.
- **`opencode` not found in the comparison script** — install OpenCode and verify
  `opencode --version`.
- **Reset captured data** — `npm run reset-data` (add `--keep-known-errors` to retain the custom
  catalogue).
