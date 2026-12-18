#!/usr/bin/env node
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync } from "node:fs"
import { parseArgs } from "node:util"
import pkg from "../package.json" with { type: "json" }
import { SecureChannel } from "./secure-channel.ts"
import { pairingCredentials } from "./credentials.ts"
import { NativeClipboard } from "./native.ts"
import { LinuxClipboard } from "./linux.ts"
import { runLinuxControl } from "./linux-control.ts"
import { ClipboardSession } from "./session.ts"
import { DEFAULT_LIMIT } from "./transfer.ts"
import { controlMode, startControl } from "./control.ts"

let help = `${pkg.name} — share clipboards and control Windows or Linux from a Mac

  pc2pc [listen] [--bind <local-IP>]
  pc2pc connect <host>    Retry every 5 seconds if the server is offline

Enter the same passphrase (5–12 characters) on both computers once.
The pairing key is saved after a successful connection.
Windows clients allow the paired Mac server to control their mouse and keyboard.

  --control <edge>    Mac screen edge: left (default), right, top or bottom
  --allow-control     Accept control on Linux or Windows (automatic on Windows clients)
  --clipboard-only    Disable mouse and keyboard sharing
  --reset             Prompt again and replace the saved key after pairing
  PC2PC_PASSPHRASE    Environment override for unattended use

  --port <number>     TCP port (default 29810)
  --bind <IP>         Listen on a specific interface (default 0.0.0.0)
  --cache <folder>    Received files (default ~/.pc2pc/received)
  --limit-mib <MiB>   Maximum selection size (default 512)
  -v, --version       Show version and host OS
  -h, --help          Show help

Use a LAN address or the IP of a USB network interface. Press Ctrl+C to stop.`

function hostOS() {
  if (process.platform === "darwin") {
    let version = spawnSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" })
    if (version.status === 0) return `macOS ${version.stdout.trim()}`
  }
  if (process.platform === "win32") return `${os.version()} ${os.release()}`
  if (process.platform === "linux") {
    try {
      let name = readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME=(.+)$/m)?.[1]
      if (name) return name.replace(/^["']|["']$/g, "")
    } catch {
      // Minimal Linux installations may only have kernel information.
    }
  }
  return `${os.type()} ${os.release()}`
}

async function main() {
  if (process.platform === "linux" && process.argv[2] === "--linux-control-helper") return runLinuxControl()
  let { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
      reset: { type: "boolean" },
      control: { type: "string" },
      "allow-control": { type: "boolean" },
      "clipboard-only": { type: "boolean" },
      port: { type: "string", default: "29810" },
      bind: { type: "string" },
      "limit-mib": { type: "string", default: String(DEFAULT_LIMIT / 1024 / 1024) },
      cache: { type: "string" },
    },
  })
  if (values.version)
    return console.log(`${pkg.name} v${pkg.version}\nHost OS: ${hostOS()} (${os.machine()})`)
  if (values.help) return console.log(help)
  let [mode = "listen", host] = positionals
  if (
    !["listen", "connect"].includes(mode) ||
    (mode === "listen" ? positionals.length > 1 : positionals.length !== 2) ||
    (mode === "connect" && (!host || values.bind !== undefined))
  )
    throw new Error(help)
  let port = Number(values.port),
    limit = Number(values["limit-mib"]) * 1024 * 1024
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error("Invalid port or size limit.")
  }
  let { role: control, edge } = controlMode(mode, values)
  let passphrase = process.env.PC2PC_PASSPHRASE
  delete process.env.PC2PC_PASSPHRASE
  let { key, onPaired } = await pairingCredentials({ reset: values.reset, passphrase })
  let cache = path.resolve(values.cache ?? path.join(os.homedir(), ".pc2pc", "received"))
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  let clipboard = process.platform === "linux" ? new LinuxClipboard() : new NativeClipboard()
  let active: SecureChannel | undefined, server: net.Server | undefined
  let retry: NodeJS.Timeout | undefined
  let attempts = 0
  let stopping = false
  function stop() {
    if (stopping) return
    stopping = true
    clearTimeout(retry)
    server?.close()
    active?.close()
    clipboard.close()
  }
  function connect() {
    console.log(attempts ? `Reconnecting to ${host}:${port} (attempt ${attempts})…` : `Connecting to ${host}:${port}…`)
    attach(net.connect(port, host))
  }
  function attach(socket: net.Socket) {
    if (stopping || active) return socket.destroy()
    let channel = new SecureChannel(socket, key, mode === "connect", control)
    let canRetry = true
    active = channel
    active.once("ready", (peerControl) => {
      if (attempts) {
        console.log(`Reconnected to ${host}:${port}.`)
        attempts = 0
      }
      if (control && peerControl === (control === "send" ? "receive" : "send"))
        startControl(channel, edge)
      else if (control || peerControl)
        console.log("Clipboard only. Mouse and keyboard sharing is disabled or unsupported by one peer.")
      onPaired?.()
      onPaired = undefined
    })
    active.on("fault", (error, retryable) => {
      if (!retryable) canRetry = false
      console.error(`Connection failed: ${error.message}`)
      if (/unable to authenticate/i.test(error.message) && passphrase === undefined)
        console.error("Check that the passphrases match. Restart with --reset to enter a new one.")
    })
    active.on("close", (reason) => {
      active = undefined
      if (stopping) return
      console.log(`Disconnected: ${reason}`)
      if (mode === "connect") {
        if (canRetry) {
          attempts++
          console.log("Reconnecting in 5 seconds. Press Ctrl+C to stop.")
          retry = setTimeout(connect, 5000)
          return
        }
        process.exitCode = 1
        stop()
      }
    })
    new ClipboardSession(active, clipboard, { cache, limit })
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)
  try {
    await clipboard.read()
    if (stopping) return
    if (mode === "connect") return connect()
    let bind = values.bind ?? "0.0.0.0"
    server = net.createServer(attach)
    server.on("error", (error) => {
      console.error(error.message)
      process.exitCode = 1
      stop()
    })
    server.listen(port, bind, () => {
      console.log(`Listening on ${bind}:${port}`)
      if (bind !== "0.0.0.0") return
      for (let [name, addresses] of Object.entries(os.networkInterfaces())) {
        for (let address of addresses ?? []) {
          if (address.family === "IPv4" && !address.internal) console.log(`  ${name}: ${address.address}`)
        }
      }
    })
  } catch (error) {
    stop()
    throw error
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
