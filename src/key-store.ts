import { execFile } from "node:child_process"
import { nativeCommand } from "./native.ts"
import { parseKey } from "./secure-channel.ts"

function runStore(key?: Buffer): Promise<string> {
  let linux = process.platform === "linux"
  let [command, ...args] = linux ? ["secret-tool"] : nativeCommand()
  if (linux) {
    if (key) args.push("store", "--label=pc2pc-bridge pairing key")
    else args.push("lookup")
    args.push("application", "pc2pc-bridge", "account", "pairing-key")
  } else args.push(key ? "save-key" : "load-key")

  return new Promise((resolve, reject) => {
    let child = execFile(command, args, { windowsHide: true }, (error, stdout, stderr) => {
      // secret-tool exits 1 with no diagnostic when there is no matching item.
      if (linux && !key && error?.code === 1 && !stderr && !stdout) return resolve("")
      if (error) reject(error)
      else resolve(stdout.trim())
    })
    child.stdin?.on("error", reject)
    child.stdin?.end(key?.toString("hex"))
  })
}

export let keyStore = {
  async load() {
    let saved = await runStore()
    return saved ? parseKey(saved) : undefined
  },
  async save(key: Buffer) {
    await runStore(key)
  },
}
