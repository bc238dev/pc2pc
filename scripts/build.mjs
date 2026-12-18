import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"

let [major, minor, patch] = process.versions.node.split(".").map(Number)
if (major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) {
  throw new Error("Building the standalone executable requires Node.js 26.15.1 or newer.")
}

mkdirSync("build", { recursive: true })
mkdirSync("dist", { recursive: true })
if (process.platform === "darwin") {
  execFileSync("sh", ["scripts/build-mac.sh"], { stdio: "inherit" })
  copyFileSync("build/pc2pc-bridge-clipboard", "dist/pc2pc-bridge-clipboard")
  copyFileSync("build/pc2pc-control", "dist/pc2pc-control")
} else if (process.platform === "win32") {
  copyFileSync("native/windows/Clipboard.ps1", "dist/Clipboard.ps1")
  copyFileSync("native/windows/Control.ps1", "dist/Control.ps1")
}

let output = process.platform === "win32" ? "dist/pc2pc.exe" : "dist/pc2pc"
let assets = { "package.json": "package.json" }
for (let file of readdirSync("src")) {
  if (file.endsWith(".ts")) assets["src/" + file] = "src/" + file
}
let config = {
  main: "build/main.mjs",
  mainFormat: "module",
  output,
  useVfs: true,
  disableExperimentalSEAWarning: true,
  assets,
}
writeFileSync(config.main, `import "./src/cli.ts"\n`)
writeFileSync("build/sea.json", JSON.stringify(config))
execFileSync(process.execPath, ["--build-sea", "build/sea.json"], { stdio: "inherit" })
if (process.platform === "darwin") {
  execFileSync("codesign", ["--force", "--sign", "-", output], { stdio: "inherit" })
}
