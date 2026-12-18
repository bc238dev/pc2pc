import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { decode, encode, LinuxClipboard } from "../src/linux.ts"
import { macShortcuts } from "../src/control.ts"
import { linuxInput } from "../src/linux-control.ts"
import { nativeCommand } from "../src/native.ts"

test("Linux control launches with Node and translates Mac copy to evdev Ctrl+C", () => {
  let command = nativeCommand("linux", true)
  assert.equal(command[0], process.execPath)
  assert.equal(command.at(-1), "--linux-control-helper")
  let calls = []
  let send = macShortcuts(linuxInput(3, (...args) => calls.push(args)))
  for (let line of ["move 8 42", "key 91 1", "key 67 1", "key 67 0", "key 91 0", "button 0 1", "release"])
    send(line)
  assert.deepEqual(calls, [
    ["PointerMotionAbsolute", "udd", 3, 8, 42],
    ["KeyboardKeycode", "iu", 29, 1],
    ["KeyboardKeycode", "iu", 46, 1],
    ["KeyboardKeycode", "iu", 46, 0],
    ["KeyboardKeycode", "iu", 29, 0],
    ["PointerButton", "iu", 272, 1],
    ["PointerButton", "iu", 272, 0],
  ])
})

for (let wayland of [true, false]) {
  test(`Linux ${wayland ? "Wayland" : "X11"} clipboard formats`, () => {
    for (let content of [
      { kind: "text", text: "世界\n" },
      { kind: "image", data: "YWJj" },
      { kind: "files", paths: [path.resolve("a #1"), path.resolve("世界")] },
    ]) {
      let { type, data } = encode(content, wayland)
      if (content.kind === "text") assert.equal(type, wayland ? "text/plain;charset=utf-8" : "UTF8_STRING")
      if (content.kind === "files") assert.match(data.toString(), /a%20%231\r\n/)
      assert.deepEqual(decode(type, data), content)
    }
  })
}

test("URI lists ignore comments and reject web links", () => {
  assert.throws(() => decode("text/uri-list", Buffer.from("# heading\r\nhttps://example.com/")))
})

function waylandTools(t, paste) {
  let dir = mkdtempSync(path.join(tmpdir(), "pc2pc-"))
  let env = process.env
  t.after(() => {
    process.env = env
    rmSync(dir, { recursive: true, force: true })
  })
  process.env = { ...env, PATH: dir, WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0" }
  writeFileSync(path.join(dir, "wl-paste"), "#!/bin/sh\n" + paste, { mode: 0o755 })
  return dir
}

test("silent wl-paste failure selects xclip for reads and writes", { skip: process.platform === "win32" }, async (t) => {
  let dir = waylandTools(t, "exit 1")
  writeFileSync(path.join(dir, "xclip"), `#!/bin/sh
case "$3:$5" in
  -out:TARGETS) echo UTF8_STRING ;;
  -out:UTF8_STRING) echo hello ;;
  -in:UTF8_STRING) /bin/cat > "$PATH/result" ;;
  *) exit 2 ;;
esac`, { mode: 0o755 })
  let warn = t.mock.method(console, "warn", () => {})
  let clipboard = new LinuxClipboard()
  assert.equal((await clipboard.read()).text, "hello\n")
  await clipboard.write({ kind: "text", text: "world" })
  assert.equal(readFileSync(path.join(dir, "result"), "utf8"), "world")
  assert.equal(warn.mock.callCount(), 1)
  assert.match(warn.mock.calls[0].arguments[0], /exit code 1.*Using xclip/)
})

test("empty Wayland clipboard stays on Wayland after a later failure", { skip: process.platform === "win32" }, async (t) => {
  let dir = waylandTools(t, "echo 'Nothing is copied' >&2; exit 1")
  let clipboard = new LinuxClipboard()
  assert.equal((await clipboard.read()).kind, "empty")
  writeFileSync(path.join(dir, "wl-paste"), "#!/bin/sh\nexit 1")
  await assert.rejects(clipboard.read(), /wl-paste --list-types failed \(exit code 1\)$/)
})
