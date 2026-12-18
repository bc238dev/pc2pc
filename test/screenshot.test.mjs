import test from "node:test"
import assert from "node:assert/strict"
import { screenshotName, prepareContent } from "../src/transfer.ts"
test("screenshot names use source platform and portable local timestamp", () => {
  let date = new Date(2026, 9, 5, 14, 32, 8, 123)
  assert.equal(screenshotName("darwin", date), "mac-screenshot-2026-10-05_14-32-08-123.png")
  assert.equal(screenshotName("win32", date), "pc-screenshot-2026-10-05_14-32-08-123.png")
  let bundle = prepareContent({ kind: "image", data: "YWJj" }, undefined, { platform: "win32", date })
  assert.equal(bundle.entries[0].path, screenshotName("win32", date))
})
