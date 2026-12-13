# Running Laptop Connect without a shared backend

Each installation serves one owner. The desktop hosts the file service with per-phone upload permissions. The Android APK bundles its own web interface and a private connector. Browser users receive the interface directly from the laptop over HTTPS. Each owner connects their own devices. There is no Laptop Connect account database, public device directory, file storage bucket, or video relay to operate.

## What happens when a phone opens a film

1. Each device signs in to the owner’s Tailscale network. The embedded [tsnet connector](https://tailscale.com/docs/features/tsnet) registers each installation as a separate device. For Android, the APK discovers same-owner Laptop Connect nodes and dials the selected laptop on port 42733 inside the encrypted network. The internal name `laptop-connect.invalid` identifies this route locally and is never resolved over DNS. Browser mode uses the phone’s Tailscale app and a private HTTPS listener on the laptop. Both routes forward to the phone service. Desktop controls stay on a separate loopback address.
2. The laptop connector uses [WhoIs](https://pkg.go.dev/tailscale.com/client/local#Client.WhoIs) to verify the device belongs to the same user. A phone requests access with a fresh random claim. Only the laptop owner can approve the matching request. The displayed six digits are for comparison. They cannot be used to sign in. Browser mode also supports a single-use QR link. The laptop stores a verifier bound to the peer, the address and the shared folders. The Android bridge stores each laptop session in the app’s private directory, keeps it out of JavaScript and routes only API requests over tsnet. Both private modes stay private if a connection fails.
3. The browser requests directory entries and thumbnails as needed. The laptop reads local files and generates previews. A compatible video can play directly with byte-range requests. In 720p mode, FFmpeg on the laptop creates six-second HLS segments on demand. The laptop limits simultaneous preview jobs and keeps a bounded memory cache.
4. The browser remembers playback position, recent items and stars locally. The owner can revoke a phone at the laptop. Deliberately stopping sharing forgets all phone authorizations. Revocation cannot erase a copy that a phone has already downloaded.

## Copying files and switching computers

The Android app holds content URI grants for the files the user selected. It sends the selected bytes as a stream when the user confirms the destination. The APK checks the selected laptop ID before forwarding a write. Paired private phones need a separate upload grant for that laptop. Public links cannot upload. File reception uses an exclusive temporary file inside the selected directory. The server checks permission before publication, creates a hard link under a new name, then removes the temporary name. An interrupted transfer never replaces an existing destination. A hard crash may leave a hidden partial file. Laptop upload concurrency is capped at four.

Each phone can remember multiple same-owner laptops and has one active destination at a time. The many-to-many integration test uses two real file services and two independent phone bridges with simulated Tailscale transport.

## Where costs and limits fall

- **Publisher.** No per-view file transfer, storage, authentication service or transcoding infrastructure is needed from us. Packaging, updates, maintenance, support, distribution and any future store fees remain our responsibility.
- **Owner.** The laptop must stay awake. Upload capacity, CPU, battery and data usage belong to that household. Multiple viewers on one laptop share its available resources. For example, an average 3 Mbit/s stream for two hours transfers about 2.7 GB before overhead. That traffic never passes through a Laptop Connect server that we run.
- **Network provider.** Tailscale coordinates connections and tries to establish a direct path. [Relayed paths](https://tailscale.com/docs/reference/connection-types) may be slower, particularly for high-bitrate video. Tailscale operates that infrastructure. Its [Personal plan](https://tailscale.com/pricing) covers eligible non-commercial use. Users who need business access must choose an appropriate plan. Do not promise universal free access or pool unrelated users in a publisher-owned network.
- **Self-managed alternative.** Owners can configure their own HTTPS reverse proxy with LC_ORIGIN. They must manage identity, certificates, reachability and provider policies themselves. This route uses local pairing but has no built-in Tailscale identity check.

## Distribution decisions

Keep **Quick link** for short development checks only. [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) have temporary hostnames and no uptime guarantee. Cloudflare describes separate conditions for [video and large files on public hostname routes](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/). Private Cloudflare network routes are a different deployment, and would require a user-managed setup.

The next provider-independent option would be direct local pairing for native clients on the same Wi-Fi using a device key confirmed by QR. It would cover home use during a provider outage. Away from home, reliable reachability still needs a routable address, a user-managed private network, or a relay. A promise that every remote session will always be direct would be misleading.

Before public release, test two real phones on separate mobile networks, including a network that needs a relay. Check long movies, laptop sleep, account changes, key expiry, power use, and revocation during playback. Review distribution rights and provider terms before shipping binaries to others. This preview includes Fedora, an ARM64 Android app and an installable mobile web client.

## Android 1.6 and headless Linux

The Android queue stores opaque job records and selected document grants in app-private storage. Foreground transfers use a data-sync service. Periodic work uses Android JobScheduler. Android uploads use 4 MiB checkpoints bound to the original pairing, roots, destination and transfer ID. An interrupted request returns the committed offset on retry. Final publication uses the same exclusive creation routine as browser uploads. Partial data and receipts expire after seven days. Downloads use ranges with a file-version validator and publish to local storage after completion.

Each queued operation addresses a known network peer independently of the foreground selection. Android can relay chunks between two paired computers without storing an entire intermediate copy. The server inbox is in memory, limited to 100 offers and filtered by paired recipient. Each offer references an existing shared file. Recipients still need their own valid pairing for file access.

The Linux CLI starts the existing server with an explicitly selected library. It uses its own private per-user state and local control channel. Names beginning with lc-server- identify named VMs to the Android client. The CLI uses the same matching codes and per-device authorisations as the desktop. No phone endpoint runs shell commands. File moves use a fixed local Linux rename helper with no-replace semantics.
