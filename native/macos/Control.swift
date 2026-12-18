import AppKit

// Depth increases away from the shared edge. Offset runs along that edge.
struct Crossing {
    let edge: String
    let width: Int
    let height: Int
    var id = 0
    var name = ""
    var section = 0
    var count = 1
    var depth = 0
    var offset = 0
    var horizontal: Bool { edge == "right" || edge == "left" }
    var forward: Bool { edge == "right" || edge == "bottom" }
    var length: Int { (horizontal ? height : width) - 1 }
    var extent: Int { (horizontal ? width : height) - 1 }

    func outward(_ dx: Int, _ dy: Int) -> Int {
        (horizontal ? dx : dy) * (forward ? 1 : -1)
    }
    mutating func enter(_ point: CGPoint, _ bounds: CGRect, _ dx: Int, _ dy: Int) -> Bool {
        let p = horizontal ? point.x : point.y
        let start = horizontal ? bounds.minX : bounds.minY
        let end = horizontal ? bounds.maxX : bounds.maxY
        guard outward(dx, dy) > 0, forward ? p >= end - 1 : p <= start,
              bounds.insetBy(dx: -1, dy: -1).contains(point) else { return false }
        let ratio = horizontal ? (point.y - bounds.minY) / bounds.height : (point.x - bounds.minX) / bounds.width
        let scaled = max(0, min(1, ratio)) * CGFloat(count)
        guard min(count - 1, Int(scaled)) == section else { return false }
        offset = min(length, max(0, Int((scaled - CGFloat(section)) * CGFloat(length))))
        depth = min(3, extent)
        return true
    }
    mutating func move(_ dx: Int, _ dy: Int) -> Bool {
        depth = min(extent, depth + outward(dx, dy))
        offset = min(length, max(0, offset + (horizontal ? dy : dx)))
        return depth >= 0
    }
    var position: String {
        let p = forward ? depth : extent - depth
        return horizontal ? "move \(p) \(offset)" : "move \(offset) \(p)"
    }
    func restore(_ bounds: CGRect) -> CGPoint {
        let ratio = (CGFloat(section) + CGFloat(offset) / CGFloat(max(1, length))) / CGFloat(count)
        if horizontal {
            return CGPoint(x: forward ? bounds.maxX - 12 : bounds.minX + 12,
                           y: bounds.minY + ratio * (bounds.height - 1))
        }
        return CGPoint(x: bounds.minX + ratio * (bounds.width - 1),
                       y: forward ? bounds.maxY - 12 : bounds.minY + 12)
    }
}

// Mac hardware codes to Windows virtual keys, using physical US key positions.
let keys: [Int64: Int] = [
    0:65,1:83,2:68,3:70,4:72,5:71,6:90,7:88,8:67,9:86,11:66,12:81,13:87,14:69,15:82,
    16:89,17:84,18:49,19:50,20:51,21:52,22:54,23:53,24:187,25:57,26:55,27:189,28:56,
    29:48,30:221,31:79,32:85,33:219,34:73,35:80,36:13,37:76,38:74,39:222,40:75,41:186,
    42:220,43:188,44:191,45:78,46:77,47:190,48:9,49:32,50:192,51:8,65:110,67:106,
    69:107,75:111,76:13,78:109,82:96,83:97,84:98,85:99,86:100,87:101,88:102,89:103,
    91:104,92:105,96:116,97:117,98:118,99:114,100:119,101:120,103:122,109:121,111:123,
    115:36,116:33,117:46,118:115,119:35,120:113,121:34,122:112,123:37,124:39,125:40,126:38
]
let modifiers: [(CGEventFlags, Int)] = [(.maskShift,16),(.maskControl,17),(.maskAlternate,18),(.maskCommand,91)]
// Prefer Return (36) over keypad Enter (76) for VK_RETURN.
let macKeys = Dictionary(keys.map { ($0.value, CGKeyCode($0.key)) }, uniquingKeysWith: min)

func output(_ id: Int, _ line: String) {
    print("\(id) \(line)")
    fflush(stdout)
}

final class Controller {
    var screens = [Crossing]()
    var crossing: Crossing!
    var parkedCursor: CGPoint?
    var held = Set<Int>()
    var tap: CFMachPort?
    func send(_ line: String) { output(crossing.id, line) }

    func configure(_ line: String) {
        let args = line.split(separator: " ")
        guard args.count >= 2, let id = Int(args[1]) else { return }
        if args[0] == "remove" {
            if crossing?.id == id { leave() }
            screens.removeAll { $0.id == id }
        } else if args[0] == "add", args.count == 6,
                  let w = Int(args[4]), let h = Int(args[5]), w > 0, h > 0 {
            screens.append(Crossing(edge: String(args[2]), width: w, height: h, id: id, name: String(args[3])))
            screens.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            output(id, "ready")
        } else { return }
        for edge in ["left", "right", "top", "bottom"] {
            let indices = screens.indices.filter { screens[$0].edge == edge }
            for (section, index) in indices.enumerated() {
                screens[index].section = section
                screens[index].count = indices.count
            }
        }
    }

    func target(_ point: CGPoint, _ bounds: CGRect, _ dx: Int, _ dy: Int) -> Crossing? {
        for var screen in screens where screen.enter(point, bounds, dx, dy) { return screen }
        return nil
    }

    func leave() {
        guard parkedCursor != nil else { return }
        parkedCursor = nil
        held.removeAll()
        CGWarpMouseCursorPosition(crossing.restore(CGDisplayBounds(CGMainDisplayID())))
        CGAssociateMouseAndMouseCursorPosition(1)
        CGDisplayShowCursor(CGMainDisplayID())
        send("release")
        crossing = nil
    }
    func handle(_ type: CGEventType, _ event: CGEvent) -> Unmanaged<CGEvent>? {
        let original = Unmanaged.passUnretained(event)
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            leave()
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return original
        }
        let dx = Int(event.getIntegerValueField(.mouseEventDeltaX))
        let dy = Int(event.getIntegerValueField(.mouseEventDeltaY))
        guard let parkedCursor else {
            guard type == .mouseMoved, modifiers.allSatisfy({ !event.flags.contains($0.0) }),
                  let screen = target(event.location, CGDisplayBounds(CGMainDisplayID()), dx, dy) else { return original }
            crossing = screen
            self.parkedCursor = event.location
            // Keep receiving relative movement without moving the Mac cursor.
            CGAssociateMouseAndMouseCursorPosition(0)
            CGDisplayHideCursor(CGMainDisplayID())
            send(crossing.position)
            return nil
        }
        switch type {
        case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            guard crossing.move(dx, dy) else { leave(); return nil }
            // Background helpers can lose cursor disassociation.
            if event.location != parkedCursor { CGWarpMouseCursorPosition(parkedCursor) }
            send(crossing.position)
        case .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp:
            let button = event.getIntegerValueField(.mouseEventButtonNumber)
            let down = type == .leftMouseDown || type == .rightMouseDown || type == .otherMouseDown
            if (0...2).contains(button) { send("button \(button) \(down ? 1 : 0)") }
        case .scrollWheel:
            let scale: Int64 = event.getIntegerValueField(.scrollWheelEventIsContinuous) == 0 ? 120 : 10
            let x = event.getIntegerValueField(scale == 120 ? .scrollWheelEventDeltaAxis2 : .scrollWheelEventPointDeltaAxis2)
            let y = event.getIntegerValueField(scale == 120 ? .scrollWheelEventDeltaAxis1 : .scrollWheelEventPointDeltaAxis1)
            send("scroll \(-x * scale) \(y * scale)")
        case .flagsChanged:
            for (flag, key) in modifiers {
                let down = event.flags.contains(flag)
                if down == held.contains(key) { continue }
                if down { held.insert(key) } else { held.remove(key) }
                send("key \(key) \(down ? 1 : 0)")
            }
        case .keyDown, .keyUp:
            let code = event.getIntegerValueField(.keyboardEventKeycode)
            if code == 53 { leave() }
            else if let key = keys[code] { send("key \(key) \(type == .keyDown ? 1 : 0)") }
        default: return original
        }
        return nil
    }
}

final class MouseReceiver {
    let bounds: CGRect
    var point: CGPoint
    var held = Set<Int>()
    var heldKeys = Set<Int>()
    var flags = CGEventFlags()
    // PC Ctrl → Command, Windows → Control, Alt → Option.
    let modifierKeys: [Int: (CGKeyCode, CGEventFlags)] = [
        16: (56, .maskShift), 17: (55, .maskCommand), 18: (58, .maskAlternate), 91: (59, .maskControl)
    ]
    var lastClick: (button: Int, point: CGPoint, time: TimeInterval)?
    var clicks = 0
    let post: (CGEvent) -> Void

    init(_ bounds: CGRect, post: @escaping (CGEvent) -> Void) {
        self.bounds = bounds
        self.point = bounds.origin
        self.post = post
    }

    func mouse(_ type: CGEventType, _ button: Int) {
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point,
                                  mouseButton: [.left, .right, .center][button]) else { return }
        event.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        event.flags.formUnion(flags)
        post(event)
    }

    func button(_ index: Int, _ down: Bool) {
        if down {
            guard held.insert(index).inserted else { return }
            let now = ProcessInfo.processInfo.systemUptime
            if let last = lastClick, last.button == index, now - last.time <= NSEvent.doubleClickInterval,
               abs(point.x - last.point.x) <= 4, abs(point.y - last.point.y) <= 4 {
                clicks += 1
            } else { clicks = 1 }
            lastClick = (index, point, now)
            mouse([.leftMouseDown, .rightMouseDown, .otherMouseDown][index], index)
        } else if held.remove(index) != nil {
            mouse([.leftMouseUp, .rightMouseUp, .otherMouseUp][index], index)
        }
    }

    func release() {
        for index in held { button(index, false) }
        for key in heldKeys where modifierKeys[key] == nil { keyboard(key, false) }
        for key in heldKeys { keyboard(key, false) }
        lastClick = nil
    }

    func keyboard(_ key: Int, _ down: Bool) {
        let modifier = modifierKeys[key]
        let wasDown = heldKeys.contains(key)
        guard down || wasDown, let code = modifier?.0 ?? macKeys[key],
              let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { return }
        if down { heldKeys.insert(key) } else { heldKeys.remove(key) }
        if let (_, flag) = modifier {
            if down { flags.insert(flag) } else { flags.remove(flag) }
            event.type = .flagsChanged
        } else if down && wasDown {
            event.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
        }
        event.flags = flags
        post(event)
    }

    func shortcut(_ key: Int, shift: Bool) {
        guard let code = macKeys[key],
              let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { return }
        for event in [down, up] {
            event.flags = shift ? [.maskCommand, .maskShift] : .maskCommand
            post(event)
        }
    }

    func apply(_ line: String) {
        if line == "release" { release(); return }
        if line == "paste" { shortcut(86, shift: false); return }
        let args = line.split(separator: " ")
        guard args.count == 3, let a = Int(args[1]), let b = Int(args[2]) else { return }
        switch args[0] {
        case "key" where (0...1).contains(b):
            keyboard(a, b == 1)
        case "shortcut" where (0...1).contains(b):
            shortcut(a, shift: b == 1)
        case "move" where (0..<Int(bounds.width)).contains(a) && (0..<Int(bounds.height)).contains(b):
            point = CGPoint(x: bounds.minX + CGFloat(a), y: bounds.minY + CGFloat(b))
            if let index = held.min() {
                mouse([.leftMouseDragged, .rightMouseDragged, .otherMouseDragged][index], index)
            } else { mouse(.mouseMoved, 0) }
        case "button" where (0...2).contains(a) && (0...1).contains(b):
            button(a, b == 1)
        case "scroll":
            // Windows wheel deltas are in units of 120 per notch, positive X to the right.
            if let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                   wheel1: Int32(b / 3), wheel2: Int32(-a / 3), wheel3: 0) {
                event.location = point
                event.flags.formUnion(flags)
                post(event)
            }
        default: break
        }
    }
}

if CommandLine.arguments.dropFirst().first == "--receive-mouse" {
    if #available(macOS 10.15, *), !CGPreflightPostEventAccess(), !CGRequestPostEventAccess() {
        fputs("Clipboard only. Allow your terminal or pc2pc-control in System Settings > Privacy & Security > Accessibility, then reconnect.\n", stderr)
        while readLine() != nil {}
        exit(0)
    }
    let bounds = CGDisplayBounds(CGMainDisplayID())
    let receiver = MouseReceiver(bounds) { $0.post(tap: .cghidEventTap) }
    print("screen \(Int(bounds.width)) \(Int(bounds.height)) paste shortcuts keyboard")
    fflush(stdout)
    while let line = readLine() { receiver.apply(line) }
    receiver.release()
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--self-test" {
    let bounds = CGRect(x: 0, y: 0, width: 800, height: 600)
    for (edge, x, y, dx, dy, start) in [
        ("right",799,300,1,0,"move 3 540"), ("left",0,300,-1,0,"move 1917 540"),
        ("bottom",400,599,0,1,"move 960 3"), ("top",400,0,0,-1,"move 960 1077")
    ] {
        var c = Crossing(edge: edge, width: 1921, height: 1081)
        let point = CGPoint(x: x, y: y)
        precondition(!c.enter(point, bounds, -dx, -dy))
        precondition(c.enter(point, bounds, dx, dy) && c.position == start)
        precondition(c.move(80 * dx, 80 * dy))
        precondition(c.move(-80 * dx, -80 * dy) && c.position == start)
        precondition(c.move(-3 * dx, -3 * dy) && c.depth == 0)
        precondition(!c.move(-dx, -dy))
        precondition(bounds.contains(c.restore(bounds)))
    }
    let layout = Controller()
    layout.configure("add 2 left left2 1921 1081")
    layout.configure("add 1 left left 1921 1081")
    layout.configure("add 3 top top 1281 721")
    for (y, id) in [(150, 1), (450, 2)] {
        let screen = layout.target(CGPoint(x: 0, y: y), bounds, -1, 0)!
        precondition(screen.id == id && screen.position == "move 1917 540")
        precondition(abs(screen.restore(bounds).y - CGFloat(y)) < 1)
    }
    precondition(layout.target(CGPoint(x: 400, y: 0), bounds, 0, -1)?.id == 3)
    layout.configure("remove 1")
    precondition(layout.target(CGPoint(x: 0, y: 150), bounds, -1, 0)?.id == 2)
    var posted = [CGEvent]()
    let receiver = MouseReceiver(bounds) { posted.append($0) }
    for command in ["move 799 300", "button 0 1", "move 500 200", "button 0 0", "scroll 0 120",
                    "button 1 1", "release", "move 800 0", "key 999 1", "paste"] {
        receiver.apply(command)
    }
    receiver.release()
    precondition(posted.map { $0.type } == [.mouseMoved, .leftMouseDown, .leftMouseDragged, .leftMouseUp,
                                             .scrollWheel, .rightMouseDown, .rightMouseUp, .keyDown, .keyUp])
    for event in posted.suffix(2) {
        precondition(event.flags == .maskCommand && event.getIntegerValueField(.keyboardEventKeycode) == 9)
    }
    precondition(posted[0].location == CGPoint(x: 799, y: 300))
    precondition(posted[6].location == CGPoint(x: 500, y: 200))
    posted.removeAll()
    for line in ["key 16 1", "key 65 1", "key 65 1", "key 65 0", "key 16 0", "key 17 1",
                 "button 0 1", "move 510 230", "key 90 1", "release", "key 90 0"] {
        receiver.apply(line)
    }
    precondition(posted.map { $0.type } == [.flagsChanged, .keyDown, .keyDown, .keyUp, .flagsChanged,
        .flagsChanged, .leftMouseDown, .leftMouseDragged, .keyDown, .leftMouseUp, .keyUp, .flagsChanged])
    precondition(posted[1].flags == .maskShift && posted[1].getIntegerValueField(.keyboardEventKeycode) == 0)
    precondition(posted[2].getIntegerValueField(.keyboardEventAutorepeat) == 1)
    precondition(posted[7].flags.contains(.maskCommand) && posted[8].flags == .maskCommand)
    precondition(receiver.flags.isEmpty && receiver.heldKeys.isEmpty && receiver.held.isEmpty)
    for shift in [0, 1] {
        posted.removeAll()
        receiver.apply("shortcut 90 \(shift)")
        precondition(posted.map { $0.type } == [.keyDown, .keyUp])
        for event in posted {
            precondition(event.flags == (shift == 1 ? [.maskCommand, .maskShift] : .maskCommand))
            precondition(event.getIntegerValueField(.keyboardEventKeycode) == 6)
        }
    }
    print("PASS: Mac typing, repeat, modifiers, drag, scroll, release, paste and shortcuts")
    print("PASS: all four screen edges and shared edge routing")
    exit(0)
}

let controller = Controller()
let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDragged,
    .rightMouseDown, .rightMouseUp, .rightMouseDragged, .otherMouseDown, .otherMouseUp,
    .otherMouseDragged, .scrollWheel, .keyDown, .keyUp, .flagsChanged]
let mask = events.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
    options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, _ in
        controller.handle(type, event)
    }, userInfo: nil) else {
    fputs("Allow your terminal or pc2pc-control in System Settings > Privacy & Security > Accessibility, then restart pc2pc.\n", stderr)
    exit(1)
}
controller.tap = tap
CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async { controller.configure(line) }
    }
    DispatchQueue.main.async {
        controller.leave()
        exit(0)
    }
}
CFRunLoopRun()
