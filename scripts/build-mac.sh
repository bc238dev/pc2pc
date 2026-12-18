#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
swiftc -O -module-cache-path "${TMPDIR:-/tmp}/pc2pc-bridge-swift-cache" native/macos/Control.swift -o build/pc2pc-control
swiftc -O -module-cache-path "${TMPDIR:-/tmp}/pc2pc-bridge-swift-cache" native/macos/Clipboard.swift -o build/pc2pc-bridge-clipboard
