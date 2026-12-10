import { existsSync, readdirSync, rmSync } from "node:fs"
import path from "node:path"
import { resolveDataDir } from "../core/util.js"

const args = new Set(process.argv.slice(2))
const dataDir = path.resolve(
  process.argv.includes("--data")
    ? process.argv[process.argv.indexOf("--data") + 1]
    : process.env.LOOPY_HOME || resolveDataDir(),
)
const keepKnownErrors = args.has("--keep-known-errors")

if (!existsSync(dataDir)) {
  console.log(`No data directory at ${dataDir}`)
  process.exit(0)
}

let removed = 0
for (const name of readdirSync(dataDir)) {
  if (keepKnownErrors && name === "known-errors.json") continue
  if (!/\.(json|jsonl|tmp)$/i.test(name)) continue
  rmSync(path.join(dataDir, name), { force: true })
  removed += 1
}

console.log(`Reset Loopy data in ${dataDir}`)
console.log(`Removed ${removed} file(s)${keepKnownErrors ? " (kept known-errors.json)" : ""}.`)
