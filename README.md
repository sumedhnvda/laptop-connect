# Foldway 1.7.5 for Linux & Android

Foldway lets you browse, preview, stream, transfer, and back up files between your Linux computer and Android phone (or phone browser) over your personal Tailscale network. Your Linux machine serves files directly—no cloud storage bucket, user database, or Foldway server in the middle. Approved phones start read-only, with separate per-device toggles for uploads and file management. Phones have no shell access and cannot permanently empty Trash.

[Website & Downloads](https://foldway.sumedhnavuda.com/) · [GitHub Releases](https://github.com/sumedhnvda/laptop-connect/releases) · [Architecture](ARCHITECTURE.md) · [Linux Server CLI](CLI.md) · [Formal Invariants](INVARIANTS.md)

![Foldway desktop](previews/desktop.png)

## Install

Use an ordinary Linux user account on **Ubuntu, Debian, Fedora, Arch, Mint, Pop!_OS, openSUSE**, or another x86-64 Linux desktop. Foldway requires Node.js 22.14 or newer, npm, Python 3, curl, and any desktop browser. Folder picking auto-detects GTK (XDG Desktop Portal), `zenity`, `kdialog`, or `yad`. FFmpeg and FFprobe are optional for on-the-fly 720p video transcoding and video scrub thumbnails.

| Distribution | Desktop dependencies |
| --- | --- |
| Ubuntu / Debian / Mint / Pop!_OS | `sudo apt update && sudo apt install -y nodejs npm python3 curl zenity` |
| Fedora | `sudo dnf install -y nodejs npm python3 python3-gobject gtk4 curl` |
| Arch | `sudo pacman -S --needed nodejs npm python curl zenity` |
| openSUSE | `sudo zypper install -y nodejs22 npm22 python3 curl zenity` |

Download `Foldway-1.7.5-source.tar.gz` from [Releases](https://github.com/sumedhnvda/laptop-connect/releases) (or clone this repository) and run the installer:

```sh
./install.sh
~/.local/bin/foldway
```

The installer builds the private Tailscale connector with Go (downloading a checksum-verified Go toolchain locally if needed), runs the unit and property test suite, installs into `~/.local/share/laptop-connect`, creates an Applications entry and `~/.local/bin/foldway` / `~/.local/bin/foldway-cli` commands, and configures a user `laptop-connect.service` when systemd is available (with a standalone fallback otherwise).

- **Android app:** Download and install `Foldway-1.7.5.apk` (ARM64, Android 8+) from [Releases](https://github.com/sumedhnvda/laptop-connect/releases) or [foldway.sumedhnavuda.com](https://foldway.sumedhnavuda.com/#download). Reinstalling over an earlier Foldway build keeps your existing pairings.
- **Headless Linux servers & VMs:** Download `Foldway-CLI-1.7.5-linux-x86_64.tar.gz` and follow [CLI.md](CLI.md). You can also manage an installed desktop service from a terminal with `foldway-cli --desktop status`.

## Pair your phone

**Only approve phones you recognize.** On first desktop launch, a four-step **Quick Tour** walks through folder selection, Tailscale sign-in, 6-digit approval, and background sharing (reopen it anytime via **Guide** in the header).

![Foldway desktop Quick Tour](previews/guide.png)

### Android app (recommended)

1. Open **Foldway** on Linux. Check **Shared folders** (Home is selected by default; choose **Edit folders** to narrow access or add a mounted drive).
2. Click **Connect Android**. On first use, click **Sign in to Tailscale** and sign in with your personal Tailscale account in the browser.
3. Open **Foldway** on Android, tap **Connect to laptop**, and sign in with the same personal Tailscale account. Select your computer from the list.
4. Compare the six-digit codes on both screens. If they match, click **Approve phone** on Linux. Files open automatically.

![Six-digit pairing approval on desktop](previews/pairing.png)

The Android app bundles the private Tailscale (`tsnet`) connector—no standalone Tailscale app, MagicDNS toggle, or manual IP address is required. **Use a different account** signs out the embedded phone connector.

### iPhone or mobile browser

1. On Linux, choose **iPhone or browser** → **Start sharing** and sign in with your personal Tailscale account.
2. Install and connect the official Tailscale app on your phone using the same account (enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) if prompted).
3. Scan the single-use QR code with your phone camera (or use **Copy browser pairing link**). Each pairing link expires after 5 minutes or one use. Add the web app to your home screen via Safari **Share → Add to Home Screen** or Chrome **Add to Home screen**.

## Browse, transfer and back up

![Foldway on Android — Home, Documents and Upload folder picker](previews/phone.png)

- **Fast search & browsing:** Search names recursively inside the current folder and subfolders, switch between list and grid views, browse **Media**, **Recent**, and **Starred**, and toggle hidden files from Settings.
- **Built-in previews:** Photos, continuous multi-page PDFs with zoom, Markdown, syntax-highlighted code, CSV/TSV, DOCX text, XLSX worksheets, audio, and video (direct original playback or on-the-fly 720p HLS with frame-scrub thumbnails via FFmpeg).
- **Two-way file transfers:** Enable **Allow uploads and new folders** per phone under **Paired devices**. Tap **Upload** in any folder or use Android **Share → Foldway** from other apps. Name collisions automatically keep both copies with a numeric suffix. **Download original** saves directly to Android Downloads. Background transfers support pause, resume, and retry via a foreground service.
- **One-way folder & camera backups:** Open **Backup** on Android to pick a laptop destination and a phone folder (such as Camera). New and changed files copy one-way over Wi-Fi (every ~30 minutes or on demand with **Sync now**). Deletions stay local and never propagate.
- **Multi-laptop & storage tools:** Switch between multiple paired Linux machines or servers, search across all online computers at once, check free space per drive, scan for exact byte duplicates, and copy files directly from one paired laptop to another via your phone.
- **Edit folders & mounted drives:** Add individual folders or mount and share external Linux drives under **Edit folders**. Saving folder changes disconnects phones so every device re-approves the new scope.
- **Trash & file management:** Enable **Allow rename, move, trash and restore** separately per phone under **Paired devices**. Phones can move items to per-root Trash and restore them; permanent deletion (`Delete forever`) is restricted strictly to the local Linux owner.

## Security & how it works

Read [ARCHITECTURE.md](ARCHITECTURE.md) for the zero-backend design and [INVARIANTS.md](INVARIANTS.md) for the formal proofs and property tests covering every security boundary:

- **Owner-only private mesh:** Both sides use embedded Tailscale (`tsnet`) and verify peer ownership via `WhoIs` on every connection; no public file listener is exposed.
- **Protected paths always excluded:** Symlinks (even intra-root), FIFOs, sockets, `.ssh`, `.gnupg`, `.env*`, `.git`, key/certificate extensions (`.pem`, `.key`, `.p12`, `.kdbx`, `.ovpn`), and private app directories are always blocked—even when hidden files are shown.
- **Atomic & collision-safe writes:** Uploads stage in exclusive temporary files inside the pinned target directory and publish via hard-link (`EEXIST`-safe deduplication); renames and moves use Linux `renameat2(..., RENAME_NOREPLACE)`.
- **Revocation:** Click **Disconnect** to revoke one phone immediately (terminating active streams), or **Stop sharing** to revoke all phones. Turn on **Resume sharing at login** to restart automatically after logging in to Linux.

## Linux servers, CLI and development

See [CLI.md](CLI.md) for full headless usage (`serve`, `enable`, `login`, `approve`, `uploads`, `manage`, `trash`, `restore`, `purge`):

```sh
~/.local/bin/foldway
systemctl --user status laptop-connect.service
~/.local/bin/foldway-cli --desktop status
~/.local/bin/foldway stop
```

To customize default roots without the desktop editor, set `LC_ROOTS="/home/yourname/Documents:/home/yourname/Work"` in `~/.config/laptop-connect/settings`.

### Developing and testing from source

Stop the installed service before using the default development ports, then build and test:

```sh
./connector/build.sh
npm ci
npm run build
TMPDIR=/tmp npm test
(cd connector && go test ./...)
TMPDIR=/tmp node tests/desktop.mjs
TMPDIR=/tmp npm run test:browser
TMPDIR=/tmp npm run test:media
TMPDIR=/tmp npm run test:setup
TMPDIR=/tmp npm run test:multiple
node tests/bench.mjs
npm start
```

### Building the Android APK

Requires Linux x86-64, JDK 21, Android SDK platform `android-37.0`, build tools `37.0.0`, Android NDK r29, and `zip` (`JAVA_HOME`, `ANDROID_HOME`, `ANDROID_NDK_HOME`):

```sh
npm ci
./connector/build.sh
./android/build.sh
```

The preview build outputs `.artifacts/Foldway.apk` (ARM64) using a local development signing key kept in `.artifacts/`. Use `ABI=x86_64 ./android/build.sh` for an emulator. For distribution, supply a separate release keystore outside the project via `FOLDWAY_KEYSTORE`, `FOLDWAY_KEY_ALIAS`, `FOLDWAY_STORE_PASSWORD`, and `FOLDWAY_KEY_PASSWORD`, and run `FOLDWAY_BUILD=release ./android/build.sh`.

## Verification and limits

- **Automated verification:** 28 Node unit and property-based tests (`P1`–`P17` in [tests/properties.test.mjs](tests/properties.test.mjs)), Go connector & Android bridge tests, and 5 Playwright end-to-end suites (`desktop`, `browser`, `media`, `setup`, `multiple`) run against real local file services and simulated Tailscale transport.
- **Known limits:** Remote access requires your Linux machine to stay awake and online. Transfer and streaming speeds depend on whether Tailscale establishes a direct peer-to-peer path or uses a DERP relay. Search and Media scans are bounded to 6 seconds / 60,000 entries (open a folder directly to browse beyond that limit); text previews cap at 512 KiB and Office previews at 16 MB.
