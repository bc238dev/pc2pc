import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { pairingCredentials, passphraseKey } from "../src/credentials.ts"

test("same phrase derives matching keys, different phrase does not", () => {
  let key = passphraseKey("abc def 1234")
  assert.equal(key.length, 32)
  assert.deepEqual(passphraseKey("abc def 1234"), key)
  assert.notDeepEqual(passphraseKey("ABC def 1234"), key)
})
test("passphrase validates 5–12 characters including Unicode", () => {
  for (let value of ["", "abcd", "     ", "😀abc", "1234567890123", undefined])
    assert.throws(() => passphraseKey(value), /5–12/)
  assert.equal(passphraseKey("😀abcd").length, 32)
  assert.equal(passphraseKey("猫犬鳥".repeat(4)).length, 32)
})
test("CLI defaults to listen and rejects short phrases before starting a native helper", () => {
  let result = spawnSync(process.execPath, ["src/cli.ts"], {
    env: { ...process.env, PC2PC_PASSPHRASE: "ab" },
    encoding: "utf8",
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /5–12/)
  assert.doesNotMatch(result.stderr, /helper/)
})

test("first pairing saves only the derived key after authentication and reuses it", async () => {
  let saved
  let store = {
    async load() {
      return saved
    },
    async save(key) {
      saved = key
    },
  }
  let phrase = "two peers"
  let first = await pairingCredentials({}, store, async () => phrase)
  assert.equal(saved, undefined)
  await first.onPaired()
  assert.deepEqual(saved, passphraseKey(phrase))
  let next = await pairingCredentials({}, store, async () => assert.fail("prompted again"))
  assert.deepEqual(next.key, saved)
  assert.equal(next.onPaired, undefined)

  let reset = await pairingCredentials({ reset: true }, store, async () => "replacement")
  assert.deepEqual(saved, first.key)
  await reset.onPaired()
  assert.deepEqual(saved, reset.key)
  assert.notDeepEqual(saved, first.key)
})

test("explicit credentials skip storage and prompting", async () => {
  let unused = async () => assert.fail("unexpected credential access")
  let store = { load: unused, save: unused }
  let passphrase = "temporary"
  let result = await pairingCredentials({ passphrase }, store, unused)
  assert.deepEqual(result, { key: passphraseKey(passphrase) })
  await assert.rejects(pairingCredentials({ reset: true, passphrase }, store, unused), /--reset/)
})

test("unreadable storage allows one session without overwriting the saved key", async () => {
  let store = {
    async load() {
      throw new Error("locked")
    },
    async save() {
      assert.fail("overwrote locked key")
    },
  }
  let answers = ["tiny", "valid phrase"]
  let result = await pairingCredentials({}, store, async () => answers.shift())
  assert.deepEqual(result, { key: passphraseKey("valid phrase") })
})

test("a noninteractive reset fails without reading a passphrase from a pipe", () => {
  let env = { ...process.env }
  delete env.PC2PC_PASSPHRASE
  let result = spawnSync(process.execPath, ["src/cli.ts", "listen", "--reset"], {
    env,
    input: "never echo this",
    encoding: "utf8",
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /terminal/)
  assert.doesNotMatch(result.stderr, /never echo/)
})
