param([switch]$SelfTest, [switch]$SendMouse)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Threading;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class DesktopInput {
    [StructLayout(LayoutKind.Sequential)]
    struct Mouse {
        public int x, y, data;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Keyboard {
        public ushort key, scan;
        public uint flags, time;
        public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)]
    struct Payload {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Keyboard keyboard;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Input {
        public uint type;
        public Payload payload;
    }
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] events, int size);

    static int width, height;
    static bool testing;
    static HashSet<int> keys = new HashSet<int>();
    static HashSet<int> buttons = new HashSet<int>();

    static void Send(Input input) {
        if (!testing && SendInput(1, new Input[] { input }, Marshal.SizeOf(typeof(Input))) != 1)
            throw new Exception("Windows blocked input. Use a normal desktop window.");
    }
    static void MouseEvent(uint flags, int data, int x, int y) {
        Input input = new Input();
        input.payload.mouse = new Mouse { flags = flags, data = data, x = x, y = y };
        Send(input);
    }
    static void Button(int button, bool down) {
        if (button < 0 || button > 2) throw new ArgumentException();
        if (!down && !buttons.Contains(button)) return;
        MouseEvent((down ? 2u : 4u) << (button * 2), 0, 0, 0);
        if (down) buttons.Add(button); else buttons.Remove(button);
    }
    static void Key(int code, bool down) {
        if (code < 8 || code > 254) throw new ArgumentException();
        if (!down && !keys.Contains(code)) return;
        bool extended = (code >= 33 && code <= 46) || code == 91 || code == 111;
        Input input = new Input();
        input.type = 1;
        input.payload.keyboard = new Keyboard {
            key = (ushort)code, flags = (extended ? 1u : 0u) | (down ? 0u : 2u)
        };
        Send(input);
        if (down) keys.Add(code); else keys.Remove(code);
    }
    static void Release() {
        foreach (int b in new List<int>(buttons)) { try { Button(b, false); } catch {} }
        foreach (int k in new List<int>(keys)) { try { Key(k, false); } catch {} }
    }
    static void Apply(string line) {
        if (line == "release") { Release(); return; }
        string[] parts = line.Split(' ');
        int a = int.Parse(parts[1]), b = int.Parse(parts[2]);
        switch (parts[0]) {
            case "move":
                if (a < 0 || a >= width || b < 0 || b >= height) throw new ArgumentException();
                // Absolute primary-display coordinates, scaled to 0..65535.
                MouseEvent(0x8001, 0, (int)((a + 0.5) * 65536 / width), (int)((b + 0.5) * 65536 / height));
                break;
            case "button": Button(a, b == 1); break;
            case "key": Key(a, b == 1); break;
            case "scroll":
                if (a != 0) MouseEvent(0x1000, a, 0, 0);
                if (b != 0) MouseEvent(0x0800, b, 0, 0);
                break;
            default: throw new ArgumentException();
        }
    }
    public static void Run(bool selfTest) {
        testing = selfTest;
        if (testing) {
            width = 1920; height = 1080;
            if (Marshal.SizeOf(typeof(Input)) != (IntPtr.Size == 8 ? 40 : 28)) throw new Exception("INPUT layout");
            Apply("move 1919 1079"); Apply("scroll -120 120"); Apply("button 2 1"); Apply("key 17 1");
            if (buttons.Count != 1 || keys.Count != 1) throw new Exception("Missing press");
            Apply("release");
            if (buttons.Count != 0 || keys.Count != 0) throw new Exception("Missing release");
            Console.WriteLine("PASS: Windows input layout, commands and release (simulated)");
            return;
        }
        SetProcessDPIAware();
        width = GetSystemMetrics(0); height = GetSystemMetrics(1);
        Console.WriteLine("screen " + width + " " + height);
        try {
            string line;
            while ((line = Console.ReadLine()) != null) Apply(line);
        } finally { Release(); }
    }
}

// One low-level hook routes the PC mouse to the paired Mac at each outside edge.
public static class MouseSender {
    [StructLayout(LayoutKind.Sequential)]
    struct Point {
        public int x, y;
        public Point(int x, int y) { this.x = x; this.y = y; }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect {
        public int left, top, right, bottom;
        public Rect(int l, int t, int r, int b) { left = l; top = t; right = r; bottom = b; }
        public bool Contains(Point p) { return p.x >= left && p.x < right && p.y >= top && p.y < bottom; }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MouseInfo {
        public Point point;
        public uint data, flags, time;
        public UIntPtr extra;
    }
    delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
    delegate bool MonitorProc(IntPtr monitor, IntPtr dc, ref Rect bounds, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc callback, IntPtr data);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr window, int id);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int type, Hook callback, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern int GetMessage(IntPtr msg, IntPtr window, uint first, uint last);
    [DllImport("user32.dll")] static extern UIntPtr SetTimer(IntPtr window, UIntPtr id, uint ms, IntPtr callback);
    [DllImport("user32.dll")] static extern bool KillTimer(IntPtr window, UIntPtr id);

    class Screen {
        public string id, edge, name;
        public bool paste, shortcuts;
        public int width, height;
        public bool horizontal { get { return edge == "left" || edge == "right"; } }
        public bool forward { get { return edge == "right" || edge == "bottom"; } }
        public int extent { get { return (horizontal ? width : height) - 1; } }
        public int length { get { return (horizontal ? height : width) - 1; } }
    }
    static List<Screen> screens = new List<Screen>();
    static List<Rect> monitors = new List<Rect>();
    static Screen active;
    static HashSet<int> hotkeys = new HashSet<int>();
    static Rect source;
    static int depth, offset, section, count;
    static Hook callback = Handle;
    static ConcurrentQueue<string> commands = new ConcurrentQueue<string>();
    static BlockingCollection<string> output = new BlockingCollection<string>(4096);
    static volatile bool stopping;

    static void Emit(string id, string line) {
        // Never wait on a pipe inside the hook. A stalled reader must release the PC.
        if (!output.TryAdd(id + " " + line)) stopping = true;
    }
    static void Configure(string line) {
        string[] args = line.Split(' ');
        if (args[0] == "remove") {
            if (active != null && active.id == args[1]) Leave();
            screens.RemoveAll(s => s.id == args[1]);
        } else if (args[0] == "add") {
            screens.Add(new Screen { id = args[1], edge = args[2], name = args[3],
                width = int.Parse(args[4]), height = int.Parse(args[5]), paste = args.Length >= 7 && args[6] == "paste",
                shortcuts = args.Length == 8 && args[7] == "shortcuts" });
            screens.Sort((a,b) => StringComparer.Ordinal.Compare(a.name, b.name));
            Emit(args[1], "ready");
        }
    }

    // Use physical monitor rectangles, including negative origins. A seam or
    // a gap before another display in this row/column is never a remote edge.
    static bool Enter(Point p, int dx, int dy) {
        // A fast move can be reported beyond the last pixel before Windows clips it.
        if (!monitors.Exists(m => m.Contains(p))) {
            Point previous = new Point(p.x-dx, p.y-dy);
            Rect origin = monitors.Find(m => m.Contains(previous));
            if (!origin.Contains(previous)) return false;
            p.x = Math.Max(origin.left, Math.Min(origin.right-1, p.x));
            p.y = Math.Max(origin.top, Math.Min(origin.bottom-1, p.y));
        }
        foreach (Rect r in monitors) {
            if (!r.Contains(p)) continue;
            if (dx < 0 && p.x == r.left && !monitors.Exists(m => m.right <= p.x && p.y >= m.top && p.y < m.bottom)
                && Target("left", r, p)) return true;
            if (dx > 0 && p.x == r.right-1 && !monitors.Exists(m => m.left > p.x && p.y >= m.top && p.y < m.bottom)
                && Target("right", r, p)) return true;
            if (dy < 0 && p.y == r.top && !monitors.Exists(m => m.bottom <= p.y && p.x >= m.left && p.x < m.right)
                && Target("top", r, p)) return true;
            if (dy > 0 && p.y == r.bottom-1 && !monitors.Exists(m => m.top > p.y && p.x >= m.left && p.x < m.right)
                && Target("bottom", r, p)) return true;
            return false;
        }
        return false;
    }
    static bool Target(string edge, Rect r, Point p) {
        List<Screen> targets = screens.FindAll(s => s.edge == edge);
        if (targets.Count == 0) return false;
        source = r;
        count = targets.Count;
        double scaled = targets[0].horizontal ? (double)(p.y-r.top)/(r.bottom-r.top) : (double)(p.x-r.left)/(r.right-r.left);
        scaled *= count;
        section = (int)scaled;
        active = targets[section];
        offset = (int)((scaled-section)*active.length);
        depth = Math.Min(3, active.extent);
        return true;
    }
    static string Position() {
        int pos = active.forward ? depth : active.extent-depth;
        return active.horizontal ? "move " + pos + " " + offset : "move " + offset + " " + pos;
    }
    static bool Move(int dx, int dy) {
        depth = Math.Min(active.extent, depth + (active.horizontal ? dx : dy) * (active.forward ? 1 : -1));
        offset = Math.Max(0, Math.Min(active.length, offset + (active.horizontal ? dy : dx)));
        return depth >= 0;
    }
    static Point Restore() {
        double ratio = (section + (double)offset/Math.Max(1, active.length))/count;
        if (active.horizontal) return new Point(active.forward ? source.right-12 : source.left+12,
            source.top + (int)(ratio*(source.bottom-source.top-1)));
        return new Point(source.left + (int)(ratio*(source.right-source.left-1)),
            active.forward ? source.bottom-12 : source.top+12);
    }
    static void Leave() {
        if (active == null) return;
        foreach (int id in hotkeys) UnregisterHotKey(IntPtr.Zero, id);
        hotkeys.Clear();
        Point p = Restore();
        Emit(active.id, "release");
        active = null;
        SetCursorPos(p.x, p.y);
    }

    static bool Capture(int message, MouseInfo info) {
        if ((info.flags & 1) != 0 || stopping) return false; // Ignore injected events.
        if (message == 0x200) { // WM_MOUSEMOVE
            Point previous;
            if (!GetCursorPos(out previous)) return false;
            int dx = info.point.x-previous.x, dy = info.point.y-previous.y;
            if (active == null) {
                if (GetAsyncKeyState(1) < 0 || GetAsyncKeyState(2) < 0 || GetAsyncKeyState(4) < 0 ||
                    !Enter(info.point, dx, dy)) return false;
                // Suppressed moves are relative to the stationary Windows cursor.
                // Park it away from clipping at the edge in either direction.
                if (!SetCursorPos((source.left+source.right)/2, (source.top+source.bottom)/2)) {
                    active = null;
                    return false;
                }
                if (active.paste) RegisterShortcuts();
            } else if (!Move(dx, dy)) { Leave(); return true; }
            Emit(active.id, Position());
            return true;
        }
        if (active == null) return false;
        if (message == 0x20A || message == 0x20E) {
            int delta = (int)info.data >> 16;
            Emit(active.id, message == 0x20A ? "scroll 0 " + delta : "scroll " + delta + " 0");
            return true;
        }
        int button = (message-0x201)/3;
        if (message < 0x201 || button > 2 || (message-0x201)%3 > 1) return false;
        Emit(active.id, "button " + button + ((message-0x201)%3 == 0 ? " 1" : " 0"));
        return true;
    }
    static IntPtr Handle(int code, IntPtr message, IntPtr data) {
        if (code >= 0 && Capture(message.ToInt32(), (MouseInfo)Marshal.PtrToStructure(data, typeof(MouseInfo))))
            return new IntPtr(1);
        return CallNextHookEx(IntPtr.Zero, code, message, data);
    }
    // Only reserve combinations with a corresponding Mac key in Control.swift.
    static bool ShortcutKey(int key) {
        return key == 8 || key == 9 || key == 13 || (key >= 32 && key <= 40) || key == 46 ||
            (key >= 48 && key <= 57) || (key >= 65 && key <= 90) ||
            (key >= 96 && key <= 122 && key != 108) || // keypad and F1-F11 (F12 is reserved)
            (key >= 186 && key <= 192) || (key >= 219 && key <= 222);
    }
    static void RegisterShortcuts() {
        // Use the low byte of the hotkey ID for the virtual key and bit 8 for Shift.
        for (int key = 0; key < 256; key++) {
            if (key != 86 && (!active.shortcuts || !ShortcutKey(key))) continue;
            uint modifiers = key == 86 ? 0x4002u : 2u; // Ctrl, no repeat for paste
            if (RegisterHotKey(IntPtr.Zero, key, modifiers, (uint)key)) hotkeys.Add(key);
            else if (key == 86) Emit(active.id, "paste-unavailable");
            if (active.shortcuts && RegisterHotKey(IntPtr.Zero, key + 256, 6, (uint)key))
                hotkeys.Add(key + 256); // Ctrl+Shift
        }
    }
    static void HandleHotKey(int id) {
        if (!hotkeys.Contains(id)) return;
        // Plain Ctrl+V must still wait for clipboard synchronization.
        Emit(active.id, id == 86 ? "paste" : "shortcut " + (id & 255) + " " + (id >> 8));
    }
    static void RefreshMonitors() {
        monitors.Clear();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero,
            delegate(IntPtr monitor, IntPtr dc, ref Rect bounds, IntPtr data) { monitors.Add(bounds); return true; }, IntPtr.Zero);
    }
    public static void Run() {
        SetThreadDpiAwarenessContext(new IntPtr(-4)); // Per-monitor DPI aware v2.
        RefreshMonitors();
        IntPtr hook = SetWindowsHookEx(14, callback, GetModuleHandle(null), 0);
        if (hook == IntPtr.Zero) throw new Exception("Cannot capture the Windows mouse.");
        UIntPtr timer = SetTimer(IntPtr.Zero, UIntPtr.Zero, 16, IntPtr.Zero);
        IntPtr msg = Marshal.AllocHGlobal(64);
        try {
            if (timer == UIntPtr.Zero) throw new Exception("Cannot start the Windows mouse timer.");
            ThreadPool.QueueUserWorkItem(delegate {
                try {
                    string line;
                    while ((line = Console.ReadLine()) != null) commands.Enqueue(line);
                } finally { stopping = true; }
            });
            ThreadPool.QueueUserWorkItem(delegate {
                try { foreach (string line in output.GetConsumingEnumerable()) Console.WriteLine(line); }
                catch (System.IO.IOException) { stopping = true; }
            });
            int ticks = 0;
            while (!stopping && GetMessage(msg, IntPtr.Zero, 0, 0) > 0) {
                if (Marshal.ReadInt32(msg, IntPtr.Size) == 0x0312) // WM_HOTKEY
                    HandleHotKey(Marshal.ReadIntPtr(msg, 2 * IntPtr.Size).ToInt32());
                string line;
                while (commands.TryDequeue(out line)) Configure(line);
                if (active != null && GetAsyncKeyState(27) < 0) Leave();
                if (++ticks % 60 == 0) RefreshMonitors();
            }
        } finally {
            UnhookWindowsHookEx(hook);
            KillTimer(IntPtr.Zero, timer);
            Marshal.FreeHGlobal(msg);
            Leave();
            output.CompleteAdding();
        }
    }

    public static void Test() {
        monitors.Add(new Rect(-1920,-100,0,980));
        monitors.Add(new Rect(0,0,1920,1080));
        monitors.Add(new Rect(1920,0,3840,1080));
        Configure("add 1 left left 1921 1081");
        Configure("add 2 right right 1921 1081");
        Configure("add 3 top top 1921 1081");
        Configure("add 4 bottom bottom 1921 1081");
        if (Enter(new Point(0,500),-1,0) || Enter(new Point(1919,500),1,0) ||
            Enter(new Point(-1,500),1,0) || Enter(new Point(1920,500),-1,0)) throw new Exception("Internal seam");
        if (!Enter(new Point(-1920,440),-1,0) || Position() != "move 1917 540" ||
            !Move(-20,10) || Position() != "move 1897 550" || Move(24,0) || Restore().x != -1908)
            throw new Exception("Left crossing and return");
        if (!Enter(new Point(3839,540),1,0) || Position() != "move 3 540" ||
            !Enter(new Point(960,0),0,-1) || Position() != "move 960 1077" ||
            !Enter(new Point(960,1079),0,1) || Position() != "move 960 3") throw new Exception("Outside edges");
        Configure("add 5 left left2 1921 1081");
        if (!Enter(new Point(-1920,710),-1,0) || active.id != "5" || Position() != "move 1917 540")
            throw new Exception("Shared edge");
        // Three stacked displays, with the upper one offset to the left.
        monitors.Clear();
        monitors.Add(new Rect(-320,-1440,2240,0));
        monitors.Add(new Rect(0,0,1920,1080));
        monitors.Add(new Rect(0,1080,1920,2160));
        if (Enter(new Point(960,0),0,-1) || Enter(new Point(960,-1),0,1) ||
            Enter(new Point(960,1079),0,1) || Enter(new Point(960,1080),0,-1))
            throw new Exception("Vertical seam");
        if (Enter(new Point(960,-1440),0,1) || !Enter(new Point(960,-1440),0,-1) ||
            Position() != "move 960 1077" || !Move(120,-10) || Position() != "move 1080 1067" ||
            !Move(0,13) || Move(0,1) || Restore().y != -1428 || Restore().x != 1119)
            throw new Exception("Top crossing and return");
        if (Enter(new Point(960,2159),0,-1) || !Enter(new Point(960,2159),0,1) ||
            Position() != "move 960 3" || !Move(-120,10) || Position() != "move 840 13" ||
            !Move(0,-13) || Move(0,-1) || Restore().y != 2148 || Restore().x != 839)
            throw new Exception("Bottom crossing and return");
        if (!Enter(new Point(960,-1450),0,-25) || Position() != "move 960 1077" ||
            !Enter(new Point(960,2170),0,25) || Position() != "move 960 3")
            throw new Exception("Fast vertical crossings");
        Configure("add 6 top top2 1921 1081 paste shortcuts");
        if (!Enter(new Point(1600,-1440),0,-1) || active.id != "6" || !active.paste || !active.shortcuts || Position() != "move 960 1077")
            throw new Exception("Shared top edge");
        string line;
        while (output.TryTake(out line)) {}
        if (!ShortcutKey(90) || ShortcutKey(27)) throw new Exception("Shortcut keys");
        hotkeys.UnionWith(new int[] { 86, 90, 90 + 256 });
        HandleHotKey(86);
        HandleHotKey(90);
        HandleHotKey(90 + 256);
        hotkeys.Clear();
        HandleHotKey(90);
        if (!output.TryTake(out line) || line != "6 paste" ||
            !output.TryTake(out line) || line != "6 shortcut 90 0" ||
            !output.TryTake(out line) || line != "6 shortcut 90 1" || output.Count != 0) throw new Exception("Shortcut routing");
        Console.WriteLine("PASS: Windows three-monitor edges, shared routing, shortcuts and return (simulated)");
    }
}
'@
if ($SelfTest) {
    [DesktopInput]::Run($true)
    [MouseSender]::Test()
} elseif ($SendMouse) {
    [MouseSender]::Run()
} else {
    [DesktopInput]::Run($false)
}
