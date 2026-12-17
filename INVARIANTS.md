# Foldway Formal Invariants & Counterexample Audit

This document catalogs every implicit safety, liveness, coherence, and authorization invariant in Foldway, presents a formal proof sketch for each, records every counterexample discovered during static and property-based verification, and maps each invariant to its executable property test in [tests/properties.test.mjs](tests/properties.test.mjs) and [connector/main_test.go](connector/main_test.go).

---

## 1. Filesystem Confinement & Symlink Exclusion (`I1`)

**Invariant:** For every key $k$ passed to `library(roots).{info, list, open, add}` and `drive.manage`:
1. Every resolved path $p$ satisfies $\exists i \in [0, |\text{roots}|) : p = r_i \lor p \text{ starts with } r_i + \text{"/"}$.
2. Every path component $c$ satisfies $\neg\text{blocked}(c)$ (case-insensitively), $c \notin \{\text{""}, \text{"."}, \text{".."}\}$, and $\text{"\0"} \notin c$.
3. No symbolic link, FIFO, socket, or device node is ever listed, opened, read, written, copied, renamed, moved, or trashed (even intra-root symlinks).

**Proof Sketch:**
- Root validation (`files.mjs:149-158`) canonicalizes every $r_i = \text{realpath}(p_i)$ and rejects $r_i = \text{"/"}$, non-directories, or any $r_i$ containing a blocked component.
- `resolveSync(k)` (`files.mjs:261-277`) requires canonical decimal index $i$ (`/^\d+$/`) with $r_i \in \text{roots}$ (rejecting leading zeros `'00'`, negatives, and prototype keys), checks $\neg\text{blocked}(c)$ for all components, constructs $t = r_i + \text{"/"} + \text{parts}$, and enforces $\text{realpath}(t) = t$. Since `realpath` resolves all symlinks and `..` segments, equality proves no prefix or leaf is a symlink.
- `open(k)` (`files.mjs:437-449`) closes TOCTOU by opening with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, then verifying `fstat(fd).isFile()` and `realpath(/proc/self/fd/<fd>) === target`.
- `add(k, ...)` (`files.mjs:452-550`) pins the parent directory with `O_DIRECTORY | O_NOFOLLOW`, addresses temp and final paths through `/proc/self/fd/<dir.fd>/...`, re-verifies `realpath(base) === target` before every `link()` attempt, and publishes via exclusive `fs.link()` (never clobbering).
- `relocate(from, to)` (`drive.mjs:263-315`) pins both parent directories with `O_DIRECTORY | O_NOFOLLOW`, verifies `/proc/self/fd/<fd> == parent`, checks `fstatat(src_dir_fd, name, AT_SYMLINK_NOFOLLOW)` is strictly `S_ISREG` or `S_ISDIR`, and executes atomic `renameat2(..., RENAME_NOREPLACE)`.

**Counterexamples Found & Fixed:**
- **C1 (`drive.mjs` `relocate` symlink swap TOCTOU):** Previously `relocate()` pinned parent directories but did not `lstat` the source leaf inside the pinned `dir_fd`, allowing a symlink swapped in between `inspect()` and `relocate()` to be moved/trashed. **Fix:** Added `os.lstat(b, dir_fd=a)` requiring `S_ISREG || S_ISDIR` inside the atomic helper before `renameat2`.
- **C2 (Test harness `TMPDIR` under `.t3`):** When `TMPDIR` lies under a blocked directory (e.g. `~/.t3/...`), `library()` correctly rejects the root as private. **Verified in P1 & P10/P11.**

**Tests:** `P1`, `P10`, `P11`, `P13`.

---

## 2. Zero-Staleness Directory & Metadata Cache Coherence (`I2`)

**Invariant:** Immediately after any local or API-driven mutation $M \in \{\text{write, overwrite, unlink, mkdir, upload, rename, move, copy, trash, restore, purge}\}$, `lib.list()` returns exact current directory membership and exact live `(size, time, dir)` metadata, and never surfaces a newly substituted symlink.

**Counterexamples Found & Fixed:**
- **C3 (`files.mjs` `STAT_FRESH_MS = 2000` stale overwrite / symlink window):** Previously `statEntry()` skipped `lstatSync` for 2,000 ms after a prior scan. Overwriting an existing file in place does **not** change parent directory `mtime`/`ctime`, causing `dirCache` to hit and `statEntry` to return stale `size` and `time` for 2 seconds (and a same-tick unlink+symlink swap to leak into `list()`). **Fix:** Removed the blind 2,000 ms `STAT_FRESH_MS` cache; `statEntry()` always runs live `lstatSync` on matched candidates only (sub-millisecond for search/media results, zero staleness).
- **C4 (`drive.mjs` coarse-mtime same-tick staleness after `manage()`):** Linux filesystem timestamps (`ext4`/`btrfs`/`tmpfs`) use coarse jiffy ticks (~1–4 ms). Running `list()` and `manage({ op: 'rename'|'move'|'trash'|'restore' })` within the same tick left directory `mtimeMs`/`ctimeMs` equal, causing `dirCache` to return deleted/old names. **Fix:** Added `ino` + `nlink` validation to `dirCache` AND exported `lib.invalidate(dir)` called by `drive.mjs` on both source and destination parent directories after every `relocate()`.

**Proof Sketch:** Every cache hit on `dirCache` requires matching `(mtimeMs, ctimeMs, ino, nlink)` AND every server-side mutation explicitly deletes affected parent keys from `dirCache`. Every returned item's `(size, time, isFile, isDir, !isSymbolicLink)` comes from a live `lstatSync` call in the current invocation.

**Tests:** `P2`, `P13`.

---

## 3. Two-Stage Duplicate Detection Equivalence (`I3`)

**Invariant:** For any directory $D$ within scan budget, the two-stage algorithm `duplicates(lib, key, check)` (grouping by exact `size`, then 8 KiB head+tail `edgeDigest` for `size > 16384`, then full SHA-256) returns the **exact same partition of duplicate file groups** as naive all-pairs full SHA-256:
$$\text{Groups}_{\text{2-stage}}(D) = \text{Groups}_{\text{SHA256}}(D).$$

**Proof:**
Let $A, B \in D$ be two regular files.
- **No false negatives ($\text{SHA256}(A) = \text{SHA256}(B) \implies$ grouped together):** Under SHA-256 collision resistance, $\text{SHA256}(A) = \text{SHA256}(B) \iff \text{bytes}(A) = \text{bytes}(B)$. Equal byte sequences have identical length $|A| = |B|$, identical first 4,096 bytes $A[0..4096) = B[0..4096)$, and identical last 4,096 bytes $A[|A|-4096..|A|) = B[|B|-4096..|B|)$. Therefore $\text{edgeDigest}(A) = \text{edgeDigest}(B)$, so $A$ and $B$ fall into the same Stage-1 bucket and both proceed to Stage-2 full SHA-256.
- **No false positives:** A group is emitted only when Stage-2 full SHA-256 hashes match.
- Thus $\text{Groups}_{\text{2-stage}}(D) = \text{Groups}_{\text{SHA256}}(D)$ identically, while rejecting non-duplicate same-size files in $O(1)$ I/O (8 KiB instead of $|A|$).

**Tests:** `P12` (randomized oracle equivalence against brute-force full SHA-256 across files differing only in head, only in tail, only in middle, and exact duplicates).

---

## 4. Resumable Transfer Monotonicity, Isolation & Crash Atomicity (`I4`)

**Invariant:** For every resumable upload `staging().part(lib, owner, key, params, req, check)`:
1. **Isolation:** Staging key $H = \text{SHA256}(\text{JSON}([owner, roots, id, key, name, size, sync]))$ binds every partial buffer and `.done` receipt to a single authenticated peer, root set, destination folder, filename, total size, and sync mode.
2. **Idempotence & Monotonicity:** Committed offset $o$ never exceeds `size`, never appends duplicate chunks (`current !== offset` returns `{ offset: current }` without writing), and retries after completion replay the `.done` receipt without creating duplicate files.
3. **Truncation & Crash Safety:** An aborted/incomplete request (`req.complete === false`) never advances $o$. Persisted receipts (`.done`) and pairing stores (`phones.json`, `folders.json`, `config.json`) are written via temp-file + atomic `rename(2)` with mode `0o600`.

**Counterexamples Found & Fixed:**
- **C5 (`drive.mjs:120` missing `req.complete === false` check):** Unlike `lib.add()`, `staging().part()` did not check `req.complete === false` after reading the request stream, allowing an abruptly truncated stream to commit a partial offset. **Fix:** Reject with `400 Upload interrupted.` whenever `req.complete === false`.
- **C6 (`drive.mjs:158` non-atomic `.done` receipt):** Writing `temp + '.done'` directly with `fs.writeFile` risked half-written JSON on crash, permanently causing `500 SyntaxError` on retries. **Fix:** Atomic `writeAtomicJson()` (`O_EXCL` temp + `rename`) plus automatic recovery if a corrupt `.done` file is encountered.
- **C7 (`pairing.mjs:19` missing `manage` coercion & `key` validation):** `pairedDevices.load()` coerced `uploads` to boolean but did not coerce `manage: d.manage === true` or reject corrupted non-string `key` values. **Fix:** Coerce both `uploads` and `manage` strictly via `=== true` and filter malformed `key` entries.

**Tests:** `P10`, `P11`, `P12`.

---

## 5. Media ETag Soundness, Byte-LRU Accounting & Singleflight Liveness (`I5`)

**Invariant:**
1. **ETag Soundness:** For derived media (`thumb`, `screen`, `frame`, `playlist`, `segment`), `ETag` encodes `(action, dev, ino, mtimeMs, ctimeMs, size[, part|frame])`, and `parseSegmentPart(raw, dur, chunk) >= 0` implies `String(segment) === raw` (canonical key uniqueness; no leading-zero cache amplification).
2. **LRU Bounds:** After every `get`/`set`, $\text{used} = \sum_{v \in \text{map}} |v| \le \text{maxBytes}$ and $|\text{map}| \le \text{maxItems}$.
3. **Pool & Singleflight Liveness:** Active workers never exceed `limit`; disconnected waiters are evicted immediately in $O(1)$; $N$ concurrent identical requests execute the producer at most once; aborting all callers cancels the underlying subprocess (`SIGKILL`).

**Counterexamples Found & Fixed:**
- **C8 (`media.mjs:235` missing `mtimeMs` in ETag ID):** Previously `id` omitted `stat.mtimeMs`, risking stale `304` on FUSE/exFAT/vfat mounts where `ctimeMs` may not advance independently on writes. **Fix:** Included `stat.mtimeMs` in `id` (matching `files.mjs:567`).
- **C9 (`media.mjs:263,345` wasted decode on valid `If-None-Match` after LRU eviction):** Previously `304` shortcut required `cache.has(key)`, causing full `sharp`/`ffmpeg` re-decodes only to discard the bytes and return `304`. **Fix:** Return `304` immediately after file identity (`dev-ino-mtimeMs-ctimeMs-size`) and parameter validation match `etag`.

**Tests:** `P4`, `P5`, `P6`, `P11`, `P14`.

---

## 6. RFC 9110 Range Parsing & RFC 5987 Header Safety (`I6`)

**Invariant:**
- `parseRange(header, size)` returns `{ ok: true, partial: true, start, end }` if and only if $0 \le \text{start} \le \text{end} < \text{size}$ and `header` is a single valid RFC 9110 `bytes=` specifier (rejecting `bytes=-`, `bytes=-0`, multi-ranges, reversed ranges, and any range on `size === 0`).
- `encodeDispositionFilename(s)` never emits CR, LF, quotes, semicolons, slashes, or RFC 5987 delimiters (`! ' ( ) *`), and satisfies $\text{decodeURIComponent}(\text{encodeDispositionFilename}(s)) = s$ for all valid UTF-8 strings $s$.

**Tests:** `P3`, `P11`.

---

## 7. Authentication, Capability Isolation & Connector Identity (`I7`)

**Invariant:**
1. **Owner-Only Mesh (`connector/main.go`):** Every request forwarded to the laptop service must originate from an untagged Tailscale node belonging to `owner` (`peer.Node.User == owner && peer.UserProfile.ID == owner && peer.Node.StableID != ""`). Client-supplied `X-LC-Device` headers are unconditionally overwritten. Per-connection `WhoIs` caching is scoped strictly to a single live TCP connection (`ConnContext`) with a bounded 10-second TTL.
2. **Pairing & Approval Protocol (`server.mjs`):**
   - One-time QR tokens succeed for at most 1 concurrent caller.
   - 6-digit codes are comparison-only; claiming requires the 256-bit random `claim` bound to `peer`.
   - Write operations (`upload`, `mkdir`, `part`, `copy`) require `uploads === true`; destructive/mutating operations (`rename`, `move`, `trash`, `restore`) require `manage === true`; `purge` additionally requires `admin === true` (desktop-only, never reachable by phones).
   - Revoking `uploads` or `manage` immediately destroys in-flight `POST` streams for that device.
   - Changing shared roots atomically invalidates all pairings (via `pairedDevices` SHA-256 scope hash over `{ roots, mode }`).

**Tests:** `P7`, `P8`, `P9`, `P10`, `connector/main_test.go` (`TestPrivateLink`, `TestConnAuthCacheAndExpiry`), `connector/phone/main_test.go`.

---

## 8. Client Natural Sort Total-Order & Extension Parity (`I8`)

**Invariant:**
- Client `ext(name)` matches server `path.extname(name)` (minus leading dot, lowercased) on all filenames, including dotfiles (`.bashrc` -> `""`) and trailing dots (`foo.` -> `""`).
- Client `naturalKey(s)` induces a strict weak ordering (irreflexive, asymmetric, transitive) over all ASCII filenames with numbers $\le 90$ digits, matching `Intl.Collator({ numeric: true, sensitivity: 'base' })` on alphanumeric filenames.

**Tests:** `P8`, `P14`.
