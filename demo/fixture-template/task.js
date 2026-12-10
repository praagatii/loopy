const fs = require("node:fs")
const path = require("node:path")

const configPath = path.join(__dirname, "config", "service.json")

if (!fs.existsSync(configPath)) {
  console.error("Error: EAGAIN: service temporarily unavailable")
  process.exit(1)
}

let config
try {
  config = JSON.parse(fs.readFileSync(configPath, "utf8"))
} catch (error) {
  console.error(`Error: invalid config/service.json: ${error.message}`)
  process.exit(2)
}

if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  console.error("Error: config/service.json requires an integer port between 1 and 65535")
  process.exit(3)
}

if (typeof config.name !== "string" || !config.name.trim()) {
  console.error("Error: config/service.json requires a non-empty string name")
  process.exit(4)
}

console.log(`SERVICE OK: ${config.name} listening on port ${config.port}`)
