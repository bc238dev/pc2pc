import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { nativeCommand } from "./native.ts"
import type { SecureChannel } from "./secure-channel.ts"
import { opposite, sideEdge } from "./sides.ts"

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
    if (platform !== "darwin" || allow || !opposite.has(edge))
      throw new Error("Use --control left|right|top|bottom on the Mac only.")
    return { role: "send", edge }
  }
  if (allow) {
    if (platform !== "win32" && platform !== "linux") throw new Error("Use --allow-control on Windows or Linux.")
    return { role: "receive" }
  }
  return {}
}

// Only forward a single numeric command to the input helper. Never forward peer
// strings as PowerShell source, command-line options or clipboard operations.
export function validInput(event: string) {
  return /^(move \d{1,5} \d{1,5}|button [012] [01]|key \d{1,3} [01]|scroll -?\d{1,6} -?\d{1,6}|release)$/.test(event)
}

// Command and Control share one remote Ctrl key. Release it only when both are up.
export function macShortcuts(send: (event: string) => void) {
  let command = false
  let control = false
  return (event: string) => {
    if (event === "release") command = control = false
    let wasDown = command || control
    if (event === "key 91 1" || event === "key 91 0") command = event.endsWith("1")
    else if (event === "key 17 1" || event === "key 17 0") control = event.endsWith("1")
    else return send(event)
    let down = command || control
    if (down !== wasDown) send(down ? "key 17 1" : "key 17 0")
  }
}

type Command = ReturnType<typeof nativeCommand>

function launch([program, ...args]: Command, line: (event: string) => void, fail: (error: Error) => void) {
  let child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"], windowsHide: true })
  child.on("error", fail)
  child.stdin.on("error", fail)
  child.on("exit", () => fail(new Error("Input helper stopped.")))
  createInterface({ input: child.stdout }).on("line", line)
  return child
}

// A single event tap owns the cursor. Route by a fresh ID so buffered input
// from a disconnected screen can never reach a replacement with the same name.
export class MacInput {
  private helper?: ReturnType<typeof launch>
  private nextId = 0
  private screens = new Map<number, { channel: SecureChannel; send: (event: string) => void }>()

  add(command: Command, channel: SecureChannel, edge: string, size: string, send: (event: string) => void) {
    if (!this.helper) {
      let child = launch(command, (line) => {
        let split = line.indexOf(" ")
        this.screens.get(Number(line.slice(0, split)))?.send(line.slice(split + 1))
      }, (error) => {
        if (this.helper !== child) return
        this.helper = undefined
        for (let { channel } of this.screens.values()) channel.fail(error)
        this.screens.clear()
      })
      this.helper = child
    }
    let child = this.helper
    let id = ++this.nextId
    this.screens.set(id, { channel, send })
    child.stdin.write(`add ${id} ${edge} ${channel.side ?? edge} ${size}\n`)
    channel.once("close", () => {
      if (!this.screens.delete(id)) return
      if (this.screens.size) child.stdin.write(`remove ${id}\n`)
      else {
        this.helper = undefined
        child.stdin.end()
      }
    })
  }
}

export function startControl(
  channel: SecureChannel,
  edge?: string,
  options: { command?: Command; mac?: MacInput; log?: (message: string) => void } = {},
) {
  let { command = nativeCommand(process.platform, true), mac = new MacInput(), log = console.log } = options
  let registered = false
  let helper: ReturnType<typeof spawn> | undefined
  let closed = false
  let onReceiver = false
  let receiverIsClient = edge ? !channel.isClient : channel.isClient
  // The configured edge is relative to the Mac, which can itself be the client.
  let clientSide = edge ? channel.side ?? (channel.isClient ? opposite.get(edge) : edge) : undefined
  function logReady(side: string) {
    let macEdge = receiverIsClient ? sideEdge(side) : opposite.get(sideEdge(side)!)
    log(`Control enabled. Client (${side}). Move past the Mac's ${macEdge} edge. Press Esc on the Mac to return.`)
  }
  function logCrossing(event: string, side?: unknown) {
    if (!onReceiver && event.startsWith("move ")) onReceiver = true
    else if (onReceiver && event === "release") onReceiver = false
    else return
    let destination = onReceiver === receiverIsClient ? "client" : "server"
    let location = destination === "client" && typeof side === "string" && sideEdge(side) ? side : undefined
    log(`[${new Date().toLocaleString()}] In ${destination}${location ? ` (${location})` : ""}`)
    return location
  }
  let lastPing = Date.now()
  let forward = macShortcuts((event) => {
    let side = edge ? logCrossing(event, clientSide) : undefined
    channel.send({ type: "control", event, clientSide: side })
  })
  let heartbeat = setInterval(() => {
    if (channel.socket.destroyed) return
    if (Date.now() - lastPing > 10000) return channel.fail(new Error("Remote control timed out."), true)
    channel.send({ type: "control", event: "ping" })
  }, 2000)
  channel.once("close", () => {
    closed = true
    clearInterval(heartbeat)
    // EOF releases held buttons and keys on the receiver.
    helper?.stdin?.end()
  })
  function onInput(event: string) {
    if (closed || channel.socket.destroyed) return
    if (event === "ready" && edge && clientSide) {
      logReady(clientSide)
      channel.send({ type: "control", event: "ping", clientSide })
      return
    }
    forward(event)
  }
  channel.on("control", (event: unknown, side: unknown) => {
    if (event === "ping") {
      lastPing = Date.now()
      if (!edge && !clientSide && typeof side === "string" && sideEdge(side)) {
        clientSide = side
        logReady(side)
      }
      return
    }
    if (typeof event === "string" && event.length <= 32) {
      if (edge && !registered && /^screen [1-9]\d{0,4} [1-9]\d{0,4}$/.test(event)) {
        registered = true
        return mac.add(command, channel, edge, event.slice(7), onInput)
      }
      if (!edge && helper && validInput(event)) {
        if (helper.stdin!.writableLength > 65536) throw new Error("Remote input helper is unresponsive.")
        helper.stdin!.write(event + "\n")
        logCrossing(event, clientSide ?? side)
        return
      }
    }
    throw new Error("Invalid remote input event.")
  })
  if (!edge) {
    helper = launch(command, onInput, (error) => {
      if (!closed) channel.fail(error)
    })
    log("Allowing the paired Mac to control this desktop. Press Ctrl+C here to stop.")
  }
}
