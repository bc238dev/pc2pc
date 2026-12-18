import { scryptSync } from "node:crypto"
import { createInterface } from "node:readline"
import { Writable } from "node:stream"
import { keyStore } from "./key-store.ts"

export function passphraseKey(passphrase: string) {
  let length = typeof passphrase === "string" ? Array.from(passphrase).length : 0
  if (length < 5 || length > 12 || !passphrase.trim()) {
    throw new RangeError("Passphrase must contain 5–12 characters and cannot be only whitespace.")
  }
  // Both peers derive the same key. The transport adds fresh per-session salts.
  // This slows guesses, but short phrases are still weaker than random keys.
  return scryptSync(passphrase, "pc2pc-bridge/passphrase/v1", 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  })
}

function promptPassphrase(): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("Run in a terminal to pair, or use PC2PC_PASSPHRASE.")
  return new Promise((resolve, reject) => {
    let input = createInterface({
      input: process.stdin,
      output: new Writable({
        write(_chunk, _encoding, done) {
          done()
        },
      }),
      terminal: true,
      historySize: 0,
    })
    input.once("SIGINT", () => input.close())
    let answered = false
    input.once("close", () => {
      process.stderr.write("\n")
      if (!answered) reject(new Error("Pairing cancelled."))
    })
    input.once("line", (phrase) => {
      answered = true
      resolve(phrase)
      input.close()
    })
    process.stderr.write("Shared passphrase (5–12 characters, hidden): ")
  })
}

export async function pairingCredentials(
  options: { passphrase?: string; reset?: boolean },
  store = keyStore,
  prompt = promptPassphrase,
): Promise<{ key: Buffer; onPaired?: () => Promise<void> }> {
  if (options.passphrase !== undefined) {
    if (options.reset) throw new Error("Use --reset without PC2PC_PASSPHRASE.")
    return { key: passphraseKey(options.passphrase) }
  }

  let canSave = true
  if (!options.reset) {
    try {
      let key = await store.load()
      if (key) return { key }
    } catch {
      canSave = false
      console.error("Cannot read the saved key. Pairing for this session only.")
    }
  }

  let key: Buffer
  while (true) {
    let phrase = await prompt()
    try {
      key = passphraseKey(phrase)
      break
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      console.error(error.message)
    }
  }
  if (!canSave) return { key }
  return {
    key,
    async onPaired() {
      try {
        await store.save(key)
        console.log("Pairing key saved.")
      } catch {
        console.error("Could not save the pairing key. Use --reset next time.")
      }
    },
  }
}
