// Keep a single session-bus connection for the lifetime of the portal grant.
// Only the isolated Linux input helper loads GIO or Node's experimental FFI.
export async function openPortal(library = "libgio-2.0.so.0") {
  let ffi = await import("node:ffi")
  let p = "pointer" as const, s = "string" as const, i = "i32" as const, u = "u32" as const
  let size = process.arch === "ia32" || process.arch === "arm" ? u : "u64" as const
  let { lib, functions: g } = ffi.dlopen(library, {
    g_bus_get_sync: { return: p, arguments: [i, p, p] },
    g_dbus_connection_call_sync: { return: p, arguments: [p, s, s, s, s, p, p, i, i, p, p] },
    g_dbus_connection_signal_subscribe: { return: u, arguments: [p, s, p, p, p, p, i, p, p, p] },
    g_dbus_connection_signal_unsubscribe: { arguments: [p, u] },
    g_main_context_iteration: { return: i, arguments: [p, i] },
    g_object_unref: { arguments: [p] },
    g_variant_parse: { return: p, arguments: [s, s, p, p, p] },
    g_variant_unref: { arguments: [p] },
    g_variant_get_type_string: { return: p, arguments: [p] },
    g_variant_get_string: { return: p, arguments: [p, p] },
    g_variant_get_uint32: { return: u, arguments: [p] },
    g_variant_get_int32: { return: i, arguments: [p] },
    g_variant_n_children: { return: size, arguments: [p] },
    g_variant_get_child_value: { return: p, arguments: [p, size] },
  })
  let bus = g.g_bus_get_sync(2, null, null) // G_BUS_TYPE_SESSION
  if (!bus) throw new Error("Cannot connect to the Linux desktop session bus.")
  let name = "org.freedesktop.portal.Desktop"
  let desktop = "/org/freedesktop/portal/desktop"
  let remote = "org.freedesktop.portal.RemoteDesktop"

  // Unpack only the types used by portal responses. Extra metadata is optional.
  function unpack(value: bigint): any {
    let type = ffi.toString(g.g_variant_get_type_string(value))!
    switch (type[0]) {
      case "s": case "o": return ffi.toString(g.g_variant_get_string(value, null))
      case "u": return g.g_variant_get_uint32(value)
      case "i": return g.g_variant_get_int32(value)
      case "v": case "(": case "a": case "{": {
        let values = []
        let count = Number(g.g_variant_n_children(value))
        for (let n = 0; n < count; n++) {
          let child = g.g_variant_get_child_value(value, size === u ? n : BigInt(n))
          try { values.push(unpack(child)) } finally { g.g_variant_unref(child) }
        }
        if (type === "a{sv}") return Object.fromEntries(values)
        return type === "v" ? values[0] : values
      }
    }
  }

  function call(iface: string, method: string, signature: string, text: string, path = desktop) {
    let args = g.g_variant_parse(signature, text, null, null, null)
    if (!args) throw new Error(`Invalid portal arguments for ${method}.`)
    let reply = g.g_dbus_connection_call_sync(bus, name, path, iface, method, args, null, 0, 5000, null, null)
    g.g_variant_unref(args)
    if (!reply) throw new Error(`Desktop portal failed to handle ${method}. Check remote desktop support.`)
    try { return unpack(reply) } finally { g.g_variant_unref(reply) }
  }

  let session = ""
  let pending: { path: string; resolve: (value: any) => void; reject: (error: Error) => void } | undefined
  let onClosed: () => void
  let closed = new Promise<void>((resolve) => { onClosed = resolve })
  let callback = lib.registerCallback({ arguments: [p, p, p, p, p, p, p] },
    (_bus, _sender, path, _iface, member, params) => {
      let signal = ffi.toString(member as bigint)
      let object = ffi.toString(path as bigint)
      if (signal === "Closed" && object === session) onClosed()
      if (signal !== "Response" || !pending || pending.path !== object) return
      try {
        let [status, result] = unpack(params as bigint)
        if (status) throw new Error("Linux remote control was cancelled or denied.")
        pending.resolve(result)
      } catch (error) {
        pending.reject(error as Error)
      }
      pending = undefined
    })
  let id = g.g_dbus_connection_signal_subscribe(bus, name, null, null, null, null, 0, callback, null, null)
  // GIO dispatches signals on this thread when we iterate its main context.
  let timer = setInterval(() => { while (g.g_main_context_iteration(null, 0)) {} }, 25)

  function request(method: string, signature: string, args: string, options = "") {
    let iface = method === "SelectSources" ? "org.freedesktop.portal.ScreenCast" : remote
    let params = `(${args}{'handle_token': <'pc2pc${method}'>${options}}${signature ? "" : ","})`
    let [path] = call(iface, method, `(${signature}a{sv})`, params)
    return new Promise<any>((resolve, reject) => { pending = { path, resolve, reject } })
  }

  return {
    closed,
    async start() {
      let result = await request("CreateSession", "", "", ", 'session_handle_token': <'pc2pc'>")
      if (!/^\/[a-zA-Z0-9_/]+$/.test(result.session_handle)) throw new Error("Invalid desktop session.")
      session = result.session_handle
      await request("SelectDevices", "o", `'${session}',`, ", 'types': <uint32 3>")
      await request("SelectSources", "o", `'${session}',`, ", 'types': <uint32 1>")
      let { devices, streams } = await request("Start", "os", `'${session}', '',`)
      if ((devices & 3) !== 3 || !streams?.length)
        throw new Error("Allow keyboard and pointer access and select a monitor for pc2pc.")
      let [stream, props] = streams[0]
      let dimensions = props.logical_size ?? props.size
      if (!dimensions) throw new Error("The desktop portal did not report the monitor size.")
      return { stream, width: dimensions[0], height: dimensions[1] }
    },
    notify(method: string, signature: string, ...values: number[]) {
      call(remote, "Notify" + method, `(oa{sv}${signature})`, `('${session}', {}, ${values.join(",")})`)
    },
    close() {
      clearInterval(timer)
      g.g_dbus_connection_signal_unsubscribe(bus, id)
      lib.unregisterCallback(callback)
      try {
        if (session) call("org.freedesktop.portal.Session", "Close", "()", "()", session)
      } finally {
        g.g_object_unref(bus)
      }
    },
  }
}
