import { createInterface } from "node:readline"
import { once } from "node:events"
import { openPortal } from "./linux-portal.ts"

// Windows virtual keys on the wire to Linux evdev codes, physical US layout.
let keys: Record<number, number> = {
  8: 14, 9: 15, 13: 28, 16: 42, 17: 29, 18: 56, 32: 57, 33: 104, 34: 109,
  35: 107, 36: 102, 37: 105, 38: 103, 39: 106, 40: 108, 46: 111, 91: 125,
  106: 55, 107: 78, 109: 74, 110: 83, 111: 98, 122: 87, 123: 88,
  186: 39, 187: 13, 188: 51, 189: 12, 190: 52, 191: 53, 192: 41,
  219: 26, 220: 43, 221: 27, 222: 40,
}
for (let [first, row] of [[2, "1234567890"], [16, "QWERTYUIOP"], [30, "ASDFGHJKL"], [44, "ZXCVBNM"]] as const)
  for (let n = 0; n < row.length; n++) keys[row.charCodeAt(n)] = first + n
for (let [n, code] of [82, 79, 80, 81, 75, 76, 77, 71, 72, 73].entries()) keys[96 + n] = code
for (let n = 0; n < 10; n++) keys[112 + n] = 59 + n

type Notify = (method: string, signature: string, ...values: number[]) => void

export function linuxInput(stream: number, notify: Notify) {
  let held = new Map<number, string>()
  return (line: string) => {
    if (line === "release") {
      for (let [code, method] of held) notify(method, "iu", code, 0)
      held.clear()
      return
    }
    let [event, first, second] = line.split(" ")
    let a = Number(first), b = Number(second)
    if (event === "move") return notify("PointerMotionAbsolute", "udd", stream, a, b)
    if (event === "scroll") return notify("PointerAxis", "dd", a / 10, -b / 10)
    let method = event === "key" ? "KeyboardKeycode" : "PointerButton"
    let code = event === "key" ? keys[a] : 272 + a
    if (!code || (!b && !held.has(code))) return
    notify(method, "iu", code, b)
    if (b) held.set(code, method)
    else held.delete(code)
  }
}

export async function runLinuxControl() {
  let portal = await openPortal()
  let input = createInterface({ input: process.stdin })
  let stopped = Promise.race([once(input, "close").then(() => undefined), portal.closed])
  let apply: ReturnType<typeof linuxInput> | undefined
  try {
    let screen = await Promise.race([portal.start(), stopped])
    if (!screen) return
    apply = linuxInput(screen.stream, portal.notify)
    let failure = new Promise<never>((_, reject) => {
      input.on("line", (line) => {
        try { apply!(line) } catch (error) { reject(error) }
      })
    })
    console.log(`screen ${screen.width} ${screen.height}`)
    await Promise.race([stopped, failure])
  } finally {
    input.close()
    try { apply?.("release") } finally { portal.close() }
  }
}
