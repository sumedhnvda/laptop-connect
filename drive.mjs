import fs from 'node:fs/promises'
import { createReadStream, lstatSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { blocked, fail } from './files.mjs'

const EDGE_BYTES = 4096
const EDGE_THRESHOLD = 16384
const READ_HWM = 262144
const HASH_CONCURRENCY = Math.min(8, Math.max(4, availableParallelism()))

function visible(name) {
  if (
    blocked(name) ||
    name.startsWith('.') ||
    name.trim() !== name ||
    /[\\/\x00-\x1f\x7f]/.test(name) ||
    Buffer.byteLength(name) > 255
  )
    fail(400, 'Choose a visible name without slashes.')
  return name
}
function permitted(check) {
  if (!check()) fail(403, 'This operation is no longer allowed.')
}
function folder(lib, key) {
  if (typeof key !== 'string' || key.split('/').some((p) => p.startsWith('.')))
    fail(403, 'Choose a visible folder.')
  return lib.resolveSync(key)
}
async function digest(stream, check) {
  const h = createHash('sha256')
  for await (const buf of stream) {
    permitted(check)
    h.update(buf)
  }
  return h.digest('hex')
}

// Fast 8 KiB head+tail pre-fingerprint eliminates non-duplicate same-size files in O(1) I/O.
// Soundness invariant: fullHash(A) === fullHash(B) => size(A) === size(B) && edgeHash(A) === edgeHash(B).
async function edgeDigestHandle(handle, size, check) {
  permitted(check)
  const h = createHash('sha256')
  if (size <= EDGE_THRESHOLD) {
    return digest(handle.createReadStream({ highWaterMark: READ_HWM, autoClose: false }), check)
  }
  const head = Buffer.allocUnsafe(EDGE_BYTES)
  const tail = Buffer.allocUnsafe(EDGE_BYTES)
  const tailPos = size - EDGE_BYTES
  async function readFull(buf, pos) {
    let total = 0
    while (total < EDGE_BYTES) {
      const { bytesRead } = await handle.read(buf, total, EDGE_BYTES - total, pos + total)
      if (!bytesRead) break
      total += bytesRead
    }
    return total
  }
  const [r1, r2] = await Promise.all([readFull(head, 0), readFull(tail, tailPos)])
  permitted(check)
  h.update(head.subarray(0, r1))
  h.update(tail.subarray(0, r2))
  return h.digest('hex')
}

async function edgeFingerprintFile(filePath, size, check) {
  const handle = await fs.open(filePath, 'r')
  try {
    return await edgeDigestHandle(handle, size, check)
  } finally {
    await handle.close()
  }
}

async function edgeFingerprint(lib, key, size, check) {
  const { handle, stat } = await lib.open(key)
  try {
    return await edgeDigestHandle(handle, stat.size, check)
  } finally {
    await handle.close()
  }
}

async function fingerprint(lib, key, check) {
  const { handle } = await lib.open(key)
  try {
    return await digest(handle.createReadStream({ highWaterMark: READ_HWM, autoClose: false }), check)
  } finally {
    await handle.close()
  }
}

async function mapLimited(items, limit, fn) {
  const out = new Array(items.length)
  let idx = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++
      out[i] = await fn(items[i], i)
    }
  })
  await Promise.all(workers)
  return out
}

export async function duplicates(lib, key, check) {
  const map = new Map(),
    groups = []
  const { results } = await lib.list(key, false, '')
  for (const item of results)
    if (!item.dir) {
      if (!map.has(item.size)) map.set(item.size, [])
      map.get(item.size).push(item)
    }
  let budget = 2 ** 31,
    remaining = 1500
  for (const [size, files] of map) {
    if (files.length <= 1) continue
    // Stage 1: narrow candidates using 8 KiB head+tail hash before full SHA-256.
    if (size > EDGE_THRESHOLD) {
      if (files.length > remaining) {
        // Respect exact candidate limit even during pre-filter.
        const slice = files.slice(0, remaining)
        remaining = 0
        const edgeHashes = await mapLimited(slice, HASH_CONCURRENCY, (f) => edgeFingerprint(lib, f.path, size, check))
        const edgeBuckets = new Map()
        for (let i = 0; i < slice.length; i++) {
          const eh = edgeHashes[i]
          if (!edgeBuckets.has(eh)) edgeBuckets.set(eh, [])
          edgeBuckets.get(eh).push(slice[i])
        }
        for (const bucket of edgeBuckets.values()) {
          if (bucket.length < 2) continue
          const hashes = new Map()
          for (const f of bucket) {
            if ((budget -= f.size) < 0) return { groups, partial: true }
            const hash = await fingerprint(lib, f.path, check)
            if (!hashes.has(hash)) hashes.set(hash, [])
            const g = hashes.get(hash)
            g.push(f)
            if (g.length === 2) groups.push(g)
          }
        }
        return { groups, partial: true }
      }
      remaining -= files.length
      const edgeHashes = await mapLimited(files, HASH_CONCURRENCY, (f) => edgeFingerprint(lib, f.path, size, check))
      const edgeBuckets = new Map()
      for (let i = 0; i < files.length; i++) {
        const eh = edgeHashes[i]
        if (!edgeBuckets.has(eh)) edgeBuckets.set(eh, [])
        edgeBuckets.get(eh).push(files[i])
      }
      for (const bucket of edgeBuckets.values()) {
        if (bucket.length < 2) continue
        // Charge budget for full-hash candidates and hash all in-budget candidates before signaling partial.
        const toHash = []
        let hitBudget = false
        for (const f of bucket) {
          if (budget < f.size) {
            hitBudget = true
            break
          }
          budget -= f.size
          toHash.push(f)
        }
        if (toHash.length >= 2) {
          const fullHashes = await mapLimited(toHash, HASH_CONCURRENCY, (f) => fingerprint(lib, f.path, check))
          const hashes = new Map()
          for (let i = 0; i < toHash.length; i++) {
            const hash = fullHashes[i]
            if (!hashes.has(hash)) hashes.set(hash, [])
            const g = hashes.get(hash)
            g.push(toHash[i])
            if (g.length === 2) groups.push(g)
          }
        }
        if (hitBudget) return { groups, partial: true }
      }
    } else {
      const toHash = []
      let hitLimit = false
      for (const f of files) {
        if (budget < f.size || remaining <= 0) {
          hitLimit = true
          break
        }
        budget -= f.size
        remaining--
        toHash.push(f)
      }
      if (toHash.length >= 2) {
        const fullHashes = await mapLimited(toHash, HASH_CONCURRENCY, (f) => fingerprint(lib, f.path, check))
        const hashes = new Map()
        for (let i = 0; i < toHash.length; i++) {
          const hash = fullHashes[i]
          if (!hashes.has(hash)) hashes.set(hash, [])
          const g = hashes.get(hash)
          g.push(toHash[i])
          if (g.length === 2) groups.push(g)
        }
      }
      if (hitLimit) return { groups, partial: true }
    }
  }
  return { groups, partial: false }
}

async function writevAll(handle, buffers) {
  let pos = 0
  while (pos < buffers.length) {
    const { bytesWritten } = await handle.writev(pos ? buffers.slice(pos) : buffers)
    if (bytesWritten <= 0) fail(500, 'Upload write failed.')
    let left = bytesWritten
    while (pos < buffers.length && left >= buffers[pos].length) {
      left -= buffers[pos].length
      pos++
    }
    if (left > 0 && pos < buffers.length) buffers[pos] = buffers[pos].subarray(left)
  }
}

async function writeAtomicJson(targetPath, obj) {
  const tmp = targetPath + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(tmp, JSON.stringify(obj), { mode: 0o600, flag: 'wx' })
    await fs.rename(tmp, targetPath)
  } catch (e) {
    await fs.unlink(tmp).catch(() => {})
    throw e
  }
}

// Keep resumable data outside the library. Bind every checkpoint to a single
// pairing, immutable destination, size and source identity. Never append twice.
export function staging(dir) {
  const busy = new Set()
  const base = dir && path.join(dir, 'transfers')
  async function clean() {
    if (!base) return
    const names = await fs.readdir(base).catch(() => [])
    for (const name of names)
      if (/^[a-f0-9]{64}(\.done)?$/.test(name) && !busy.has(name.slice(0, 64))) {
        const p = path.join(base, name)
        const stat = await fs.stat(p).catch(() => null)
        if (stat && Date.now() - stat.mtimeMs > 7 * 86400000) await fs.unlink(p).catch(() => {})
      }
  }
  const timer = setInterval(() => clean().catch(() => {}), 3600000)
  timer.unref()
  clean().catch(() => {})
  async function part(lib, owner, key, params, req, check) {
    const id = params.get('id'),
      name = visible(params.get('name')),
      size = Number(params.get('size')),
      offset = Number(params.get('offset'))
    const sync = ['1', 'folder'].includes(params.get('sync')) ? params.get('sync') : ''
    if (
      !base ||
      !id ||
      !/^[-\w]{12,100}$/.test(id) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > size
    )
      fail(400, 'Invalid transfer.')
    folder(lib, key)
    const hash = createHash('sha256')
      .update(JSON.stringify([owner, lib.roots, id, key, name, size, sync]))
      .digest('hex')
    if (busy.has(hash)) fail(409, 'Another request is finishing this transfer.')
    busy.add(hash)
    const temp = path.join(base, hash)
    try {
      await fs.mkdir(base, { recursive: true, mode: 0o700 })
      const done = await fs.readFile(temp + '.done', 'utf8').catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      if (done) {
        try {
          return JSON.parse(done)
        } catch {
          // Recover cleanly if a prior crash left a corrupt receipt file.
          await fs.unlink(temp + '.done').catch(() => {})
        }
      }
      const chunks = []
      let length = 0
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (!buf.length) continue
        if ((length += buf.length) > 4194304 || offset + length > size) fail(413, 'Chunk too large.')
        chunks.push(buf)
      }
      if (req.complete === false) fail(400, 'Upload interrupted.')
      permitted(check)
      const f = await fs.open(temp, 'a+', 0o600)
      try {
        const current = (await f.stat()).size
        if (current !== offset) return { offset: current }
        if (length > 0) {
          const disk = await fs.statfs(base)
          if (disk.bavail * disk.bsize < 134217728 + length) fail(507, 'Free space on your laptop.')
          try {
            await writevAll(f, chunks)
            await f.datasync()
          } catch (e) {
            await f.truncate(current).catch(() => {})
            throw e
          }
        }
      } finally {
        await f.close()
      }
      if (offset + length < size) return { offset: offset + length }
      let result
      if (sync) {
        const matches = (await lib.list(key, false, '')).results.filter(
          (x) =>
            !x.dir &&
            x.size === size &&
            (sync !== 'folder' || x.name === name || x.name.replace(/ \(\d+\)(?=\.[^.]*$|$)/, '') === name),
        )
        if (matches.length) {
          const ordered = matches
            .sort((a, b) => Number(b.name === name) - Number(a.name === name))
            .slice(0, 100)
          const tempEdge = size > EDGE_THRESHOLD ? await edgeFingerprintFile(temp, size, check) : null
          let fullTempHash = null
          for (const file of ordered) {
            if (tempEdge !== null) {
              const candEdge = await edgeFingerprint(lib, file.path, size, check)
              if (candEdge !== tempEdge) continue
            }
            if (fullTempHash === null) {
              fullTempHash = await digest(createReadStream(temp, { highWaterMark: READ_HWM }), check)
            }
            if ((await fingerprint(lib, file.path, check)) === fullTempHash) {
              result = { ...file, duplicate: true }
              break
            }
          }
        }
      }
      if (!result) result = await lib.add(key, name, { stagedFile: temp }, check)
      await writeAtomicJson(temp + '.done', result)
      await fs.unlink(temp).catch(() => {})
      return result
    } finally {
      busy.delete(hash)
    }
  }
  return { part, close: () => clearInterval(timer) }
}

// Persistent atomic no-replace helper (~0.08ms/op vs ~40ms/spawn).
// Pins both parent directories with O_DIRECTORY|O_NOFOLLOW, verifies source is a regular file or directory
// (never a symlink or FIFO), and invokes Linux renameat2(..., RENAME_NOREPLACE).
const RELOCATE_PY = `import os,sys,stat,json,ctypes as c
lib=c.CDLL(None,use_errno=True)
def pin(p):
 d=os.path.dirname(p)
 fd=os.open(d,os.O_DIRECTORY|os.O_NOFOLLOW)
 if os.readlink('/proc/self/fd/'+str(fd))!=d:
  os.close(fd)
  raise OSError(1,'parent moved')
 return fd,os.fsencode(os.path.basename(p))
for line in sys.stdin:
 a=x=-1
 try:
  src,dst=json.loads(line)
  a,b=pin(src)
  st=os.lstat(b,dir_fd=a)
  if not (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode)):
   sys.stdout.write('{"errno":13}\\n');sys.stdout.flush();continue
  x,y=pin(dst)
  rc=lib.renameat2(a,b,x,y,1)
  err=c.get_errno() if rc else 0
  sys.stdout.write(json.dumps({"errno":err})+'\\n')
  sys.stdout.flush()
 except OSError as e:
  sys.stdout.write(json.dumps({"errno":e.errno or 1})+'\\n')
  sys.stdout.flush()
 finally:
  if a>=0: os.close(a)
  if x>=0: os.close(x)
`

let relocateWorker = null
let relocateQueue = Promise.resolve()

function getRelocateWorker() {
  if (relocateWorker && !relocateWorker.dead) return relocateWorker
  const proc = spawn('python3', ['-I', '-u', '-c', RELOCATE_PY], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  proc.unref()
  proc.stdin.unref?.()
  proc.stdout.unref?.()
  const rl = createInterface({ input: proc.stdout })
  const pending = []
  const w = {
    proc,
    dead: false,
    call(from, to) {
      return new Promise((resolve, reject) => {
        if (w.dead) return reject(new Error('worker dead'))
        pending.push({ resolve, reject })
        proc.stdin.write(JSON.stringify([from, to]) + '\n')
      })
    },
  }
  const failAll = () => {
    if (w.dead) return
    w.dead = true
    if (relocateWorker === w) relocateWorker = null
    rl.close()
    while (pending.length) pending.shift().reject(new Error('worker exited'))
  }
  rl.on('line', (line) => {
    const item = pending.shift()
    if (!item) return
    try {
      item.resolve(JSON.parse(line).errno)
    } catch (e) {
      item.reject(e)
    }
  })
  proc.once('error', failAll)
  proc.once('exit', failAll)
  relocateWorker = w
  return w
}

// Linux atomic no-replace also covers directories and competing local writers.
async function relocate(from, to, check) {
  permitted(check)
  const errno = await (relocateQueue = relocateQueue.then(
    () => getRelocateWorker().call(from, to),
    () => getRelocateWorker().call(from, to),
  )).catch(() => 1)
  if (errno) {
    fail(
      409,
      errno === 17
        ? 'That name is already in use.'
        : errno === 18
          ? 'Use Copy across drives.'
          : 'Could not move this item. Check the folder and permissions.',
    )
  }
}

async function trashDir(root, create = false) {
  const base = root + '/.lc-trash'
  if (create)
    await fs.mkdir(base, { mode: 0o700 }).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  if ((await fs.realpath(base)) !== base) fail(403, 'Trash is unavailable.')
  const st = await fs.lstat(base)
  if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077)
    fail(403, 'Trash needs a private directory.')
  return base
}
async function record(base, id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) fail(400, 'Invalid trash entry.')
  const p = base + '/' + id
  if ((await fs.realpath(p)) !== p || (await fs.realpath(p + '.json')) !== p + '.json')
    fail(403, 'Invalid trash entry.')
  return JSON.parse(await fs.readFile(p + '.json', 'utf8'))
}
export async function trashList(lib) {
  const items = []
  for (const [rootIndex, root] of lib.roots.entries()) {
    const base = await trashDir(root).catch(() => null)
    if (!base) continue
    for (const id of await fs.readdir(base))
      if (/^[a-f0-9-]{36}$/.test(id)) {
        const value = await record(base, id).catch(() => null)
        if (value) items.push({ ...value, id, rootIndex })
      }
  }
  return { items: items.sort((a, b) => b.removed - a.removed) }
}
export async function manage(lib, { op, path: key, name, dest, id, rootIndex }, check, admin = false) {
  permitted(check)
  if (op === 'restore' || op === 'purge') {
    if (!Number.isInteger(rootIndex) || !lib.roots[rootIndex] || typeof id !== 'string')
      fail(400, 'Select an item.')
    const base = await trashDir(lib.roots[rootIndex])
    const item = await record(base, id)
    const p = base + '/' + id
    if (op === 'purge') {
      if (!admin) fail(403, 'Empty trash on the laptop.')
      permitted(check)
      await fs.rm(p, { recursive: true })
    } else {
      const parent = path.dirname(item.path).split('/')
      parent[0] = String(rootIndex)
      const destParent = folder(lib, parent.join('/'))
      await relocate(p, destParent + '/' + visible(item.name), check)
      lib.invalidate?.(destParent)
    }
    await fs.unlink(p + '.json')
    return { ok: true }
  }
  if (typeof key !== 'string' || !key.includes('/')) fail(403, 'Shared roots cannot be modified.')
  const source = folder(lib, key),
    item = await lib.info(key)
  if (lib.roots.some((r) => r === source || r.startsWith(source + '/')))
    fail(403, 'Shared roots cannot be modified.')
  const files = []
  async function inspect(k, absPath) {
    permitted(check)
    if (files.length >= 10000) fail(413, 'Choose a smaller folder.')
    const st = lstatSync(absPath)
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) fail(403, 'Unsupported item.')
    const slash = k.lastIndexOf('/')
    const entry = {
      name: k.slice(slash + 1),
      path: k,
      dir: st.isDirectory(),
      size: st.isFile() ? st.size : 0,
      time: Math.floor(st.mtimeMs),
    }
    files.push(entry)
    if (entry.dir)
      for (const child of await fs.readdir(absPath)) {
        visible(child)
        await inspect(k + '/' + child, absPath + '/' + child)
      }
  }
  await inspect(key, source)
  if (op === 'trash') {
    const base = await trashDir(lib.roots[key.split('/')[0]], true)
    const p = base + '/' + randomUUID()
    await fs.writeFile(p + '.json', JSON.stringify({ ...item, removed: Date.now() }), {
      flag: 'wx',
      mode: 0o600,
    })
    try {
      await relocate(source, p, check)
      lib.invalidate?.(path.dirname(source))
    } catch (e) {
      await fs.unlink(p + '.json')
      throw e
    }
    return { ok: true }
  }
  if (!['rename', 'move', 'copy'].includes(op)) fail(400, 'Choose a file action.')
  const parent = op === 'rename' ? path.dirname(key) : dest
  const next = op === 'rename' ? visible(name) : visible(item.name)
  const base = folder(lib, parent)
  if (base === source || base.startsWith(source + '/')) fail(400, 'Choose a folder outside this item.')
  if (op !== 'copy') {
    await relocate(source, base + '/' + next, check)
    lib.invalidate?.(path.dirname(source))
    lib.invalidate?.(base)
    return { path: parent + '/' + next }
  }
  for (const f of files) {
    const dir = f.path === key ? parent : path.dirname(parent + '/' + next + f.path.slice(key.length))
    if (f.dir) await lib.add(dir, f.name, null, check)
    else {
      const { handle, stat } = await lib.open(f.path)
      try {
        await lib.add(dir, f.name, { copyFromFd: handle.fd, size: stat.size }, check)
      } finally {
        await handle.close()
      }
    }
  }
  return { ok: true }
}
