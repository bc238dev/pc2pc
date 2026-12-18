import fs from "node:fs"
import path from "node:path"
import { randomUUID, createHash } from "node:crypto"

import type { Content, Entry, Offer, Transfer } from "./types.ts"
import type { SecureChannel } from "./secure-channel.ts"

type Source = Entry &
  (
    | {
        source: string
        data?: never
      }
    | {
        data: Buffer
        source?: never
      }
  )
type Bundle = {
  kind: Content["kind"]
  entries: Source[]
  total: number
}
type Incoming = Offer & {
  directory: string
  index: number
  offset: number
  fd?: number
  hash?: import("node:crypto").Hash
}

export const CHUNK = 192 * 1024
export const MAX_ENTRIES = 10000
export const DEFAULT_LIMIT = 512 * 1024 * 1024
export function safeRelative(name: string) {
  if (typeof name !== "string" || !name || name.length > 1000) throw new Error("Invalid file path.")
  let parts = name.split("/")
  for (let part of parts) {
    if (
      !part ||
      part === "." ||
      part === ".." ||
      /[\\\x00-\x1f<>:"|?*]/.test(part) ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
      throw new Error(`Filename is not portable: ${name}`)
  }
  return parts
}
export function prepareFiles(paths: string[], limit = DEFAULT_LIMIT): Bundle {
  if (!Array.isArray(paths) || !paths.length) throw new Error("No copied files.")
  let entries: Source[] = [],
    seen = new Set<string>()
  let total = 0
  function visit(source: string, relative: string) {
    safeRelative(relative)
    let normalized = relative.normalize("NFC").toLowerCase()
    if (seen.has(normalized)) throw new Error(`Conflicting filename: ${relative}`)
    seen.add(normalized)
    let stat = fs.lstatSync(source)
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
      throw new Error(`Unsupported special file or symlink: ${relative}`)
    let entry: Source = {
      path: relative,
      kind: stat.isDirectory() ? "directory" : "file",
      size: stat.isFile() ? stat.size : 0,
      source,
    }
    total += entry.size
    if (total > limit || entries.length >= MAX_ENTRIES)
      throw new Error("Copied selection exceeds transfer limit.")
    entries.push(entry)
    if (stat.isDirectory())
      for (let name of fs.readdirSync(source).sort()) visit(path.join(source, name), `${relative}/${name}`)
  }
  for (let source of paths) visit(path.resolve(source), path.basename(source))
  return { kind: "files", entries, total }
}
export function screenshotName(platform = process.platform, date = new Date()) {
  let prefix = platform === "darwin" ? "mac" : "pc"
  let pad = (value: number, width = 2) => String(value).padStart(width, "0")
  let day = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  let time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
  let stamp = `${day}_${time}`
  return `${prefix}-screenshot-${stamp}.png`
}
export function prepareContent(
  snapshot: Content,
  limit = DEFAULT_LIMIT,
  options: {
    platform?: NodeJS.Platform
    date?: Date
  } = {},
): Bundle {
  if (snapshot.kind === "files") return prepareFiles(snapshot.paths, limit)
  if (snapshot.kind === "text") {
    let data = Buffer.from(snapshot.text, "utf8")
    if (data.length > limit) throw new Error("Clipboard exceeds transfer limit.")
    if (data.length > 16 * 1024 * 1024) throw new Error("Text clipboard exceeds 16 MiB.")
    return {
      kind: "text",
      entries: [{ path: "text.txt", kind: "file", size: data.length, data }],
      total: data.length,
    }
  }
  if (snapshot.kind === "image") {
    let data = Buffer.from(snapshot.data, "base64")
    if (data.length > limit) throw new Error("Clipboard exceeds transfer limit.")
    if (data.length > 32 * 1024 * 1024) throw new Error("Image clipboard exceeds 32 MiB.")
    return {
      kind: "image",
      entries: [
        { path: screenshotName(options.platform, options.date), kind: "file", size: data.length, data },
      ],
      total: data.length,
    }
  }
  throw new Error("Unsupported clipboard content.")
}
export async function sendBundle(channel: SecureChannel, bundle: Bundle, cancelled = () => false) {
  let id = randomUUID()
  let check = () => {
    if (cancelled()) throw new Error("Clipboard changed; transfer cancelled.")
  }
  check()
  await channel.sendAsync({
    type: "offer",
    id,
    kind: bundle.kind,
    entries: bundle.entries.map(({ path, kind, size }) => ({ path, kind, size })),
  })
  try {
    for (let index = 0; index < bundle.entries.length; index++) {
      let entry = bundle.entries[index]
      if (entry.kind === "directory") continue
      let hash = createHash("sha256")
      let offset = 0,
        fd
      try {
        if (!entry.data) {
          fd = fs.openSync(entry.source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
          if (!fs.fstatSync(fd).isFile()) throw new Error("Source is no longer a regular file.")
        }
        while (offset < entry.size) {
          check()
          let size = Math.min(CHUNK, entry.size - offset)
          let data = entry.data ? entry.data.subarray(offset, offset + size) : Buffer.alloc(size)
          if (fd !== undefined && fs.readSync(fd, data, 0, size, offset) !== size)
            throw new Error("Source changed during transfer.")
          hash.update(data)
          await channel.sendAsync({ type: "chunk", id, index, offset, data: data.toString("base64") })
          offset += size
        }
        check()
        await channel.sendAsync({ type: "file-end", id, index, sha256: hash.digest("hex") })
      } finally {
        if (fd !== undefined) fs.closeSync(fd)
      }
    }
    check()
    await channel.sendAsync({ type: "commit", id })
  } catch (error) {
    if (!channel.socket?.destroyed) channel.send({ type: "abort", id })
    throw error
  }
  return id
}

// All writes stay under an exclusive, randomly named staging directory.
// Each file is opened exclusively and verified before anything reaches the clipboard.
export class Receiver {
  private active?: Incoming
  private root: string
  private limit: number

  constructor(root: string, limit = DEFAULT_LIMIT) {
    this.root = root
    this.limit = limit
    fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  }
  abort() {
    if (!this.active) return
    if (this.active.fd !== undefined) fs.closeSync(this.active.fd)
    fs.rmSync(this.active.directory, { recursive: true, force: true })
    this.active = undefined
  }
  handle(message: Transfer) {
    if (message.type === "offer") {
      if (
        !/^[a-f0-9-]{36}$/.test(message.id) ||
        !["text", "image", "files"].includes(message.kind) ||
        !Array.isArray(message.entries) ||
        !message.entries.length ||
        message.entries.length > MAX_ENTRIES
      )
        throw new Error("Invalid transfer manifest.")
      let total = 0
      let seen = new Map()
      for (let entry of message.entries) {
        let parts = safeRelative(entry.path)
        let folded = entry.path.normalize("NFC").toLowerCase()
        if (
          seen.has(folded) ||
          !["file", "directory"].includes(entry.kind) ||
          !Number.isSafeInteger(entry.size) ||
          entry.size < 0 ||
          (entry.kind === "directory" && entry.size !== 0)
        )
          throw new Error("Invalid manifest entry.")
        if (
          parts.length > 1 &&
          seen.get(parts.slice(0, -1).join("/").normalize("NFC").toLowerCase()) !== "directory"
        )
          throw new Error("Missing parent directory.")
        seen.set(folded, entry.kind)
        total += entry.size
        if (total > this.limit) throw new Error("Incoming transfer exceeds size limit.")
      }
      if (
        message.kind !== "files" &&
        (message.entries.length !== 1 ||
          message.entries[0].kind !== "file" ||
          total > (message.kind === "image" ? 32 : 16) * 1024 * 1024)
      )
        throw new Error("Invalid clipboard payload.")
      if (message.kind === "image" && !message.entries[0].path.endsWith(".png"))
        throw new Error("Expected PNG filename.")
      this.abort()
      let directory = fs.mkdtempSync(path.join(this.root, "incoming-"))
      this.active = {
        type: "offer",
        id: message.id,
        kind: message.kind,
        entries: message.entries,
        directory,
        index: 0,
        offset: 0,
      }
      this.advance()
      return
    }
    let active = this.active
    if (!active || message.id !== active.id) throw new Error("Unknown clipboard transfer.")
    if (message.type === "abort") {
      this.abort()
      return
    }
    if (message.type === "chunk") {
      let entry = active.entries[active.index]
      if (
        !entry ||
        message.index !== active.index ||
        message.offset !== active.offset ||
        typeof message.data !== "string" ||
        message.data.length > (CHUNK * 4) / 3
      )
        throw new Error("Invalid transfer chunk.")
      let data = Buffer.from(message.data, "base64")
      if (!data.length || data.length > CHUNK || active.offset + data.length > entry.size)
        throw new Error("Chunk exceeds declared size.")
      let written = 0
      while (written < data.length) written += fs.writeSync(active.fd!, data, written, data.length - written)
      active.hash!.update(data)
      active.offset += data.length
    } else if (message.type === "file-end") {
      let entry = active.entries[active.index]
      if (
        !entry ||
        message.index !== active.index ||
        active.offset !== entry.size ||
        active.hash!.digest("hex") !== message.sha256
      )
        throw new Error("File integrity check failed.")
      fs.closeSync(active.fd!)
      active.fd = undefined
      active.index++
      active.offset = 0
      this.advance()
    } else if (message.type === "commit") {
      if (active.index !== active.entries.length) throw new Error("Incomplete clipboard transfer.")
      this.active = undefined
      let roots = active.entries
        .filter((entry) => !entry.path.includes("/"))
        .map((entry) => path.join(active.directory, entry.path))
      let content: Content
      if (active.kind === "files") content = { kind: "files", paths: roots }
      else {
        let data = fs.readFileSync(roots[0])
        content =
          active.kind === "image"
            ? { kind: "image", data: data.toString("base64"), paths: roots }
            : { kind: "text", text: data.toString("utf8") }
      }
      return { id: active.id, directory: active.directory, content }
    } else throw new Error("Unexpected protocol message.")
  }
  advance() {
    let active = this.active!
    while (active.index < active.entries.length) {
      let entry = active.entries[active.index]
      let target = path.join(active.directory, ...safeRelative(entry.path))
      if (entry.kind === "directory") {
        fs.mkdirSync(target, { mode: 0o700 })
        active.index++
      } else {
        active.fd = fs.openSync(target, "wx", 0o600)
        active.hash = createHash("sha256")
        return
      }
    }
  }
}
