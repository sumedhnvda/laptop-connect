# Foldway

**Browse, preview, stream, transfer, and back up files between your Linux computer and Android phone (or phone browser) over your personal Tailscale network.**

[Website & Downloads](https://foldway.sumedhnavuda.com/) · [Releases](https://github.com/sumedhnvda/laptop-connect/releases) · [Architecture](ARCHITECTURE.md) · [Linux Server CLI](CLI.md) · [Formal Invariants](INVARIANTS.md)

Your Linux machine serves files directly over Tailscale—no cloud storage bucket, user database, or Foldway server in the middle. Works on **Ubuntu, Debian, Fedora, Arch, Mint, Pop!_OS, openSUSE, and other Linux desktops**, plus headless Linux servers and VMs.

### Quick install

1. **Android:** Install `Foldway-1.7.5.apk` from [Releases](https://github.com/sumedhnvda/laptop-connect/releases) or [foldway.sumedhnavuda.com](https://foldway.sumedhnavuda.com/#download).
2. **Linux desktop:** Requires Node.js 22.14+, npm, Python 3, and curl.
   ```sh
   git clone https://github.com/sumedhnvda/laptop-connect.git
   cd laptop-connect
   ./install.sh
   ```
   Then launch **Foldway** from your Applications menu (or run `~/.local/bin/foldway`).
3. **Headless Linux server / VM:** See [CLI.md](CLI.md) or grab `Foldway-CLI-1.7.5-linux-x86_64.tar.gz` from Releases.

### Security at a glance

- **Private mesh only:** Same personal Tailscale account required on both devices; no public file listener.
- **Explicit 6-digit approval:** Every phone must be approved on the laptop before accessing files.
- **Read-only by default:** Uploads and file management (rename, move, trash, restore) are separate per-phone toggles.
- **No shell access & local-only purge:** Phones cannot run commands or permanently empty Trash.
- **Protected paths excluded:** Key stores, `.ssh`, `.env`, private app directories, symlinks, and special files are always blocked ([INVARIANTS.md](INVARIANTS.md)).

## Linux servers and VMs

See [the CLI guide](CLI.md) for headless operation, login from a phone, explicit shared folders, named servers and optional systemd startup. The desktop installer also installs the CLI. Run `foldway-cli --desktop status` to manage an existing desktop installation.

## Pair Android

1. Install the Foldway preview APK on an ARM64 Android phone. Open **Foldway** from your Linux Applications menu (or run `~/.local/bin/foldway`). Check **Shared folders**. Home is selected by default. Choose **Edit folders** to replace it or add a drive.
2. Choose **Connect Android**. On first use, select **Sign in to Tailscale** and approve your personal account in the browser. The laptop detects completion and displays the account and laptop name.
3. On Android open **Foldway → Connect to laptop**. Sign in with the same personal account. Close the sign-in tab when finished. Select your laptop from the list.
4. Compare the two six-digit codes. If they match and you started the request, choose **Approve phone** on the laptop. Files open automatically. Decline unexpected requests. A request expires after three minutes.

The Android app includes the private connector. You can skip installing the standalone Tailscale app, changing DNS settings and entering network addresses. **Use a different account** signs out the embedded phone connector. Tailscale and your identity provider handle sign-in. The app never asks for your account password.

## Pair iPhone or a browser

Choose **iPhone or browser** on the laptop. **Get Tailscale on my phone** shows a download QR code. Install Tailscale on the phone, connect with your own account and select **I have Tailscale** on the laptop. Choose **Start sharing** and sign in using that same account. If prompted, approve private browser access. Some networks require the owner to enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). The hostname can appear in certificate transparency logs. The laptop checks for approval automatically.

Scan the pairing QR with your phone camera. **Copy browser pairing link** copies that same invitation if you cannot scan the code. Android app pairing does not use this link. It expires after five minutes or one successful pairing. Keep it private. Use Safari’s **Share → Add to Home Screen** or the equivalent Chrome menu. If the installed web app needs access again, choose **Request access** and approve matching codes on the laptop. Keep the Tailscale app connected for private browser access.

## Edit folders and drives

Open **Edit folders** or **Add folder or drive** while connected or before sharing. Use the pencil to replace Home, or remove Home and add individual folders. Select a folder with the Linux picker or type its absolute path. Keep at least one folder. Overlapping parent and child folders cannot be shared separately.

Linux lists supported data drives under **Drives**. Select **Mount** for an unmounted drive and approve any Linux prompt. Mounting alone does not share the drive. Choose **Add drive** for the whole volume or **Choose folder** for a subfolder. Unlock encrypted drives in Files first. Use **Refresh drives** after plugging in a disk.

**Review changes** shows the new list. Cancel keeps the existing pairing. **Save and stop sharing** disconnects phones and clears their approvals. Start sharing and pair again to approve the new selection. Removing a shared folder never removes its files. Your selection persists across restarts. If a saved location is missing, reconnect it and save again or edit the list. Approvals for drives outside Home last only for the current session. Explicit server roots and LC_ROOTS remain managed through their configuration.

## Later visits

Keep the laptop awake, signed in and online. Closing the laptop window leaves the service running. Private pairings last up to 30 days for the same device, connection type and folders. Temporary extra drives limit pairing to this session. Use **Resume sharing at login** to restart sharing automatically after signing in to Linux. Otherwise open Foldway and choose **Start sharing**.

**Disconnect** revokes one phone. **Stop sharing** revokes every phone and closes the connection. Switch between Android and browser modes by stopping sharing first. Each mode uses the owner’s personal network. Eligible personal use can be free under [Tailscale’s plans](https://tailscale.com/pricing). Internet access, mobile data and any applicable provider charges remain with each owner.

## Send files to a laptop

- On the laptop, select **Allow uploads and new folders** when approving the phone or enable it later under **Paired devices**. Each phone has its own setting at each laptop. Phone access starts read-only.
- In the phone app, open a folder and tap **Upload** and choose files. Android also supports **Share → Foldway** from other apps. Shared links or text are saved as a text file. Choose a destination folder and tap **Upload here**. Back retraces the folders you visited while keeping the selected files. **Edit** changes your selection. When the transfer finishes, **Open folder** takes you to the saved files. On Android check **Transfers** for progress. In the browser keep the tab open during an upload.
- Use **New folder** in the upload window to create and enter a folder. When names collide, the app adds a number and keeps both files. Uploads go to visible shared folders on writable filesystems with hard-link support. Leave at least 128 MiB free. Cancelling a batch keeps completed copies.
- On Android tap the laptop name at the top right and choose **Switch laptop**, or tap **Switch** in the upload window. Sign in to each laptop under the same Tailscale account. Pair each phone with each laptop individually. Phones remember their most recent destination and can switch without signing out. Recent files, stars and playback positions are kept per laptop. Private browser access uses a separate address for each laptop.
- A laptop can serve multiple paired phones at the same time. Approve one new phone at a time. Disconnecting one phone on a laptop leaves all other pairings alone.

## Transfers and personal storage

- **Transfers** on Android shows the queue and up to 150 finished jobs, with pause, resume, retry and removal. A foreground service handles user-started copies. When Android interrupts the process, reopen Transfers to resume. The server keeps partial uploads for up to seven days. Copying can temporarily require space for a staging copy and a final copy. Files shared by another app may need to be selected again if Android withdraws the original read permission before staging finishes.
- **Download original** in the three-dot file menu saves the file to Downloads on Android. Account changes and laptop revocation do not erase previously downloaded copies.
- **Backup** asks for a laptop destination and a phone folder. For photos and videos choose your Camera folder. Folder sync also copies non-media files. This is one-way, additive sync from phone to laptop. New or modified files copy under their relative paths. Existing names receive a suffix. Deletions on either side do not propagate. File identity, modification time and size track changes. Use **Sync now** for an immediate scan. The scheduler requests a scan every 30 minutes, up to 250 new files per pass per rule. Android may defer jobs. Wi-Fi only is on by default. Stop a rule before switching accounts or pairing again.
- **Devices → your laptop** shows space per shared drive. **Find duplicates** hashes same-size files in one folder, comparing up to 1,500 candidates or 2 GiB per scan. Camera backups also compare file contents against up to 100 same-size candidates in the destination. Folder sync keeps identical files under different names.
- **Manage item** offers copy with upload access and rename, move and trash with separate management access. Enable that permission under **Paired devices** on the desktop. Protected or hidden contents prevent folder operations. Folder copies have a 10,000-entry limit. Interrupted directory copies may leave completed files. Trash is private to each shared root, stays on disk and has no automatic expiry. Restore under **Devices → your laptop → Trash**. Permanent deletion requires the local owner.
- **Devices → Search all laptops** searches names across available paired laptops and servers on Android. Open a result to switch computers. Android users can choose **Manage item → Copy to** for another paired laptop with uploads enabled. Files travel in chunks through the phone.

## Preview video and PDFs

Drag the video timeline to check a frame and its timestamp. Release to seek. Linux generates small WebP previews on demand with FFmpeg. A missing decoder leaves the timestamp and seeking available. The player supports play, pause, ten-second skips, mute and fullscreen. Use the continuous PDF reader to scroll between pages, jump to adjacent pages, zoom and return to fit width.

## Browse

- **Media** collects photos and videos from the selected folders. Filter by media type, swipe through the gallery, zoom a photo or use the filmstrip. The scan is bounded to about six seconds, 60,000 entries or 2,500 results. Browse a folder directly to see files beyond these limits.
- **Original** plays browser-compatible video. **720p stream** converts video on the laptop as you watch, including common MKV and AVI files. This needs FFmpeg and FFprobe with H.264 and AAC support. The laptop uses up to 720p and never overwrites your original. Some codecs, subtitles and alternate audio tracks may be unavailable. Playback position is kept in the current browser.

- Tap a folder, then tap a file. Use the back arrow to return. Use the three-dot menu to star an item, open its containing folder or download the original.
- Switch between list and grid. Search checks names inside the current folder and its subfolders. For faster results it skips selected build and dependency trees, limits work to about six seconds or 60,000 entries, and returns around 400 matches at most. Narrow the search by opening a folder.
- In-app previews include photos, PDF pages, Markdown, text, highlighted code, CSV, TSV, DOCX text, XLSX worksheets, and browser-compatible audio and video. Tap images to zoom. File support depends on browser codecs and PDF features. Large text previews stop at 512 KiB. Office previews are limited to 16 MB. Use the download arrow for the full original.
- The laptop icon opens the hidden items option. Symbolic links, special files, common credential stores, certain application directories, and key file types are excluded even when hidden items are visible. These exclusions cannot find every sensitive file. Only pair a phone you trust with the contents of the shared folders.
- Recent and starred paths are stored in that browser. The service worker does not cache file contents. Disconnecting stops future access. Previously displayed or downloaded copies can remain on the phone.

## Manage the installed service

The launcher starts the service on demand. Automatic sharing is off until you explicitly opt in after pairing. These commands run as your own user.

```sh
~/.local/bin/foldway
systemctl --user status laptop-connect.service
~/.local/bin/foldway stop
```

To change the default library, create `~/.config/laptop-connect/settings`. Use absolute paths separated by colons. The first folder becomes Home. The remaining folders appear in Quick access. After changing settings, stop the service and reopen the app.

```ini
LC_ROOTS="/home/yourname/Documents:/home/yourname/Work"
```

## Source and verification

The installer builds the private connector with Go, downloading a checksum-verified toolchain locally if needed. It supports Linux x86-64 desktops (Ubuntu, Debian, Fedora, Arch, Mint, Pop!_OS, openSUSE, and others) with Node.js 22.14+, npm, Python 3, curl, and any desktop browser (Chrome, Chromium, Brave, or `xdg-open`). Folder picking automatically uses GTK 4/3 (XDG Desktop Portal), `zenity`, `kdialog`, or `yad`, and systemd user services are used when available with a standalone fallback otherwise. It installs under `~/.local/share/laptop-connect` and replaces the current service on reinstall.

```sh
./install.sh
```

To develop without installation, run `./connector/build.sh` first. Stop the installed service before using the default development ports. The console prints a private local management link. Keep that link on your laptop.

```sh
npm ci
npm run build
npm test
node tests/setup.mjs
node tests/multiple.mjs
node tests/browser.mjs
node tests/media.mjs
npm start
```

To build the Android preview on Linux x86-64, use JDK 21, the Android SDK platform android-37.0, build tools 37.0.0, Android NDK r29 and zip. Set JAVA_HOME, ANDROID_HOME and ANDROID_NDK_HOME to the corresponding directories. Run `npm ci`, `./connector/build.sh` and `./android/build.sh`. The default output is `.artifacts/Foldway.apk` for ARM64 Android 8 or newer with a current WebView. Use `ABI=x86_64 ./android/build.sh` for an emulator. Each checkout generates a local development signing key. Keep that key private and use a dedicated protected release key before publishing builds.

The setup test uses Chrome with generated files, a simulated provider, and the real laptop service and phone bridge. It covers matching codes, cancellation, refusal, approval, reconnect, revocation and browser access. It does not sign in to an account or verify a public network path.

Build the private connector independently with ./connector/build.sh. The browser and media tests use isolated, generated files. The media test runs locally. Set `OFFICE=1` with python-docx and openpyxl installed to test Office previews.

## Android distribution

The default build uses a development key to preserve local preview upgrades. For distribution, provide a separate keystore outside the project. Set `FOLDWAY_KEYSTORE` and `FOLDWAY_KEY_ALIAS` and supply `FOLDWAY_STORE_PASSWORD` and `FOLDWAY_KEY_PASSWORD` through the release environment. Run `FOLDWAY_BUILD=release ./android/build.sh`. The build produces `.artifacts/Foldway-release.apk` and fails if release credentials are absent. Keep an offline backup of the release key. An APK signed with a different key will not install over the preview.
