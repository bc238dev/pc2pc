import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { decode, encode } from "../src/linux.ts"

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
