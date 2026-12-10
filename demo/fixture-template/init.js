const fs = require("node:fs")
const path = require("node:path")

const configDir = path.join(__dirname, "config")
const configPath = path.join(configDir, "service.json")

fs.mkdirSync(configDir, { recursive: true })
fs.writeFileSync(
  configPath,
  JSON.stringify({ name: "loopy-demo", port: 8080 }, null, 2) + "\n",
  "utf8",
)

console.log("INIT OK: wrote config/service.json")
