# Laptop Connect for Linux servers and VMs

This preview uses the same Android app as the desktop. Run it as an ordinary Linux user with access to the folders you choose. Each VM has its own device identity. The server uses the account owner's private Tailscale network. There is no public listener for the phone API or the management interface. No desktop or browser is required on the VM.

## Install

Use Linux x86-64 with glibc, Node.js 22.14 or newer, and Python 3 for atomic moves. FFmpeg and FFprobe are optional for converted video playback. Keep the extracted folder in place while the user service is installed.

```sh
tar -xzf Laptop-Connect-CLI-1.6.1-linux-x86_64.tar.gz
cd Laptop-Connect-CLI-1.6.1-linux-x86_64
mkdir -p "$HOME/.local/bin" "$HOME/Shared"
ln -s "$PWD/laptop-connect-cli" "$HOME/.local/bin/laptop-connect-cli"
./laptop-connect-cli serve --name Media --folder "$HOME/Shared"
```

Use a second SSH terminal in this folder for commands. If you prefer a background service, exit the foreground process with Ctrl+C first. Then run the following commands on a machine with a working systemd user manager.

```sh
./laptop-connect-cli enable --name Media --folder "$HOME/Shared"
./laptop-connect-cli login
```

On hosts where the user manager stops at logout, an administrator can enable lingering for that dedicated user. Use your existing supervisor with the foreground command on hosts without a systemd user session. The foreground process needs a writable home directory. Changing the folders or their order requires fresh approvals.

## Pair a phone

1. Open the private sign-in URL in a browser on your phone. Use the same personal network account in Laptop Connect. Keep sign-in URLs out of chat and logs. Only interactive foreground sessions or the explicit login command show them.
2. Choose **Connect to laptop** in the Android app and pick **lc-server-media**. A suffix may appear if this name is already used. The server remains discoverable while the private connection is on.
3. Run `./laptop-connect-cli status` on the VM. Compare the six digits on both screens. For a matching request, replace CODE below with those digits. Each request expires in three minutes.
4. Approve only the phone you recognise. Grant uploads separately when wanted. Read-only file access is the default.

```sh
./laptop-connect-cli approve CODE
./laptop-connect-cli status
./laptop-connect-cli uploads DEVICE on
./laptop-connect-cli manage DEVICE on
```

Replace DEVICE with the device ID from status. The upload grant allows new files, folders and copies. The management grant permits rename, move, trash and restore. Use `off` to withdraw either grant, `deny CODE` to decline a pending request and `revoke DEVICE` to disconnect one phone. A server cannot permanently purge files from a phone. Files in trash remain on the selected drive. Keep independent backups.

Repeat `--folder` to share additional folders. Use `--browser` instead of the default Android mode for private HTTPS access with a separate Tailscale client. The login command shows the setup link when required and prints the private URL once available. Run it again after approving HTTPS. The browser and Android modes use separate connection flows. Do not change modes while preserving active pairings.

## Service lifecycle

- `disable` disables and stops the CLI user service, retaining pairings. Ctrl+C has the same effect on foreground serving.
- `stop --forget-all` stops sharing and revokes every phone. `start` starts sharing again inside the running process. Disable the service to prevent it from starting again on login.
- Keep the state under `~/.local/state/laptop-connect-cli` private. Exclude this directory from VM images and do not copy identities to another server.
- To operate an installed Laptop Connect desktop service on the same machine, add `--desktop` to status, login or device commands. The CLI server and desktop use different state directories.
- This preview includes native dependencies for the build machine's architecture. For another Linux architecture, build from source on that host using `npm ci`, `npm run build`, `./connector/build.sh` and `./pack-cli.sh`.

## Inbox and trash

Run `./laptop-connect-cli send DEVICE /absolute/path/to/file` to send an existing shared file to one paired device. Run `./laptop-connect-cli inbox` in a private terminal to see shared file paths. File offers expire after 24 hours or when the server restarts.

Use `./laptop-connect-cli trash` to list entry IDs, then `./laptop-connect-cli restore ENTRY` to restore an item to its original location. Restore requires the original folder to exist and the original name to be free. Only the local owner can permanently delete an entry with `./laptop-connect-cli purge ENTRY --permanent`.
