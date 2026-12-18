# pc2pc

Safely sync clipboard text, images, files and folders between two computers on the same network.

## Setup on both computers

Use Node.js 26.15.1+ (`nvm use` if installed) and run `npm link` in this folder to install `pc2pc`.

- **macOS** — Install Xcode Command Line Tools and run `npm run build:mac`.
- **Windows** — Use Windows PowerShell 5.1.
- **Linux** — Install `wl-clipboard` (Wayland) or `xclip` (X11). For saved pairing, install `secret-tool` and enable a desktop keyring.

## Connect

On A, run `pc2pc`. On B, use A’s displayed IP, for example `pc2pc connect 192.168.1.20`.

Enter the same passphrase (5–12 characters) on both. After **Paired**, copy and paste normally. The pairing key is saved for next time. Add `--reset` on both to change it.

**All new copies sync automatically, including passwords.** Use trusted computers. If the server stops or is offline, the client retries every 5 seconds. Press Ctrl+C on the client to stop reconnecting.

While controlling Windows or Linux from a Mac, **Command** acts as **Ctrl** for all shortcuts, including Cmd+Z for undo and Cmd+C for copy. It no longer sends the Windows or Super key. Press Esc to return to the Mac.

Windows clients accept control by default. Linux control uses Node’s experimental `node:ffi` with the system GIO library (`libgio-2.0.so.0`) and requires the RemoteDesktop and ScreenCast portals. Run `pc2pc connect <host> --allow-control`, select a monitor and allow keyboard and pointer access. The portal supplies the monitor dimensions. pc2pc does not transmit screen images.

Run `pc2pc -v` or `pc2pc --version` for the version and host OS, `pc2pc --help` for options, `npm test` for tests, or `npm run build` for a standalone `dist` folder. Keep its files together.

[MIT](LICENSE)
