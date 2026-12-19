import fs from 'node:fs/promises'
import { constants, lstatSync, readdirSync, realpathSync, watch } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { mediaResponse } from './media.mjs'
import { pipeline } from 'node:stream/promises'

export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

// Keep local account data, key stores and app state out of the shared tree.
const privateNames = new Set(
  '.ssh .gnupg .aws .azure .kube .docker .npmrc .netrc .pki .password-store .config .local .cache .mozilla .var .t3 .codex .claude .gemini .android .git .git-credentials .bash_history .zsh_history .gradle .npm .gcloud .terraform .vscode .copilot .kde .opencode .dbus .gnome2 .authinfo .cargo .ollama .m2 .agents .nvm .bun .ipython .jupyter .dotnet .gitconfig .modal.toml'.split(
    ' ',
  ),
)
const blockedExts = new Set(['pem', 'key', 'p12', 'pfx', 'kdbx', 'jks', 'keystore', 'ovpn'])
const blockedIdPattern = /^id_(rsa|ed25519|ecdsa|dsa)($|\.)/
const skipDirs = new Set(['node_modules', '__pycache__', '.venv', '.next', 'venv', 'target'])
const priorityMediaDir = /^(pictures|videos|downloads|recordings|dcim)$/i
const MAX_DIR_CACHE = 4096
const MAX_DIR_WATCHES = 512

function truncateUtf8(str, maxBytes) {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(str) <= maxBytes) return str
  let bytes = 0
  let end = 0
  for (const ch of str) {
    const len = Buffer.byteLength(ch)
    if (bytes + len > maxBytes) break
    bytes += len
    end += ch.length
  }
  return str.slice(0, end)
}

export function dedupeName(name, n) {
  if (!n) return name
  const suffix = ' (' + n + ')'
  const suffixBytes = Buffer.byteLength(suffix)
  const ext = path.extname(name)
  const extBytes = Buffer.byteLength(ext)
  if (ext && extBytes + suffixBytes < 255) {
    const stem = name.slice(0, name.length - ext.length)
    const clipped = truncateUtf8(stem, 255 - suffixBytes - extBytes)
    if (clipped) return clipped + suffix + ext
  }
  return truncateUtf8(name, 255 - suffixBytes) + suffix
}

export function blocked(component) {
  if (typeof component !== 'string' || !component || component.includes('\0')) return true
  const c0 = component.charCodeAt(0)
  // Fast-path: check blocked extension first for non-dot files (skips regex & lowercase alloc on 99%+ of files).
  const dot = component.lastIndexOf('.')
  if (dot >= 0 && dot < component.length - 1) {
    const ext = component.slice(dot + 1).toLowerCase()
    if (blockedExts.has(ext)) return true
  }
  if (c0 === 46) {
    const name = component.toLowerCase()
    return (
      name === '.' ||
      name === '..' ||
      name === '.lc-trash' ||
      name === '.env' ||
      name.startsWith('.claude.json') ||
      name.startsWith('.env.') ||
      name.startsWith('.lc-part-') ||
      privateNames.has(name)
    )
  }
  if (c0 === 105 || c0 === 73) {
    if (blockedIdPattern.test(component.toLowerCase())) return true
  } else if (c0 === 99 || c0 === 67 || c0 === 115 || c0 === 83) {
    const name = component.toLowerCase()
    if (name === 'credentials.json' || name === 'secret.json' || name === 'secrets.json') return true
  }
  return false
}

const media = Object.assign(Object.create(null), {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  '3gp': 'video/3gpp',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  opus: 'audio/ogg',
  pdf: 'application/pdf',
})

export function mediaType(name) {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return 'application/octet-stream'
  return media[name.slice(dot + 1).toLowerCase()] || 'application/octet-stream'
}

export function encodeDispositionFilename(name) {
  return encodeURIComponent(name).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

export function parseRange(header, size) {
  if (!header) return { ok: true, partial: false, start: 0, end: size - 1 }
  if (typeof header !== 'string' || size <= 0) return { ok: false }
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (!m[1] && !m[2])) return { ok: false }
  let start = 0,
    end = size - 1
  if (!m[1]) {
    const suffix = Number(m[2])
    if (Number.isNaN(suffix) || suffix <= 0) return { ok: false }
    start = suffix >= size ? 0 : size - suffix
  } else {
    start = Number(m[1])
    if (!Number.isSafeInteger(start) || start < 0) return { ok: false }
    if (m[2]) {
      const reqEnd = Number(m[2])
      if (!Number.isSafeInteger(reqEnd) && reqEnd !== Infinity) {
        // Large finite digits beyond MAX_SAFE_INTEGER clamp to end of file per RFC 9110.
        if (Number.isNaN(reqEnd) || reqEnd < 0) return { ok: false }
      }
      end = Math.min(end, reqEnd)
    }
  }
  if (start > end || start >= size) return { ok: false }
  return { ok: true, partial: true, start, end }
}

function getMediaKind(name) {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  const mime = media[name.slice(dot + 1).toLowerCase()]
  if (!mime) return ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  return ''
}

export async function library(paths) {
  const roots = await Promise.all(
    paths.map(async (p) => {
      if (typeof p !== 'string' || !path.isAbsolute(p))
        throw new Error('Choose a readable personal folder as your library.')
      const root = await fs.realpath(p)
      if (root === '/' || root.split('/').slice(1).some(blocked) || !(await fs.stat(root)).isDirectory())
        throw new Error('Choose a readable personal folder as your library.')
      return root
    }),
  )
  const places = roots.map((root, i) => ({
    name: i ? path.basename(root) : 'Home',
    path: String(i),
    dir: true,
  }))

  // Bounded LRU cache of directory structures, validated via directory (mtime, ctime, ino, nlink)
  // AND kernel inotify watches (catching even same-tick external renames).
  // File stats and full path strings are computed lazily ONLY for entries actually returned.
  const dirCache = new Map()
  const watchers = new Map()
  function unwatchDir(dir) {
    const w = watchers.get(dir)
    if (w) {
      watchers.delete(dir)
      try {
        w.close()
      } catch {}
    }
  }
  function watchDir(dir) {
    if (watchers.has(dir) || watchers.size >= MAX_DIR_WATCHES) return
    try {
      const w = watch(dir, { persistent: false }, () => {
        dirCache.delete(dir)
      })
      w.on('error', () => {
        dirCache.delete(dir)
        unwatchDir(dir)
      })
      watchers.set(dir, w)
    } catch {
      // Fallback gracefully when inotify watch limit is reached or unsupported.
    }
  }
  function setDirCache(dir, entry) {
    if (dirCache.has(dir)) dirCache.delete(dir)
    dirCache.set(dir, entry)
    if (dirCache.size > MAX_DIR_CACHE) {
      const oldest = dirCache.keys().next().value
      dirCache.delete(oldest)
      unwatchDir(oldest)
    }
  }

  function statEntry(dir, e) {
    try {
      const st = lstatSync(dir + '/' + e.name)
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
        e.valid = false
      } else {
        e.valid = true
        e.isDir = st.isDirectory()
        e.isFile = st.isFile()
        e.size = e.isFile ? st.size : 0
        e.time = Math.floor(st.mtimeMs)
      }
    } catch {
      e.valid = false
    }
    return e.valid
  }

  function invalidate(dir) {
    if (typeof dir === 'string') dirCache.delete(dir)
    else dirCache.clear()
  }

  function close() {
    for (const w of watchers.values()) {
      try {
        w.close()
      } catch {}
    }
    watchers.clear()
    dirCache.clear()
  }

  function readDirCached(dir) {
    const dirStat = lstatSync(dir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      const err = new Error('Not a directory')
      err.code = dirStat.isSymbolicLink() ? 'ELOOP' : 'ENOTDIR'
      throw err
    }
    const cached = dirCache.get(dir)
    if (
      cached &&
      cached.mtimeMs === dirStat.mtimeMs &&
      cached.ctimeMs === dirStat.ctimeMs &&
      cached.ino === dirStat.ino &&
      cached.nlink === dirStat.nlink
    ) {
      // Promote LRU only when cache is past half capacity to avoid unnecessary Map churn on hot scans.
      if (dirCache.size > MAX_DIR_CACHE >> 1) {
        dirCache.delete(dir)
        dirCache.set(dir, cached)
      }
      return cached
    }

    // Attach watch BEFORE readdirSync so no kernel event between scan and watch attach is missed.
    watchDir(dir)
    const dirents = readdirSync(dir, { withFileTypes: true })
    const entries = []
    const subdirs = []
    const mediaEntries = []
    const lowerParts = []
    for (let i = 0; i < dirents.length; i++) {
      const d = dirents[i]
      const n = d.name
      if (blocked(n)) continue
      const isDir = d.isDirectory()
      const isFile = !isDir && d.isFile()
      if (!isDir && !isFile) continue
      const lower = n.toLowerCase()
      const hidden = n.charCodeAt(0) === 46 // '.'
      const mediaKind = isFile ? getMediaKind(n) : ''
      const entry = {
        name: n,
        lower,
        hidden,
        isDir,
        isFile,
        skipSubdir: isDir && skipDirs.has(n),
        priorityMedia: isDir && priorityMediaDir.test(n),
        mediaKind,
        size: 0,
        time: 0,
        valid: true,
      }
      entries.push(entry)
      lowerParts.push(lower)
      if (isDir && !entry.skipSubdir) subdirs.push(entry)
      if (mediaKind) mediaEntries.push(entry)
    }
    const snapshot = {
      mtimeMs: dirStat.mtimeMs,
      ctimeMs: dirStat.ctimeMs,
      ino: dirStat.ino,
      nlink: dirStat.nlink,
      rawCount: dirents.length,
      entries,
      subdirs,
      mediaEntries,
      // Single joined string allows V8 SIMD indexOf to skip non-matching directories in O(1) JS work.
      lowerBlob: lowerParts.length ? '\0' + lowerParts.join('\0') + '\0' : '',
    }
    setDirCache(dir, snapshot)
    return snapshot
  }

  function resolveSync(key) {
    if (typeof key !== 'string') fail(400, 'Choose a folder.')
    const slash = key.indexOf('/')
    const index = slash === -1 ? key : key.slice(0, slash)
    if (!/^\d+$/.test(index)) fail(403, 'This location is private.')
    const root = roots[index]
    if (!root) fail(403, 'This location is private.')
    if (slash === -1) return root
    const parts = key.slice(slash + 1).split('/')
    for (let i = 0; i < parts.length; i++) {
      if (blocked(parts[i])) fail(403, 'This location is private.')
    }
    const target = root + '/' + parts.join('/')
    // Do not traverse links, including links to a different shared directory.
    if (realpathSync(target) !== target) fail(403, 'Links are excluded.')
    return target
  }

  async function resolve(key) {
    return resolveSync(key)
  }

  function item(key, stat) {
    if (!stat.isFile() && !stat.isDirectory()) fail(403, 'Unsupported item.')
    const slash = key.lastIndexOf('/')
    return {
      name: slash !== -1 ? key.slice(slash + 1) : places[key].name,
      path: key,
      dir: stat.isDirectory(),
      size: stat.isFile() ? stat.size : 0,
      time: Math.floor(stat.mtimeMs),
    }
  }

  async function info(key) {
    const target = resolveSync(key)
    return item(key, lstatSync(target))
  }

  async function list(key, hidden, query, signal, filter = '') {
    const mediaOnly = filter === 'image' || filter === 'video' || filter === 'media'
    const recursive = !!query || mediaOnly
    const maxResults = mediaOnly ? 2500 : 400
    const target = resolveSync(key)

    // Fast path for non-recursive single-directory listing (exact live stats on every entry).
    if (!recursive) {
      const snap = readDirCached(target)
      const results = []
      const prefix = target + '/'
      const keyPrefix = key + '/'
      let skipped = 0
      for (let i = 0; i < snap.entries.length; i++) {
        if (signal?.aborted) return { results, partial: true, skipped }
        const e = snap.entries[i]
        if (!hidden && e.hidden) continue
        try {
          const st = lstatSync(prefix + e.name)
          if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) continue
          e.valid = true
          e.isDir = st.isDirectory()
          e.isFile = st.isFile()
          e.size = e.isFile ? st.size : 0
          e.time = Math.floor(st.mtimeMs)
          results.push({
            name: e.name,
            path: keyPrefix + e.name,
            dir: e.isDir,
            size: e.size,
            time: e.time,
          })
        } catch {
          skipped++
        }
      }
      return { results, partial: false, skipped }
    }

    const qDirs = mediaOnly ? roots.slice() : [target]
    const qParents = mediaOnly ? roots.map((_, i) => String(i)) : [key]
    let qHead = 0
    const results = []
    const now = Date.now()
    const until = now + 6000
    let lastYield = now
    let count = 0,
      skipped = 0,
      partial = false,
      dirsVisited = 0

    while (qHead < qDirs.length) {
      if (signal?.aborted) {
        partial = true
        break
      }
      if (count > 60000 || Date.now() > until) {
        partial = true
        break
      }
      const dir = qDirs[qHead]
      const parent = qParents[qHead++]
      // Yield to the event loop when a scan spans >4ms so concurrent streaming/API stays responsive without stalling sub-ms cached searches.
      if ((++dirsVisited & 63) === 0 && Date.now() - lastYield >= 4) {
        await new Promise((r) => setImmediate(r))
        lastYield = Date.now()
        if (signal?.aborted) {
          partial = true
          break
        }
      }
      let snap
      try {
        snap = readDirCached(dir)
      } catch (e) {
        if (e.code === 'ELOOP') continue
        if (parent === key) throw e
        skipped++
        continue
      }
      count += snap.rawCount

      // Enqueue subdirectories (root media scan visits Pictures/Videos/Downloads/Recordings/DCIM first).
      const subdirs = snap.subdirs
      if (subdirs.length) {
        const dirPrefix = dir + '/'
        const parentPrefix = parent + '/'
        if (mediaOnly && !parent.includes('/')) {
          for (let i = 0; i < subdirs.length; i++) {
            const d = subdirs[i]
            if (d.priorityMedia && (hidden || !d.hidden)) {
              qDirs.push(dirPrefix + d.name)
              qParents.push(parentPrefix + d.name)
            }
          }
          for (let i = 0; i < subdirs.length; i++) {
            const d = subdirs[i]
            if (!d.priorityMedia && (hidden || !d.hidden)) {
              qDirs.push(dirPrefix + d.name)
              qParents.push(parentPrefix + d.name)
            }
          }
        } else {
          for (let i = 0; i < subdirs.length; i++) {
            const d = subdirs[i]
            if (hidden || !d.hidden) {
              qDirs.push(dirPrefix + d.name)
              qParents.push(parentPrefix + d.name)
            }
          }
        }
      }

      // Skip scanning entries entirely when SIMD blob check proves zero substring matches.
      if (query && !snap.lowerBlob.includes(query)) {
        if (count > 60000 || Date.now() > until) {
          if (qHead < qDirs.length) partial = true
          break
        }
        continue
      }

      const candidates = mediaOnly ? snap.mediaEntries : snap.entries
      const parentPrefix = parent + '/'
      for (let i = 0; i < candidates.length; i++) {
        const e = candidates[i]
        if (!hidden && e.hidden) continue
        if (query && !e.lower.includes(query)) continue
        if (mediaOnly && filter !== 'media' && e.mediaKind !== filter) continue
        if (!statEntry(dir, e)) {
          skipped++
          continue
        }
        if (results.length >= maxResults) {
          partial = true
          return { results, partial, skipped }
        }
        results.push({
          name: e.name,
          path: parentPrefix + e.name,
          dir: e.isDir,
          size: e.size,
          time: e.time,
        })
      }
      if (count > 60000 || Date.now() > until) {
        if (qHead < qDirs.length) partial = true
        break
      }
    }
    return { results, partial, skipped }
  }

  async function open(key) {
    const target = await resolve(key)
    const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || (await fs.realpath('/proc/self/fd/' + handle.fd)) !== target)
        fail(403, 'This item is unavailable.')
      return { handle, stat, target }
    } catch (e) {
      await handle.close()
      throw e
    }
  }
  // Pin the checked directory while receiving data. Only publish completed
  // files, with exclusive creation even when two uploads choose the same name.
  async function add(key, name, source, allowed) {
    if (
      blocked(name) ||
      name.trim() !== name ||
      name.startsWith('.') ||
      /[\\/\x00-\x1f\x7f]/.test(name) ||
      Buffer.byteLength(name) > 255
    )
      fail(400, 'Choose a visible name without slashes or control characters.')
    const target = resolveSync(key)
    if (key.split('/').some((p) => p.startsWith('.'))) fail(403, 'Choose a visible folder.')
    const dir = await fs.open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    const base = '/proc/self/fd/' + dir.fd
    let tmp
    async function check() {
      if ((await fs.realpath(base)) !== target || !allowed()) fail(403, 'Upload access is unavailable.')
    }
    try {
      await check()
      if (!source) {
        await fs.mkdir(base + '/' + name, { mode: 0o700 })
        return { path: key + '/' + name, name, dir: true }
      }
      let size = 0
      let publishSource = null
      if (source && typeof source === 'object' && typeof source.copyFromFd === 'number') {
        size = source.size
        const disk = await fs.statfs(base)
        if (disk.bavail * disk.bsize < 128 * 1024 * 1024 + size)
          fail(507, 'Free some space on the laptop and retry.')
        const temp = base + '/.lc-part-' + randomUUID()
        tmp = temp
        // Use kernel FICLONE CoW reflink (O(1) on Btrfs/XFS) or copy_file_range from the verified open fd.
        await fs.copyFile('/proc/self/fd/' + source.copyFromFd, temp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        await fs.chmod(temp, 0o600)
        const h = await fs.open(temp, 'r+')
        try {
          await h.datasync()
        } finally {
          await h.close()
        }
        publishSource = temp
      } else if (source && typeof source === 'object' && typeof source.stagedFile === 'string') {
        const st = await fs.lstat(source.stagedFile)
        if (!st.isFile()) fail(400, 'Invalid staged file.')
        size = st.size
        const dirSt = await dir.stat()
        if (st.dev === dirSt.dev) {
          // Same filesystem: publish directly via O(1) hardlink (no second copy or fsync).
          await fs.chmod(source.stagedFile, 0o600)
          publishSource = source.stagedFile
        } else {
          // Cross-filesystem: use kernel copy_file_range / FICLONE reflink into exclusive temp file.
          const disk = await fs.statfs(base)
          if (disk.bavail * disk.bsize < 128 * 1024 * 1024 + size)
            fail(507, 'Free some space on the laptop and retry.')
          const temp = base + '/.lc-part-' + randomUUID()
          tmp = temp
          await fs.copyFile(source.stagedFile, temp, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
          await fs.chmod(temp, 0o600)
          const h = await fs.open(temp, 'r+')
          try {
            await h.datasync()
          } finally {
            await h.close()
          }
          publishSource = temp
        }
      } else {
        const temp = base + '/.lc-part-' + randomUUID()
        const handle = await fs.open(temp, 'wx', 0o600)
        tmp = temp
        publishSource = temp
        try {
          let checkAt = 0
          const WRITE_FLUSH = 262144
          const MAX_IOV = 256
          let pending = []
          let pendingBytes = 0
          async function flush() {
            if (!pendingBytes) return
            if (!allowed()) fail(403, 'Upload access is unavailable.')
            const batch = pending
            pending = []
            pendingBytes = 0
            let pos = 0
            while (pos < batch.length) {
              const { bytesWritten } = await handle.writev(pos ? batch.slice(pos) : batch)
              if (bytesWritten <= 0) fail(500, 'Upload write failed.')
              let left = bytesWritten
              while (pos < batch.length && left >= batch[pos].length) {
                left -= batch[pos].length
                pos++
              }
              if (left > 0 && pos < batch.length) batch[pos] = batch[pos].subarray(left)
            }
          }
          for await (const chunk of source) {
            if (!allowed()) fail(403, 'Upload access is unavailable.')
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            if (!buf.length) continue
            if (size >= checkAt) {
              const disk = await fs.statfs(base)
              if (disk.bavail * disk.bsize < 128 * 1024 * 1024)
                fail(507, 'Free some space on the laptop and retry.')
              checkAt = size + 8 * 1024 * 1024
            }
            pending.push(buf)
            pendingBytes += buf.length
            size += buf.length
            if (pendingBytes >= WRITE_FLUSH || pending.length >= MAX_IOV) await flush()
          }
          if (source.complete === false) fail(400, 'Upload interrupted.')
          await flush()
          await handle.datasync()
        } finally {
          await handle.close()
        }
      }
      let taken = null
      for (let n = 0; n < 1000; n++) {
        const next = dedupeName(name, n)
        if (taken && taken.has(next)) continue
        await check()
        try {
          await fs.link(publishSource, base + '/' + next)
          return { name: next, path: key + '/' + next, dir: false, size }
        } catch (e) {
          if (e.code !== 'EEXIST') throw e
          if (!taken) taken = new Set(await fs.readdir(base))
        }
      }
      fail(409, 'Choose a different file name.')
    } catch (e) {
      if (e.code === 'EEXIST') fail(409, 'That name is already in use.')
      if (e.code === 'ENOSPC' || e.code === 'EDQUOT') fail(507, 'The laptop is out of space.')
      if (e.code === 'ENAMETOOLONG') fail(400, 'Choose a shorter name.')
      if (e.code === 'EROFS' || e.code === 'EOPNOTSUPP' || e.code === 'EPERM')
        fail(403, 'Choose a writable laptop folder that supports adding files.')
      throw e
    } finally {
      if (tmp) await fs.unlink(tmp).catch(() => {})
      await dir.close()
      dirCache.delete(target)
    }
  }
  return { places, roots, info, list, open, add, resolveSync, invalidate, close }
}

export async function sendFile(lib, key, action, req, res) {
  const { handle, stat, target } = await lib.open(key)
  try {
    const name = path.basename(target)
    const type = mediaType(name)
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    if (action !== 'file' && action !== 'download') {
      try {
        return await mediaResponse(action, { handle, stat }, type, req, res)
      } catch {
        fail(422, 'Preview unavailable. Try the original file.')
      }
    }
    const version = '"' + [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('-') + '"'
    if (req.headers['if-match'] && req.headers['if-match'] !== version)
      fail(412, 'The file changed. Download it again.')
    res.setHeader('ETag', version)
    if (action === 'file' && !req.headers.range && req.headers['if-none-match'] === version) {
      res.setHeader('Cache-Control', 'private, no-cache')
      res.writeHead(304)
      return res.end()
    }
    const parsed = parseRange(req.headers.range, stat.size)
    res.setHeader('Accept-Ranges', 'bytes')
    if (!parsed.ok) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size })
      return res.end()
    }
    const { start, end, partial } = parsed
    if (partial) {
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + stat.size)
    }
    const attachment = action === 'download' || type === 'application/octet-stream'
    res.writeHead(partial ? 206 : 200, {
      'Content-Type': attachment ? 'application/octet-stream' : type,
      'Content-Disposition':
        (attachment ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeDispositionFilename(name),
      'Content-Length': stat.size ? end - start + 1 : 0,
    })
    if (req.method === 'HEAD' || !stat.size) return res.end()
    await pipeline(handle.createReadStream({ start, end, highWaterMark: 262144, autoClose: false }), res)
  } finally {
    await handle.close()
  }
}
