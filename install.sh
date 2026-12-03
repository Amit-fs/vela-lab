#!/usr/bin/env bash
# Vela Lab installer:  curl -fsSL <link>/install.sh | bash
set -euo pipefail
PKG_URL="${VELA_LAB_PKG:-https://github.com/Amit-fs/vela-lab/releases/latest/download/vela-lab.tgz}"
b() { printf '\033[1m%s\033[0m\n' "$*"; }
b "◆ Installing Vela Lab"
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  echo "Node.js 18+ is required. Install it from https://nodejs.org (LTS), then re-run this command."
  exit 1
fi
npm install -g "$PKG_URL" || { echo "Global install failed (permissions?). Try: sudo npm install -g $PKG_URL"; exit 1; }
b "✓ Installed. Starting setup…"
if [ -r /dev/tty ]; then vela-lab setup < /dev/tty; else vela-lab setup; fi
