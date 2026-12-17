#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname -s)" != Linux ]]; then
  echo "Foldway desktop requires Linux." >&2
  exit 1
fi

distro_hint() {
  local id=""
  if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    source /etc/os-release
    id="${ID:-} ${ID_LIKE:-}"
  fi
  case "$id" in
    *ubuntu*|*debian*|*mint*|*pop*)
      echo "  sudo apt update && sudo apt install -y nodejs npm python3 curl zenity" >&2 ;;
    *fedora*|*rhel*|*centos*)
      echo "  sudo dnf install -y nodejs npm python3 python3-gobject gtk4 curl" >&2 ;;
    *arch*|*manjaro*|*endeavour*)
      echo "  sudo pacman -S --needed nodejs npm python curl zenity" >&2 ;;
    *suse*)
      echo "  sudo zypper install -y nodejs22 npm22 python3 curl zenity" >&2 ;;
    *)
      echo "  Install Node.js 22.14+, npm, Python 3, curl, and optionally zenity/kdialog/GTK." >&2 ;;
  esac
}

missing=()
for cmd in node npm python3 curl; do
  command -v "$cmd" >/dev/null 2>&1 || missing+=("$cmd")
done
if ((${#missing[@]} > 0)); then
  echo "Missing required tools: ${missing[*]}" >&2
  echo "Install them for your distro, then rerun ./install.sh:" >&2
  distro_hint
  exit 1
fi

node -e 'const [maj,min]=process.versions.node.split(".").map(Number); if(maj<22||(maj===22&&min<14)) process.exit(1)' || {
  echo "Foldway requires Node.js 22.14 or newer (found $(node -v))." >&2
  exit 1
}

dest="$HOME/.local/share/laptop-connect"
units="$HOME/.config/systemd/user"
apps="$HOME/.local/share/applications"
runtime="$(command -v node)"
has_systemd=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  has_systemd=1
fi

mkdir -p bin "$dest" "$apps" "$HOME/.local/bin" "$HOME/.config/laptop-connect"
if ((has_systemd)); then
  mkdir -p "$units"
fi

./connector/build.sh
npm ci
npm run build
TMPDIR=/tmp npm test

if ((has_systemd)) && systemctl --user is-active --quiet laptop-connect.service; then
  systemctl --user stop laptop-connect.service
fi

mkdir -p "$dest/bin"
cp -a bin/private-connect "$dest/bin/"
# Retire only the exact helper bundled by previous previews, never a custom binary.
legacy="$dest/bin/cloudflared"
if [[ -f "$legacy" && ! -L "$legacy" ]] && [[ "$(sha256sum < "$legacy" | cut -d' ' -f1)" == 55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef ]]; then
  rm -- "$legacy"
fi

cp -a dist cli.mjs server.mjs drive.mjs desktop.mjs files.mjs media.mjs pairing.mjs choose-folder.py package.json package-lock.json "$dest/"
npm ci --prefix "$dest" --omit=dev

if ((has_systemd)); then
  cat > "$units/laptop-connect.service" <<UNIT
[Unit]
Description=Foldway file browser

[Service]
Type=simple
WorkingDirectory=%h/.local/share/laptop-connect
Environment=LC_LAUNCH_FILE=%t/laptop-connect/launch
EnvironmentFile=-%h/.config/laptop-connect/settings
ExecStart="$runtime" "%h/.local/share/laptop-connect/server.mjs"
RuntimeDirectory=laptop-connect
RuntimeDirectoryMode=0700
UMask=0077
NoNewPrivileges=true
Restart=on-failure
RestartSec=4

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
fi

cat > "$HOME/.local/bin/foldway" <<LAUNCH
#!/usr/bin/env bash
set -euo pipefail
runtime="$runtime"
dest="$dest"
run_dir="\${XDG_RUNTIME_DIR:-/tmp/foldway-\$(id -u)}/laptop-connect"
file="\$run_dir/launch"
pidfile="\$run_dir/pid"

open_window() {
  local url="\$1"
  for browser in google-chrome google-chrome-stable chromium chromium-browser brave-browser vivaldi microsoft-edge; do
    if command -v "\$browser" >/dev/null 2>&1; then
      exec "\$browser" --app="\$url" --class=Foldway --window-size=1060,880
    fi
  done
  if command -v xdg-open >/dev/null 2>&1; then
    exec xdg-open "\$url"
  fi
  echo "Open privately in your browser: \$url"
}

use_systemd=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1 && [[ -f "\$HOME/.config/systemd/user/laptop-connect.service" ]]; then
  use_systemd=1
fi

if [[ "\${1:-}" == stop ]]; then
  if ((use_systemd)); then
    exec systemctl --user stop laptop-connect.service
  fi
  if [[ -f "\$pidfile" ]]; then
    kill "\$(cat "\$pidfile")" 2>/dev/null || true
    rm -f "\$pidfile" "\$file"
  fi
  exit 0
fi

if ((use_systemd)); then
  systemctl --user start laptop-connect.service
else
  mkdir -p -m 700 "\$run_dir"
  if [[ ! -f "\$pidfile" ]] || ! kill -0 "\$(cat "\$pidfile")" 2>/dev/null; then
    rm -f "\$file"
    if [[ -f "\$HOME/.config/laptop-connect/settings" ]]; then
      set -a
      # shellcheck disable=SC1091
      source "\$HOME/.config/laptop-connect/settings"
      set +a
    fi
    LC_LAUNCH_FILE="\$file" nohup "\$runtime" "\$dest/server.mjs" >/dev/null 2>&1 &
    echo \$! > "\$pidfile"
  fi
fi

for _ in {1..60}; do
  if [[ -s "\$file" ]]; then
    open_window "\$(cat "\$file")"
  fi
  sleep 0.1
done
if command -v notify-send >/dev/null 2>&1; then
  notify-send "Foldway" "Could not start. Check the laptop-connect.service user journal."
else
  echo "Foldway could not start. Check the laptop-connect.service user journal." >&2
fi
exit 1
LAUNCH
chmod 755 "$HOME/.local/bin/foldway"

cat > "$apps/laptop-connect.desktop" <<DESKTOP
[Desktop Entry]
Version=1.0
Type=Application
Name=Foldway
Comment=Browse laptop files from your phone
Categories=Utility;FileTools;
Exec="$HOME/.local/bin/foldway"
Icon=$dest/dist/icon-512.png
StartupWMClass=Foldway
Terminal=false
Actions=Stop;

[Desktop Action Stop]
Name=Stop Foldway
Exec="$HOME/.local/bin/foldway" stop
DESKTOP
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$apps" >/dev/null 2>&1 || true
fi

cat > "$HOME/.local/bin/foldway-cli" <<CLI
#!/bin/sh
exec "$runtime" "$dest/cli.mjs" "\$@"
CLI
chmod 755 "$HOME/.local/bin/foldway-cli"
ln -sfn foldway "$HOME/.local/bin/laptop-connect"
ln -sfn foldway-cli "$HOME/.local/bin/laptop-connect-cli"
echo "Open Foldway from Applications (or run ~/.local/bin/foldway)."
