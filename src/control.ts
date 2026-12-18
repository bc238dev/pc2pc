import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { nativeCommand } from "./native.ts"
import type { SecureChannel } from "./secure-channel.ts"

export function controlMode(
  mode: string,
  options: { control?: string; "allow-control"?: boolean; "clipboard-only"?: boolean },
  platform = process.platform,
): { role?: "send" | "receive"; edge?: string } {
  let edge = options.control
  let allow = options["allow-control"]
  if (options["clipboard-only"]) {
    if (edge !== undefined || allow) throw new Error("Remove control flags when using --clipboard-only.")
    return {}
  }
  if (platform === "darwin" && mode === "listen") edge ??= "left"
  if (platform === "win32" && mode === "connect") allow = true
  if (edge !== undefined) {
    if (platform !== "darwin" || allow || !["left", "right", "top", "bottom"].includes(edge))
      throw new Error("Use --control left|right|top|bottom on the Mac only.")
    return { role: "send", edge }
  }
  if (allow) {
    if (platform !== "win32") throw new Error("Use --allow-control on Windows only.")
    return { role: "receive" }
  }
  return {}
}

// Only forward a single numeric command to the input helper. Never forward peer
// strings as PowerShell source, command-line options or clipboard operations.
export function validInput(event: string) {
  return /^(move \d{1,5} \d{1,5}|button [012] [01]|key \d{1,3} [01]|scroll -?\d{1,6} -?\d{1,6}|release)$/.test(event)
}

export function startControl(channel: SecureChannel, edge?: string, command = nativeCommand(process.platform, true)) {
  let helper: ReturnType<typeof spawn> | undefined
  let closed = false
  let lastPing = Date.now()
  let heartbeat = setInterval(() => {
    if (channel.socket.destroyed) return
    if (Date.now() - lastPing > 10000) return channel.fail(new Error("Remote control timed out."))
    channel.send({ type: "control", event: "ping" })
  }, 2000)
  channel.once("close", () => {
    closed = true
    clearInterval(heartbeat)
    // EOF restores the Mac cursor and releases held buttons/keys on Windows.
    helper?.stdin?.end()
  })
  function launch(args: string[]) {
    let [program, ...base] = command
    let child = spawn(program, [...base, ...args], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true })
    helper = child
    let fail = (error: Error) => {
      if (!closed) channel.fail(error)
    }
    child.on("error", fail)
    child.stdin.on("error", fail)
    child.on("exit", () => fail(new Error("Input helper stopped.")))
    createInterface({ input: child.stdout }).on("line", (event) => {
      if (closed || channel.socket.destroyed) return
      if (event === "ready") {
        console.log(`Control enabled. Move past the ${edge} edge. Press Esc to return.`)
        return
      }
      channel.send({ type: "control", event })
    })
    if (!edge) console.log("Allowing the paired Mac to control this desktop. Press Ctrl+C here to stop.")
  }
  channel.on("control", (event: unknown) => {
    if (event === "ping") {
      lastPing = Date.now()
      return
    }
    if (typeof event === "string" && event.length <= 32) {
      if (edge && !helper && /^screen [1-9]\d{0,4} [1-9]\d{0,4}$/.test(event))
        return launch([edge, ...event.split(" ").slice(1)])
      if (!edge && helper && validInput(event)) {
        if (helper.stdin!.writableLength > 65536) throw new Error("Windows input helper is unresponsive.")
        helper.stdin!.write(event + "\n")
        return
      }
    }
    throw new Error("Invalid remote input event.")
  })
  if (!edge) launch([])
}
