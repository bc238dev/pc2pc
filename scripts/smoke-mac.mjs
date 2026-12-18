import assert from "node:assert/strict"
import net from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { SecureChannel } from "../src/secure-channel.ts"
import { NativeClipboard } from "../src/native.ts"
import { ClipboardSession } from "../src/session.ts"

if (process.platform !== "darwin") throw new Error("This smoke test requires macOS.")
let root = fs.mkdtempSync(path.join(os.tmpdir(), "pc2pc-bridge-native-"))
let left = new NativeClipboard("darwin", { isolated: true })
let right = new NativeClipboard("darwin", { isolated: true })
let server = net.createServer()
let a, b, sa, sb
async function until(fn) {
  let deadline = Date.now() + 5000
  while (!(await fn())) {
    if (Date.now() > deadline) throw new Error("Native integration timed out.")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  let connection = once(server, "connection")
  let client = net.connect(server.address().port, "127.0.0.1")
  let [socket] = await connection
  let key = randomBytes(32)
  a = new SecureChannel(client, key, true)
  b = new SecureChannel(socket, key, false)
  a.on("fault", (error) => console.error(error.message))
  b.on("fault", (error) => console.error(error.message))
  sa = new ClipboardSession(a, left, { cache: path.join(root, "a"), log() {} })
  sb = new ClipboardSession(b, right, { cache: path.join(root, "b"), log() {} })
  await until(() => sa.revision && sb.revision)
  await left.write({ kind: "text", text: "Native clipboard → encrypted TCP → native clipboard 🌍" })
  await until(
    async () => (await right.read()).text === "Native clipboard → encrypted TCP → native clipboard 🌍",
  )
  console.log("PASS: Mac native text through encrypted TCP")
  await right.write({
    kind: "image",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=",
  })
  await until(async () => (await left.read()).imageAvailable === true)
  let imageClipboard = await left.read()
  assert.match(path.basename(imageClipboard.paths[0]), /^mac-screenshot-.*\.png$/)
  assert.equal(fs.existsSync(imageClipboard.paths[0]), true)
  console.log("PASS: Mac native image plus named PNG file through encrypted TCP")
  let folder = path.join(root, "original")
  fs.mkdirSync(path.join(folder, "empty"), { recursive: true })
  fs.writeFileSync(path.join(folder, "hello.txt"), "native file transfer")
  await left.write({ kind: "files", paths: [folder] })
  await until(async () => (await right.read()).kind === "files")
  let snapshot = await right.read()
  assert.notEqual(snapshot.paths[0], folder)
  assert.equal(fs.readFileSync(path.join(snapshot.paths[0], "hello.txt"), "utf8"), "native file transfer")
  assert.equal(fs.statSync(path.join(snapshot.paths[0], "empty")).isDirectory(), true)
  console.log("PASS: Mac native folder references and file bytes through encrypted TCP")
} finally {
  sa?.close()
  sb?.close()
  a?.close()
  b?.close()
  server.close()
  left.close()
  right.close()
  fs.rmSync(root, { recursive: true, force: true })
}
