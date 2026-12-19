#!/usr/bin/env bash
# Run after npm run build and ./connector/build.sh
set -euo pipefail
cd "$(dirname "$0")"
arch="$(uname -m)"
test "$(uname -s)" = Linux
test -x bin/private-connect && test -s dist/app.js
mkdir -p .artifacts
tmp="$(mktemp -d .artifacts/server.XXXXXXXX)"
trap 'rm -rf "$tmp"' EXIT
name="Foldway-CLI-1.7.5-linux-$arch"
out="$tmp/$name"
mkdir -p "$out/bin"
cp -r dist cli.mjs drive.mjs desktop.mjs pairing.mjs server.mjs files.mjs media.mjs package-lock.json CLI.md "$out/"
cp bin/private-connect "$out/bin/"
node --input-type=module - "$out" <<'JS'
import fs from 'node:fs'
const folder=process.argv[2]
const pkg=JSON.parse(fs.readFileSync('package.json'))
const {qrcode,sharp}=pkg.dependencies
pkg.dependencies={qrcode,sharp}
delete pkg.devDependencies
delete pkg.scripts
const lock=JSON.parse(fs.readFileSync(folder+'/package-lock.json'))
lock.packages[''].dependencies=pkg.dependencies
delete lock.packages[''].devDependencies
fs.writeFileSync(folder+'/package-lock.json',JSON.stringify(lock))
fs.writeFileSync(folder+'/package.json',JSON.stringify(pkg))
JS
npm install --prefix "$out" --omit=dev --prefer-offline --no-audit --no-fund
cat > "$out/foldway-cli" <<'LAUNCH'
#!/usr/bin/env bash
set -eu
root="$(dirname "$(readlink -f "$0")")"
exec node "$root/cli.mjs" "$@"
LAUNCH
chmod +x "$out/foldway-cli"
"$out/foldway-cli" --help >/dev/null
tar --owner=0 --group=0 --numeric-owner -czf "$name.tar.gz" -C "$tmp" "$name"
sha256sum "$name.tar.gz"
