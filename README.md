# pc2pc

Sync clipboard text, images, files and folders between two computers on the same network.

## Setup on both computers

Use Node.js 26.15.1+ (`nvm use` if installed) and run `npm link` in this folder to install `pc2pc`.

- **macOS** — Install Xcode Command Line Tools and run `npm run build:mac`.
- **Windows** — Use Windows PowerShell 5.1.
- **Linux** — Install `wl-clipboard` (Wayland) or `xclip` (X11). For saved pairing, install `secret-tool` and enable a desktop keyring.

## Connect

On A, run `pc2pc`. On B, use A’s displayed IP, for example `pc2pc connect 192.168.1.20`.

Enter the same passphrase (5–12 characters) on both. After **Paired**, copy and paste normally. The pairing key is saved for next time. Add `--reset` on both to change it.

**All new copies sync automatically, including passwords.** Use trusted computers. Press Ctrl+C to stop. To reconnect, repeat the connect command.

## Control a Windows PC from a Mac

Use pc2pc 0.1.1 or later on both computers. Windows keeps its own display. For a local build, run `npm run pack:local`, copy `build/pc2pc-0.1.1.tgz` to Windows and run `npm install -g .\pc2pc-0.1.1.tgz` in that folder.

1. On the Mac, run `pc2pc --control right`. Choose `left`, `right`, `top` or `bottom` to match the Windows monitor's location.
2. On Windows, run `pc2pc connect 192.168.1.20 --allow-control` using the Mac's IP. Only allow a trusted peer. It can click and type on your desktop.
3. If macOS blocks control, allow your terminal or `pc2pc-control` in **System Settings → Privacy & Security → Accessibility**, then restart and reconnect.
4. After **Control enabled**, move through the chosen edge of the Mac's main display. Move back through the shared edge or press **Esc** to return.

Mouse movement, dragging, scrolling and keyboard input go to the Windows primary display while the pointer is across the edge. Command maps to the Windows key. Use Control for Windows shortcuts. Reconnect after changing display resolution. Omit the flags for clipboard only.

Run `pc2pc -v` or `pc2pc --version` for the version and host OS, `pc2pc --help` for options, `npm test` for tests, or `npm run build` for a standalone `dist` folder. Keep its files together.

[MIT](LICENSE)
