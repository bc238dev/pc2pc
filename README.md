# pc2pc

Safely sync clipboard text, images, files and folders across computers on the same network.

## Setup on each computer

Use Node.js 26.15.1+ (`nvm use` if installed) and run `npm link` in this folder to install `pc2pc`.

- **macOS** — Install Xcode Command Line Tools and run `npm run build:mac`.
- **Windows** — Use Windows PowerShell 5.1.
- **Linux** — Install `wl-clipboard` (Wayland) or `xclip` (X11). For saved pairing, install `secret-tool` and enable a desktop keyring.

If `wl-paste --list-types` fails or hangs at startup on Wayland, pc2pc tries `xclip` when `DISPLAY` is set. Install `xclip` alongside `wl-clipboard` to enable this fallback. Run pc2pc from a terminal in your desktop session.

## Connect

Run `pc2pc` on the server. On each client, use the server’s displayed IP and a unique position relative to the server. For example, run one command per client.

```sh
pc2pc connect 192.168.1.20                 # left
pc2pc connect 192.168.1.20 --side right
pc2pc connect 192.168.1.20 --side left2
```

Names start with `left`, `right`, `top` or `bottom`. You can append letters, digits, hyphens or underscores, up to 32 characters total. Omitting `--side` defaults to `left` unless the Mac server sets a different default with `--control`. If the name is in use, choose another. Disconnecting frees the name.

Enter the same passphrase (5–12 characters) on all computers. After **Paired**, copy and paste normally. The pairing key is saved for next time. Use `--reset` on each computer to change it.

**All new copies, including passwords, sync to the server and every connected client.** Use trusted computers. Joining does not send existing clipboard contents. If the server is offline, clients retry every 5 seconds. Press Ctrl+C on a client to stop reconnecting.

## Mouse and keyboard

A Mac server routes input to the client at the edge you cross. Clients sharing an edge split it into equal sections in name order, from top to bottom or left to right. For example, with `left` and `left2`, the upper half leads to `left` and the lower half to `left2`. Clipboard-only clients do not take up screen space.

While controlling Windows or Linux from a Mac, **Command** acts as **Ctrl** for all shortcuts, including Cmd+Z for undo and Cmd+C for copy. It no longer sends the Windows or Super key. Press Esc to return to the Mac.

Windows clients accept control by default. Linux control uses Node’s experimental `node:ffi` with the system GIO library (`libgio-2.0.so.0`) and requires the RemoteDesktop and ScreenCast portals. Run `pc2pc connect <host> --allow-control`, select a monitor and allow keyboard and pointer access. The portal supplies the monitor dimensions. pc2pc does not transmit screen images.

Run `pc2pc -v` or `pc2pc --version` for the version and host OS, `pc2pc --help` for options, `npm test` for tests, or `npm run build` for a standalone `dist` folder. Keep its files together.

[MIT](LICENSE)
