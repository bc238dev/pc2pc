import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import type { Clipboard, Content, Publication, Published, Snapshot } from "./types.ts"

let execute = promisify(execFile)
let files = "text/uri-list"
let image = "image/png"
let utf8 = "text/plain;charset=utf-8"

function revision(type: string, data: Buffer) {
  return createHash("sha256").update(type).update("\0").update(data).digest("hex")
}

export function decode(type: string, data: Buffer): Content {
  if (type === files) {
    let urls = data
      .toString()
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith("#"))
    return { kind: "files", paths: urls.map((url) => fileURLToPath(url)) }
  }
  if (type === image) return { kind: "image", data: data.toString("base64") }
  return { kind: "text", text: data.toString() }
}

export function encode(content: Content, wayland: boolean) {
  if (content.kind === "files") {
    let list = content.paths.map((file) => pathToFileURL(file).href).join("\r\n")
    return { type: files, data: Buffer.from(list + "\r\n") }
  }
  if (content.kind === "image") return { type: image, data: Buffer.from(content.data, "base64") }
  return { type: wayland ? utf8 : "UTF8_STRING", data: Buffer.from(content.text) }
}

export class LinuxClipboard implements Clipboard {
  private wayland = Boolean(process.env.WAYLAND_DISPLAY)
  private reader = this.wayland ? "wl-paste" : "xclip"
  private writer = this.wayland ? "wl-copy" : "xclip"
  private published?: string

  private async fetch(type?: string) {
    let args = this.wayland
      ? type
        ? ["--no-newline", "--type", type]
        : ["--list-types"]
      : ["-selection", "clipboard", "-out", "-target", type ?? "TARGETS"]
    try {
      let { stdout } = await execute(this.reader, args, {
        encoding: "buffer",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 5000,
      })
      return stdout
    } catch (error) {
      let failure = error as NodeJS.ErrnoException & { stderr?: Buffer }
      if (failure.code === "ENOENT")
        throw new Error(`Install ${this.wayland ? "wl-clipboard" : "xclip"} to use the Linux clipboard.`)
      if (
        !type &&
        /nothing is copied|no selection|target TARGETS not available/i.test(String(failure.stderr))
      )
        return Buffer.alloc(0)
      throw error
    }
  }

  async read(since?: string): Promise<Snapshot> {
    let types = (await this.fetch()).toString().split(/\r?\n/)
    let type = [files, image, utf8, "UTF8_STRING", "text/plain"].find((t) => types.includes(t))
    if (!type) return { kind: "empty", revision: "empty" }
    let data = await this.fetch(type)
    let id = revision(type, data)
    if (id === since) return { kind: "unchanged", revision: id }
    if (this.published !== id) this.published = undefined
    return { ...decode(type, data), revision: id, origin: this.published }
  }

  async write(content: Publication): Promise<Published> {
    let { type, data } = encode(content, this.wayland)
    let current = await this.read()
    if (content.expectedRevision !== undefined && current.revision !== content.expectedRevision) {
      return { skipped: true, revision: current.revision }
    }
    let args = this.wayland ? ["--type", type] : ["-selection", "clipboard", "-in", "-target", type]
    // Both tools fork a clipboard owner. Do not wait for its inherited output pipes.
    await new Promise<void>((resolve, reject) => {
      let child = spawn(this.writer, args, { stdio: ["pipe", "ignore", "ignore"], timeout: 5000 })
      child.on("error", reject)
      child.stdin.on("error", reject)
      child.on("exit", (code) =>
        code === 0 ? resolve() : reject(new Error(`${this.writer} failed (${code})`)),
      )
      child.stdin.end(data)
    })
    this.published = revision(type, data)
    return { revision: this.published }
  }

  close() {}
}
