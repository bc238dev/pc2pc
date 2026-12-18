param([switch]$SelfTest)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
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
'@
[DesktopInput]::Run([bool]$SelfTest)
