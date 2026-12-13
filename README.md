# Laptop Connect

Browse your Fedora laptop from a phone over Wi-Fi or mobile data. The laptop serves the files. Your phone can open a preview or download a copy. Approved phones can also upload files and create folders. A separate grant permits moving and renaming items and sending them to trash. Phones have no shell access and cannot permanently empty trash.

<p>
  <img src="docs/desktop.png" width="67%" alt="Desktop sharing settings with a generated sample folder">
  <img src="docs/documents.png" width="24%" alt="Mobile browser showing the sample documents">
</p>

## Inside the project

The desktop service runs on the computer that holds the files. React provides the desktop and mobile interfaces. The Android app uses a WebView with a Java bridge for native file handling, transfers and scheduled backups. A Go connector handles private networking. A CLI supports headless machines.

This source release includes the service, application, connector and tests. Build the Android preview locally using the instructions below. The screenshots use generated sample files.

### Try the local tests

With Node.js 24 and Chrome installed, run the following from the repository root. The browser test starts a temporary service for a sample library and closes it afterwards.

```sh
npm ci
npm run build
npm test
npm run test:browser
```

[How the service runs on each owner’s laptop](ARCHITECTURE.md)

## Linux servers and VMs

See [the CLI guide](CLI.md) for headless operation, login from a phone, explicit shared folders, named servers and optional systemd startup. The desktop installer also installs the CLI. Run `laptop-connect-cli --desktop status` to manage an existing desktop installation.

## Pair Android

1. Build and install the Laptop Connect preview APK on an ARM64 Android phone. Open **Laptop Connect** from Fedora’s Applications menu. Use **Browse files** to preview what will be shared. The default library includes your home folder. Use **Add folder** for a mounted drive before sharing.
2. Choose **Connect Android**. On first use, select **Sign in to Tailscale** and approve your personal account in the browser. The laptop detects completion and displays the account and laptop name.
3. On Android open **Laptop Connect → Connect to laptop**. Sign in with the same personal account. Close the sign-in tab when finished. Select your laptop from the list.
4. Compare the two six-digit codes. If they match and you started the request, choose **Approve phone** on the laptop. Files open automatically. Decline unexpected requests. A request expires after three minutes.

The Android app includes the private connector. You can skip installing the standalone Tailscale app, changing DNS settings and entering network addresses. **Use a different account** signs out the embedded phone connector. Tailscale and your identity provider handle sign-in. The app never asks for your account password.

## Pair iPhone or a browser

Choose **iPhone or browser** on the laptop. **Get Tailscale on my phone** shows a download QR code. Install Tailscale on the phone, connect with your own account and select **I have Tailscale** on the laptop. Choose **Start sharing** and sign in using that same account. If prompted, approve private browser access. Some networks require the owner to enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). The hostname can appear in certificate transparency logs. The laptop checks for approval automatically.

Scan the pairing QR with your phone camera. It expires after five minutes or one successful pairing. Keep it private. Use Safari’s **Share → Add to Home Screen** or the equivalent Chrome menu. If the installed web app needs access again, choose **Request access** and approve matching codes on the laptop. Keep the Tailscale app connected for private browser access.

## Later visits

Keep the laptop awake, signed in and online. Closing the laptop window leaves the service running. Private pairings last up to 30 days for the same device, connection type and folders. Temporary extra drives limit pairing to this session. Use **Resume sharing at login** to restart sharing automatically after signing in to Fedora. Otherwise open Laptop Connect and choose **Start sharing**.

**Disconnect** revokes one phone. **Stop sharing** revokes every phone and closes the connection. Switch between Android and browser modes by stopping sharing first. Each mode uses the owner’s personal network. Eligible personal use can be free under [Tailscale’s plans](https://tailscale.com/pricing). Internet access, mobile data and any applicable provider charges remain with each owner.

**Quick link** is for testing. It uses a temporary [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). Cloudflare handles HTTPS traffic and the public address changes when sharing restarts. Pairing is required but there is no Tailscale account check. Use a private connection for video and large files. Review [Cloudflare’s routing restrictions](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/).

## Send files to a laptop

- On the laptop, select **Allow uploads and new folders** when approving the phone or enable it later under **Paired devices**. Each phone has its own setting at each laptop. Phone access starts read-only. Temporary and custom public links stay read-only.
- In the phone app, open a folder and tap **Upload → Choose files**. Android also supports **Share → Laptop Connect** from other apps. Shared links or text are saved as a text file. Add or remove items, check the destination laptop and folder, then tap **Upload**. On Android check **Transfers** for progress. In the browser keep the tab open during an upload.
- Use **New folder** in the upload window to create and enter a folder. When names collide, the app adds a number and keeps both files. Uploads go to visible shared folders on writable filesystems with hard-link support. Leave at least 128 MiB free. Cancelling a batch keeps completed copies.
- On Android tap the laptop name at the top right and choose **Switch laptop**, or tap **Switch** in the upload window. Sign in to each laptop under the same Tailscale account. Pair each phone with each laptop individually. Phones remember their most recent destination and can switch without signing out. Recent files, stars and playback positions are kept per laptop. Private browser access uses a separate address for each laptop.
- A laptop can serve multiple paired phones at the same time. Approve one new phone at a time. Disconnecting one phone on a laptop leaves all other pairings alone.

## Transfers and personal storage

- **Transfers** on Android shows the queue and up to 150 finished jobs, with pause, resume, retry and removal. A foreground service handles user-started copies. When Android interrupts the process, reopen Transfers to resume. The server keeps partial uploads for up to seven days. Copying can temporarily require space for a staging copy and a final copy. Files shared by another app may need to be selected again if Android withdraws the original read permission before staging finishes.
- **Save offline** in the three-dot file menu stores a private copy. Open **Offline** even during setup without a network. A compatible Android viewer is required. **Download original** writes to Downloads on Android 10 and newer. Older Android devices use offline storage. Removing a private copy leaves the laptop original intact. Account changes and laptop revocation do not erase downloaded copies.
- **Backup** asks for a laptop destination and a phone folder. For photos and videos choose your Camera folder. Folder sync also copies non-media files. This is one-way, additive sync from phone to laptop. New or modified files copy under their relative paths. Existing names receive a suffix. Deletions on either side do not propagate. File identity, modification time and size track changes. Use **Sync now** for an immediate scan. The scheduler requests a scan every 30 minutes, up to 250 new files per pass per rule. Android may defer jobs. Wi-Fi only is on by default. Stop a rule before switching accounts or pairing again.
- **Devices → Storage** shows space per shared drive. **Find duplicates** hashes same-size files in one folder, comparing up to 1,500 candidates or 2 GiB per scan. Camera backups also compare file contents against up to 100 same-size candidates in the destination. Folder sync keeps identical files under different names.
- **Manage item** offers copy with upload access and rename, move and trash with separate management access. Enable that permission under **Phone access** on the desktop. Protected or hidden contents prevent folder operations. Folder copies have a 10,000-entry limit. Interrupted directory copies may leave completed files. Trash is private to each shared root, stays on disk and has no automatic expiry. Restore under **Devices → Trash**. Permanent deletion requires the local owner.
- **Devices → Search all laptops** searches names across available paired laptops and servers on Android. Open a result to switch computers. **Send to device** posts a reference to an existing shared file in a paired device's inbox. To send from phone to phone, upload to their common laptop and choose **Send** on the finished transfer. Other paired devices with access to the same library can already browse the underlying file. Laptop-to-laptop copies travel in chunks through the Android app. They use the phone's connection.
- **Inbox** file references last up to 24 hours while the server stays running and the file remains at its path.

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
~/.local/bin/laptop-connect
systemctl --user status laptop-connect.service
~/.local/bin/laptop-connect stop
```

If Quick link cannot establish a tunnel, make sure it is online and outgoing connections to Cloudflare are allowed. The app retries startup once. A phone that reports an expired link needs a new pairing code. If an old home-screen shortcut stops working, open the current URL from the laptop.

To change the default library, create `~/.config/laptop-connect/settings`. Use absolute paths separated by colons. The first folder becomes Home. The remaining folders appear in Quick access. After changing settings, stop the service and reopen the app.

```ini
LC_ROOTS="/home/yourname/Documents:/home/yourname/Work"
```

### Optional fixed address

For a durable shortcut you can configure your own HTTPS reverse proxy on a dedicated hostname under your control. Route only the phone endpoint at `http://127.0.0.1:42732`, preserving its public Host header and disabling caching. Keep the laptop management endpoint at `127.0.0.1:42731` private. Set the following variable in the same settings file, substituting the actual origin without a trailing slash.

```ini
LC_ORIGIN=https://files.example.com
```

This replaces both built-in connectors. It uses local phone pairing without the Tailscale identity check. Manage the external tunnel separately. **Stop sharing** revokes sessions and rejects phone requests. When sharing resumes, pair again at the same address. No fixed hostname or external account is configured by the installer.

## Source and verification

The installer builds the private connector with Go, downloading a checksum-verified toolchain locally if needed. The installer targets Fedora x86-64 with Node.js 24, npm, systemd user services, GTK 4 via Python GObject, curl and Chrome or the system browser. It downloads and checksum-verifies the pinned cloudflared binary. It builds a separate installation under `~/.local/share/laptop-connect` and replaces the current service on reinstall.

```sh
./install.sh
```

To develop without installation, run the installer once to fetch the tunnel binary or supply your own compatible executable at `bin/cloudflared`. Stop the installed service before using the default development ports. The console prints a private local management link. Keep that link on your laptop.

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

To build the Android preview on Linux x86-64, use JDK 21, the Android SDK platform android-37.0, build tools 37.0.0, Android NDK r29 and zip. Set JAVA_HOME, ANDROID_HOME and ANDROID_NDK_HOME to the corresponding directories. Run `npm ci`, `./connector/build.sh` and `./android/build.sh`. The default output is `.artifacts/Laptop-Connect.apk` for ARM64 Android 8 or newer with a current WebView. Use `ABI=x86_64 ./android/build.sh` for an emulator. Each checkout generates a local development signing key. Keep that key private and use a dedicated protected release key before publishing builds.

The setup test uses Chrome with generated files, a simulated provider, and the real laptop service and phone bridge. It covers matching codes, cancellation, refusal, approval, reconnect, revocation and browser access. It does not sign in to an account or verify a public network path.

Build the private connector independently with ./connector/build.sh. The browser and media tests use isolated, generated files. The media test runs locally. Set `OFFICE=1` with python-docx and openpyxl installed to test Office previews. Set `REMOTE=1` for the document browser test to run its flow over a live temporary Cloudflare tunnel using only the generated test folder. The remote test closes its tunnel afterward.

The design follows the [T3 remote access model](https://t3.codes/docs/remote-access) of a computer serving a remote client. Laptop Connect is independent of T3 and does not use your T3 account or T3 relay.
