import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import os from "node:os"
import pkg from "../package.json" with { type: "json" }

test("both version flags show the package version and host OS without pairing", () => {
  let run = (flag) => execFileSync(process.execPath, ["src/cli.ts", flag], { encoding: "utf8" })
  let output = run("-v")
  assert.equal(run("--version"), output)
  let [version, host] = output.trim().split("\n")
  assert.equal(version, `${pkg.name} v${pkg.version}`)
  assert.match(host, /^Host OS: .+ \(.+\)$/)
  assert.ok(host.endsWith(`(${os.machine()})`))
})
