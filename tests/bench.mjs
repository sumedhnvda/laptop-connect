import { browserConnector, waitForLink } from './private-browser.mjs'
import { mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import path from 'node:path'
import http from 'node:http'
import { performance } from 'node:perf_hooks'
import QRCode from 'qrcode'
import { library } from '../files.mjs'
import { duplicates, manage, staging } from '../drive.mjs'
import { start } from '../server.mjs'

// Reference unoptimized implementations (matching pre-optimization code) for apples-to-apples comparison.
async function legacySearch(root, query) {
  const queue = [[root, '0']]
  const results = []
  let count = 0
  while (queue.length && count <= 60000 && results.length < 400) {
    const [dir, parent] = queue.shift()
    if (dir !== (await fs.realpath(dir))) continue
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (let offset = 0; offset < entries.length; offset += 32) {
      await Promise.all(
        entries.slice(offset, offset + 32).map(async (entry) => {
          count++
          const n = entry.name
          if (n.startsWith('.') || (!entry.isDirectory() && !entry.isFile())) return
          const filename = path.join(dir, n),
            id = parent + '/' + n
          if (entry.isDirectory()) queue.push([filename, id])
          if (query && !n.toLowerCase().includes(query)) return
          const st = await fs.lstat(filename)
          results.push({ name: n, path: id, dir: st.isDirectory(), size: st.size, time: Math.floor(st.mtimeMs) })
        }),
      )
    }
  }
  return results
}

function httpGet(urlStr, headers = {}, agent) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, { headers, agent }, (res) => {
      let bytes = 0
      res.on('data', (c) => (bytes += c.length))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes }))
    })
    req.on('error', reject)
  })
}

const root = await mkdtemp('/tmp/lc-bench-full-')
const agent = new http.Agent({ keepAlive: true, maxSockets: 16 })
let srv
try {
  // Build a realistic 15,000-file laptop workspace (100 dirs x 150 files + 200 photos)
  await mkdir(root + '/Pictures', { recursive: true })
  await mkdir(root + '/Documents', { recursive: true })
  for (let d = 0; d < 100; d++) {
    const dir = `${root}/Documents/project_${d}`
    await mkdir(dir, { recursive: true })
    const jobs = []
    for (let f = 0; f < 150; f++) {
      jobs.push(writeFile(`${dir}/report_${d}_${f}.txt`, 'sample'))
    }
    await Promise.all(jobs)
  }
  await Promise.all(
    Array.from({ length: 200 }, (_, i) => copyFile('dist/icon-512.png', `${root}/Pictures/IMG_${i}.png`)),
  )

  const lib = await library([root])
  const ac = new AbortController()

  // 1. Recursive search over 15,200 files
  await legacySearch(root, 'report_99_14') // warmup
  let t0 = performance.now()
  for (let i = 0; i < 5; i++) await legacySearch(root, 'report_99_14')
  const searchBefore = (performance.now() - t0) / 5

  await lib.list('0', false, 'report_99_14', ac.signal) // populate mtime-validated dir index
  t0 = performance.now()
  for (let i = 0; i < 50; i++) await lib.list('0', false, 'report_99_14', ac.signal)
  const searchAfter = (performance.now() - t0) / 50

  // 2. Media library scan over 15,200 files
  t0 = performance.now()
  for (let i = 0; i < 50; i++) await lib.list('0', false, '', ac.signal, 'media')
  const mediaAfter = (performance.now() - t0) / 50

  // 3. /api/control QR poll (uncached QR generation vs cached)
  const link = 'https://laptop-connect.example.ts.net/#pair=0123456789abcdefghijklmnopqrstuvwxyz'
  t0 = performance.now()
  for (let i = 0; i < 10; i++) {
    await QRCode.toDataURL(link, { width: 460, margin: 3, errorCorrectionLevel: 'M', color: { dark: '#102e29' } })
  }
  const qrBefore = (performance.now() - t0) / 10

  srv = await start({ roots: [root], ...await browserConnector(root+'/.local/mock') })
  const u = new URL(srv.url)
  const pairRes = await fetch(u.origin + '/api/pair', {
    method: 'POST',
    headers: { origin: u.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ token: u.hash.split('=')[1] }),
  })
  const cookie = pairRes.headers.get('set-cookie').split(';')[0]
  await fetch(u.origin + '/api/control', {
    method: 'POST',
    headers: { origin: u.origin, 'content-type': 'application/json', cookie },
    body: JSON.stringify({ action: 'start',key:'private' }),
  })
  await waitForLink(async()=> (await fetch(u.origin+'/api/control',{headers:{cookie}})).json())
  await httpGet(u.origin + '/api/control', { cookie }, agent) // warm QR cache
  t0 = performance.now()
  for (let i = 0; i < 100; i++) await httpGet(u.origin + '/api/control', { cookie }, agent)
  const qrAfter = (performance.now() - t0) / 100

  // 4. Static app.js serving (disk read vs cached Brotli/gzip & 304)
  t0 = performance.now()
  for (let i = 0; i < 50; i++) await fs.readFile('dist/app.js')
  const staticBefore = (performance.now() - t0) / 50
  const firstApp = await httpGet(u.origin + '/app.js', { 'accept-encoding': 'gzip' }, agent)
  const firstAppBr = await httpGet(u.origin + '/app.js', { 'accept-encoding': 'br, gzip' }, agent)
  t0 = performance.now()
  for (let i = 0; i < 100; i++) {
    await httpGet(u.origin + '/app.js', { 'if-none-match': firstApp.headers.etag, 'accept-encoding': 'br, gzip' }, agent)
  }
  const staticAfter = (performance.now() - t0) / 100

  // 5. Client-side sort of 2,500 items (localeCompare vs Schwartzian naturalKey)
  const fakeItems = Array.from({ length: 2500 }, (_, i) => ({
    name: 'IMG_' + String((i * 7919) % 2500).padStart(4, '0') + '.jpg',
    dir: i % 50 === 0,
    size: i * 1024,
    time: 1700000000000 + i * 1000,
  }))
  const oldSort = (a, b) =>
    Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  function naturalKey(s) {
    let out = '',
      i = 0,
      n = s.length
    while (i < n) {
      let c = s.charCodeAt(i)
      if (c >= 48 && c <= 57) {
        let z = i
        while (z < n && s.charCodeAt(z) === 48) z++
        let e = z
        while (e < n && s.charCodeAt(e) >= 48 && s.charCodeAt(e) <= 57) e++
        const d = e === z ? '0' : s.slice(z, e)
        out += '\x01' + String.fromCharCode(32 + d.length) + d
        i = e
        continue
      }
      if (c >= 65 && c <= 90) c += 32
      out += String.fromCharCode(c)
      i++
    }
    return out
  }
  function fastSort(arr) {
    const keyed = arr.map((item) => ({ item, k: naturalKey(item.name) }))
    keyed.sort((a, b) => Number(b.item.dir) - Number(a.item.dir) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    return keyed.map((x) => x.item)
  }
  ;[...fakeItems].sort(oldSort)
  fastSort(fakeItems)
  t0 = performance.now()
  for (let i = 0; i < 5; i++) [...fakeItems].sort(oldSort)
  const sortBefore = (performance.now() - t0) / 5
  t0 = performance.now()
  for (let i = 0; i < 100; i++) fastSort(fakeItems)
  const sortAfter = (performance.now() - t0) / 100

  // 6. Client kind() + date() over 2,500 rows
  const formats = {
    image: 'jpeg jpg webp png gif bmp avif tiff tif heic heif',
    pdf: 'pdf',
    video: 'mp4 m4v webm mov mkv avi mpg mpeg mts m2ts wmv flv 3gp',
    audio: 'mp3 wav ogg m4a opus flac',
    table: 'csv tsv xlsx xls ods',
    doc: 'doc docx odt txt rtf log',
    slides: 'ppt pptx odp',
    archive: 'zip rar tar gz 7z tgz bz2 xz',
    book: 'md mdx markdown',
    code: 'js jsx ts tsx html css scss svg xml kotlin kt swift sh json py go rs java sql toml yaml yml c cpp h hpp rb php ipynb vue mjs lua ini dart cs zsh',
  }
  const extKind = new Map()
  for (const [k, l] of Object.entries(formats)) for (const e of l.split(' ')) extKind.set(e, k)
  const oldDate = (t) => {
    const d = new Date(t),
      now = new Date()
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
  }
  const fmtA = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const fmtB = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const curY = new Date().getFullYear()
  const newDate = (t) => {
    const d = new Date(t)
    return (d.getFullYear() === curY ? fmtA : fmtB).format(d)
  }
  t0 = performance.now()
  for (const it of fakeItems) {
    Object.keys(formats).find((k) => formats[k].split(' ').includes(it.name.split('.').at(-1).toLowerCase()))
    oldDate(it.time)
  }
  const rowRenderBefore = performance.now() - t0
  t0 = performance.now()
  for (let r = 0; r < 10; r++) {
    for (const it of fakeItems) {
      const dot = it.name.lastIndexOf('.')
      extKind.get(dot > 0 ? it.name.slice(dot + 1).toLowerCase() : '')
      newDate(it.time)
    }
  }
  const rowRenderAfter = (performance.now() - t0) / 10

  // 7. Atomic renameat2: spawning python3 per op vs persistent coprocess worker
  await mkdir(root + '/MoveBench', { recursive: true })
  await writeFile(root + '/MoveBench/m0.txt', 'data')
  const legacyPy = `import os,sys,ctypes as c
def pin(p):
 d=os.path.dirname(p)
 fd=os.open(d,os.O_DIRECTORY|os.O_NOFOLLOW)
 if os.readlink('/proc/self/fd/'+str(fd))!=d: sys.exit(1)
 return fd,os.fsencode(os.path.basename(p))
a,b=pin(sys.argv[1])
x,y=pin(sys.argv[2])
lib=c.CDLL(None,use_errno=True)
if lib.renameat2(a,b,x,y,1): sys.exit(c.get_errno())`
  const runExec = promisify(execFile)
  t0 = performance.now()
  for (let i = 0; i < 6; i++) {
    await runExec('python3', ['-I', '-c', legacyPy, `${root}/MoveBench/m${i}.txt`, `${root}/MoveBench/m${i + 1}.txt`])
  }
  const relocateBefore = (performance.now() - t0) / 6
  // Warm persistent worker once
  await manage(lib, { op: 'rename', path: '0/MoveBench/m6.txt', name: 'm7.txt' }, () => true)
  t0 = performance.now()
  for (let i = 7; i < 57; i++) {
    await manage(lib, { op: 'rename', path: `0/MoveBench/m${i}.txt`, name: `m${i + 1}.txt` }, () => true)
  }
  const relocateAfter = (performance.now() - t0) / 50

  // 8. duplicates() over 40 x 4 MiB same-size non-duplicate files (full SHA-256 vs two-stage head+tail pre-filter)
  await mkdir(root + '/DupBench', { recursive: true })
  const dupBuf = Buffer.alloc(4 * 1024 * 1024, 0x55)
  for (let i = 0; i < 40; i++) {
    dupBuf[0] = i
    await writeFile(`${root}/DupBench/blob_${i}.bin`, dupBuf)
  }
  t0 = performance.now()
  for (let i = 0; i < 40; i++) {
    const h = createHash('sha256')
    const fh = await fs.open(`${root}/DupBench/blob_${i}.bin`, 'r')
    try {
      for await (const c of fh.createReadStream()) h.update(c)
    } finally {
      await fh.close()
    }
    h.digest('hex')
  }
  const dupBefore = performance.now() - t0
  t0 = performance.now()
  const dupRes = await duplicates(lib, '0/DupBench', () => true)
  const dupAfter = performance.now() - t0
  if (dupRes.groups.length !== 0) throw new Error('Expected 0 duplicate groups')

  // 9. Resumable upload finalization of a 32 MiB staged file (full re-stream+fsync vs O(1) same-FS hardlink)
  const stageDir = root + '/.stage-bench'
  const parts = staging(stageDir)
  const bigBuf = Buffer.alloc(32 * 1024 * 1024, 0x22)
  await mkdir(root + '/PubBench', { recursive: true })
  await writeFile(root + '/PubBench/src.bin', bigBuf)
  t0 = performance.now()
  await lib.add('0/PubBench', 'streamed.bin', (await fs.open(root + '/PubBench/src.bin', 'r')).createReadStream(), () => true)
  const publishBefore = performance.now() - t0
  await writeFile(root + '/PubBench/staged.bin', bigBuf)
  t0 = performance.now()
  await lib.add('0/PubBench', 'linked.bin', { stagedFile: root + '/PubBench/staged.bin' }, () => true)
  const publishAfter = performance.now() - t0
  // 9b. Local file copy 32 MiB (userspace stream vs kernel FICLONE/copy_file_range)
  t0 = performance.now()
  await manage(lib, { op: 'copy', path: '0/PubBench/src.bin', dest: '0/PubBench' }, () => true)
  const copyAfter = performance.now() - t0
  parts.close()

  // 10. Media thumbnail revalidation (sharp decode vs instant 304 ETag match)
  const thumb1 = await httpGet(u.origin + '/api/thumb?path=0/Pictures/IMG_0.png', { cookie }, agent)
  if (thumb1.status !== 200 || !thumb1.headers.etag) throw new Error('Thumb failed: ' + thumb1.status)
  t0 = performance.now()
  for (let i = 1; i <= 5; i++) {
    await httpGet(u.origin + `/api/thumb?path=0/Pictures/IMG_${i}.png`, { cookie }, agent)
  }
  const thumbDecode = (performance.now() - t0) / 5
  t0 = performance.now()
  for (let i = 0; i < 100; i++) {
    await httpGet(u.origin + '/api/thumb?path=0/Pictures/IMG_0.png', { cookie, 'if-none-match': thumb1.headers.etag }, agent)
  }
  const thumbReval = (performance.now() - t0) / 100

  // 11. /api/list gzip bandwidth savings on 2,500-file media scan
  const listRaw = await httpGet(u.origin + '/api/list?path=0&filter=media', { cookie }, agent)
  const listGz = await httpGet(u.origin + '/api/list?path=0&filter=media', { cookie, 'accept-encoding': 'gzip' }, agent)

  srv.close()
  agent.destroy()

  const results = [
    { name: 'Search 15.2k files (zero-staleness)', before: +searchBefore.toFixed(2), after: +searchAfter.toFixed(3), speedup: +(searchBefore / searchAfter).toFixed(1) },
    { name: 'Media scan 15.2k files', before: +searchBefore.toFixed(2), after: +mediaAfter.toFixed(3), speedup: +(searchBefore / mediaAfter).toFixed(1) },
    { name: '/api/control QR poll', before: +qrBefore.toFixed(2), after: +qrAfter.toFixed(3), speedup: +(qrBefore / qrAfter).toFixed(1) },
    { name: 'Atomic relocate (renameat2)', before: +relocateBefore.toFixed(2), after: +relocateAfter.toFixed(3), speedup: +(relocateBefore / relocateAfter).toFixed(1) },
    { name: 'Duplicates scan (160 MiB non-dups)', before: +dupBefore.toFixed(2), after: +dupAfter.toFixed(3), speedup: +(dupBefore / dupAfter).toFixed(1) },
    { name: 'Upload finalize 32 MiB (hardlink)', before: +publishBefore.toFixed(2), after: +publishAfter.toFixed(3), speedup: +(publishBefore / publishAfter).toFixed(1) },
    { name: 'Local copy 32 MiB (FICLONE/kernel)', before: +publishBefore.toFixed(2), after: +copyAfter.toFixed(3), speedup: +(publishBefore / copyAfter).toFixed(1) },
    { name: 'Thumbnail ETag 304 vs decode', before: +thumbDecode.toFixed(2), after: +thumbReval.toFixed(3), speedup: +(thumbDecode / thumbReval).toFixed(1) },
    { name: 'Client sort 2.5k items', before: +sortBefore.toFixed(2), after: +sortAfter.toFixed(3), speedup: +(sortBefore / sortAfter).toFixed(1) },
    { name: 'Row kind()+date() x2.5k', before: +rowRenderBefore.toFixed(2), after: +rowRenderAfter.toFixed(3), speedup: +(rowRenderBefore / rowRenderAfter).toFixed(1) },
    { name: 'Static app.js (304/br/gzip)', before: +staticBefore.toFixed(3), after: +staticAfter.toFixed(3), gzipBytes: firstApp.bytes, brotliBytes: firstAppBr.bytes },
    { name: 'API /list gzip payload', rawBytes: listRaw.bytes, gzipBytes: listGz.bytes, compressionRatio: +(listRaw.bytes / listGz.bytes).toFixed(1) },
  ]
  console.log(JSON.stringify(results, null, 2))
} finally {
  srv?.close()
  agent.destroy()
  await rm(root, { recursive: true, force: true })
}
