import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { decode, encode } from "../src/linux.ts"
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
