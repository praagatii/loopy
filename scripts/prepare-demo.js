import { cpSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TEMPLATE = path.join(ROOT, "demo", "fixture-template")

export function prepareDemo() {
  const dirs = {}
  for (const name of ["baseline", "loopy"]) {
    const dest = path.join(ROOT, "demo", name)
    rmSync(dest, { recursive: true, force: true })
    cpSync(TEMPLATE, dest, { recursive: true })
    dirs[name] = dest
  }
  writeFileSync(
    path.join(dirs.loopy, "opencode.json"),
    JSON.stringify(
      {
        $schema: "https://opencode.ai/config.json",
        plugin: ["../../plugin/index.ts"],
      },
      null,
      2,
    ) + "\n",
  )
  return dirs
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dirs = prepareDemo()
  console.log("Prepared demo fixtures:")
  console.log(`  baseline: ${dirs.baseline}`)
  console.log(`  loopy:    ${dirs.loopy}`)
}
