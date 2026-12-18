import fs from "node:fs"
import { randomUUID } from "node:crypto"
import { Receiver, prepareContent, sendBundle } from "./transfer.ts"

import type { Clipboard, Content, Message, Offer } from "./types.ts"
import type { SecureChannel } from "./secure-channel.ts"

function transferLabel({ kind, entries }: Pick<Offer, "kind" | "entries">) {
  if (kind === "text") return kind
  let names = entries
    .filter((entry) => !entry.path.includes("/"))
    .map((entry) => entry.path.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, "�"))
  return `${kind} (${names.join(", ")})`
}

export class ClipboardSession {
  private channel: SecureChannel
  private clipboard: Clipboard
  private log: (message: string) => void
  private limit?: number
  private receiver: Receiver
  private origin = randomUUID()
  private generation = 0
  private closed = false
  private sending = false
  private pending?: Content
  private timer?: ReturnType<typeof setTimeout>
  private receiveRevision?: string
  revision?: string

  constructor(
    channel: SecureChannel,
    clipboard: Clipboard,
    options: {
      cache: string
      limit?: number
      log?: (message: string) => void
    },
  ) {
    this.channel = channel
    this.clipboard = clipboard
    this.log = options.log ?? console.log
    this.receiver = new Receiver(options.cache, options.limit)
    this.limit = options.limit
    channel.on("message", (message: Message) => {
      channel.pause()
      this.receive(message)
        .then(() => {
          if (!this.closed) channel.resume()
        })
        .catch((error) => channel.fail(error))
    })
    channel.on("close", () => this.close())
    channel.on("ready", () => this.start().catch((error) => channel.fail(error)))
  }
  async start() {
    // Never publish a pre-existing clipboard just because a connection was opened.
    this.revision = (await this.clipboard.read()).revision
    if (this.closed) return
    this.log("Paired. New copies will synchronize. Press Ctrl+C here to stop.")
    let tick = async () => {
      if (this.closed) return
      try {
        await this.poll()
      } catch (error) {
        this.log(`Clipboard: ${error instanceof Error ? error.message : error}`)
      }
      if (!this.closed) this.timer = setTimeout(tick, 300)
    }
    this.timer = setTimeout(tick, 300)
  }
  async poll() {
    let snapshot = await this.clipboard.read(this.revision)
    if (this.closed || snapshot.revision === this.revision) return
    this.revision = snapshot.revision
    if (snapshot.origin || snapshot.kind === "empty" || snapshot.kind === "unchanged") return
    ++this.generation
    this.pending = snapshot as Content
    if (this.sending) return
    this.sending = true
    // Poll independently during the upload so a newer local copy cancels it.
    this.upload()
      .finally(() => {
        this.sending = false
      })
      .catch((error) => this.log(`Transfer: ${error instanceof Error ? error.message : error}`))
  }
  async upload() {
    while (this.pending && !this.closed) {
      let snapshot = this.pending
      this.pending = undefined
      let generation = this.generation
      try {
        let bundle = prepareContent(snapshot, this.limit)
        this.log(`Sending ${transferLabel(bundle)}: ${(bundle.total / 1024 / 1024).toFixed(1)} MiB`)
        await sendBundle(this.channel, bundle, () => this.closed || generation !== this.generation)
      } catch (error) {
        this.log(`Transfer: ${error instanceof Error ? error.message : error}`)
      }
    }
  }
  async receive(message: Message) {
    if (this.closed) return
    if (message.type === "received") {
      this.log(message.accepted ? "Peer clipboard ready." : "Peer kept a newer local clipboard.")
      return
    }
    if (message.type === "offer") {
      this.receiveRevision = (await this.clipboard.read()).revision
      if (this.closed) return
    }
    let result = this.receiver.handle(message)
    if (message.type === "offer") this.log(`Receiving ${transferLabel(message)}…`)
    if (!result) return
    // Do not overwrite something the user copied while a file transfer was running.
    let current = await this.clipboard.read()
    if (this.closed || current.revision !== this.receiveRevision) {
      fs.rmSync(result.directory, { recursive: true, force: true })
      if (!this.closed) this.channel.send({ type: "received", id: result.id, accepted: false })
      return
    }
    try {
      let response = await this.clipboard.write({
        ...result.content,
        origin: this.origin,
        expectedRevision: this.receiveRevision,
      })
      if (response.skipped) {
        fs.rmSync(result.directory, { recursive: true, force: true })
        if (!this.closed) this.channel.send({ type: "received", id: result.id, accepted: false })
        return
      }
      this.revision = response.revision
      if (result.content.kind === "text") fs.rmSync(result.directory, { recursive: true, force: true })
      if (!this.closed) this.channel.send({ type: "received", id: result.id, accepted: true })
      this.log("Clipboard ready—paste normally in your destination application.")
    } catch (error) {
      fs.rmSync(result.directory, { recursive: true, force: true })
      throw error
    }
  }
  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.receiver.abort()
  }
}
