import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { blocked, fail } from './files.mjs'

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
async function fingerprint(lib, key, check) {
  const { handle } = await lib.open(key)
  try {
    return await digest(handle.createReadStream(), check)
  } finally {
    await handle.close()
  }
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
  for (const files of map.values())
    if (files.length > 1) {
      const hashes = new Map()
      for (const f of files) {
        if ((budget -= f.size) < 0 || --remaining < 0) return { groups, partial: true }
        const hash = await fingerprint(lib, f.path, check)
        if (!hashes.has(hash)) hashes.set(hash, [])
        const bucket = hashes.get(hash)
        bucket.push(f)
        if (bucket.length === 2) groups.push(bucket)
      }
    }
  return { groups, partial: false }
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
      if (done) return JSON.parse(done)
      const chunks = []
      let length = 0
      for await (const chunk of req) {
        if ((length += chunk.length) > 4194304 || offset + length > size) fail(413, 'Chunk too large.')
        chunks.push(chunk)
      }
      permitted(check)
      const f = await fs.open(temp, 'a+', 0o600)
      try {
        const current = (await f.stat()).size
        if (current !== offset) return { offset: current }
        const disk = await fs.statfs(base)
        if (disk.bavail * disk.bsize < 134217728 + length) fail(507, 'Free space on your laptop.')
        await f.writeFile(Buffer.concat(chunks))
        await f.sync()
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
          const hash = await digest(createReadStream(temp), check)
          for (const file of matches
            .sort((a, b) => Number(b.name === name) - Number(a.name === name))
            .slice(0, 100)) {
            if ((await fingerprint(lib, file.path, check)) === hash) {
              result = { ...file, duplicate: true }
              break
            }
          }
        }
      }
      if (!result) result = await lib.add(key, name, createReadStream(temp), check)
      await fs.writeFile(temp + '.done', JSON.stringify(result), { mode: 0o600 })
      await fs.unlink(temp).catch(() => {})
      return result
    } finally {
      busy.delete(hash)
    }
  }
  return { part, close: () => clearInterval(timer) }
}

// Linux atomic no-replace also covers directories and competing local writers.
async function relocate(from, to, check) {
  permitted(check)
  const py = `import os,sys,ctypes as c
def pin(p):
 d=os.path.dirname(p)
 fd=os.open(d,os.O_DIRECTORY|os.O_NOFOLLOW)
 if os.readlink('/proc/self/fd/'+str(fd))!=d: sys.exit(1)
 return fd,os.fsencode(os.path.basename(p))
a,b=pin(sys.argv[1])
x,y=pin(sys.argv[2])
lib=c.CDLL(None,use_errno=True)
if lib.renameat2(a,b,x,y,1): sys.exit(c.get_errno())`
  try {
    await promisify(execFile)('python3', ['-I', '-c', py, from, to])
  } catch (e) {
    fail(
      409,
      e.code === 17
        ? 'That name is already in use.'
        : e.code === 18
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
      await relocate(p, folder(lib, parent.join('/')) + '/' + visible(item.name), check)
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
  async function inspect(k) {
    permitted(check)
    if (files.length >= 10000) fail(413, 'Choose a smaller folder.')
    const entry = await lib.info(k)
    files.push(entry)
    if (entry.dir)
      for (const child of await fs.readdir(folder(lib, k))) {
        visible(child)
        await inspect(k + '/' + child)
      }
  }
  await inspect(key)
  if (op === 'trash') {
    const base = await trashDir(lib.roots[key.split('/')[0]], true)
    const p = base + '/' + randomUUID()
    await fs.writeFile(p + '.json', JSON.stringify({ ...item, removed: Date.now() }), {
      flag: 'wx',
      mode: 0o600,
    })
    try {
      await relocate(source, p, check)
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
    return { path: parent + '/' + next }
  }
  for (const f of files) {
    const dir = f.path === key ? parent : path.dirname(parent + '/' + next + f.path.slice(key.length))
    if (f.dir) await lib.add(dir, f.name, null, check)
    else {
      const { handle } = await lib.open(f.path)
      try {
        await lib.add(dir, f.name, handle.createReadStream(), check)
      } finally {
        await handle.close()
      }
    }
  }
  return { ok: true }
}
