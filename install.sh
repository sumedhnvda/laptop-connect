#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dest="$HOME/.local/share/laptop-connect"
units="$HOME/.config/systemd/user"
apps="$HOME/.local/share/applications"
runtime="$(command -v node)"
mkdir -p bin "$dest" "$units" "$apps" "$HOME/.local/bin" "$HOME/.config/laptop-connect"
checksum='55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef'
if [[ ! -f bin/cloudflared ]]; then
  curl -fsSL --retry 2 -o bin/cloudflared https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-linux-amd64
fi
echo "$checksum  bin/cloudflared" | sha256sum -c -
chmod 755 bin/cloudflared
./connector/build.sh
npm ci
npm run build
npm test
if systemctl --user is-active --quiet laptop-connect.service; then
  systemctl --user stop laptop-connect.service
fi
mkdir -p "$dest/bin"
cp -a bin/cloudflared bin/private-connect "$dest/bin/"
cp -a dist cli.mjs server.mjs drive.mjs files.mjs media.mjs pairing.mjs choose-folder.py package.json package-lock.json "$dest/"
npm ci --prefix "$dest" --omit=dev
cat > "$units/laptop-connect.service" <<UNIT
[Unit]
Description=Laptop Connect file browser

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
cat > "$HOME/.local/bin/laptop-connect" <<'LAUNCH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == stop ]]; then exec systemctl --user stop laptop-connect.service; fi
systemctl --user start laptop-connect.service
file="$XDG_RUNTIME_DIR/laptop-connect/launch"
for _ in {1..60}; do
  if [[ -s "$file" ]]; then
    url="$(cat "$file")"
    if command -v google-chrome >/dev/null; then
      exec google-chrome --app="$url" --class=LaptopConnect --window-size=1060,880
    fi
    exec xdg-open "$url"
  fi
  sleep 0.1
done
notify-send "Laptop Connect" "Could not start. Check the laptop-connect.service user journal."
exit 1
LAUNCH
chmod 755 "$HOME/.local/bin/laptop-connect"
cat > "$apps/laptop-connect.desktop" <<DESKTOP
[Desktop Entry]
Version=1.0
Type=Application
Name=Laptop Connect
Comment=Browse laptop files from your phone
Categories=Utility;FileTools;
Exec="$HOME/.local/bin/laptop-connect"
Icon=$dest/dist/icon-512.png
StartupWMClass=LaptopConnect
Terminal=false
Actions=Stop;

[Desktop Action Stop]
Name=Stop Laptop Connect
Exec="$HOME/.local/bin/laptop-connect" stop
DESKTOP
cat > "$HOME/.local/bin/laptop-connect-cli" <<CLI
#!/bin/sh
exec "$runtime" "$dest/cli.mjs" "\$@"
CLI
chmod 755 "$HOME/.local/bin/laptop-connect-cli"
systemctl --user daemon-reload
echo "Open Laptop Connect from Applications."
