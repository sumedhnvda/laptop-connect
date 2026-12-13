import { mkdtemp, mkdir, writeFile, copyFile, rm } from 'node:fs/promises'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { performance } from 'node:perf_hooks'
import QRCode from 'qrcode'
import { library } from '../files.mjs'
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

  const srv = await start({ roots: [root], fixedOrigin: 'https://bench.example' })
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
    body: JSON.stringify({ action: 'start' }),
  })
  await httpGet(u.origin + '/api/control', { cookie }, agent) // warm QR cache
  t0 = performance.now()
  for (let i = 0; i < 100; i++) await httpGet(u.origin + '/api/control', { cookie }, agent)
  const qrAfter = (performance.now() - t0) / 100

  // 4. Static app.js serving (disk read vs cached gzip & 304)
  t0 = performance.now()
  for (let i = 0; i < 50; i++) await fs.readFile('dist/app.js')
  const staticBefore = (performance.now() - t0) / 50
  const firstApp = await httpGet(u.origin + '/app.js', { 'accept-encoding': 'gzip' }, agent)
  t0 = performance.now()
  for (let i = 0; i < 100; i++) {
    await httpGet(u.origin + '/app.js', { 'if-none-match': firstApp.headers.etag, 'accept-encoding': 'gzip' }, agent)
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

  srv.close()
  agent.destroy()

  const results = [
    { name: 'Search 15.2k files', before: +searchBefore.toFixed(2), after: +searchAfter.toFixed(3), speedup: +(searchBefore / searchAfter).toFixed(1) },
    { name: 'Media scan 15.2k files', before: +searchBefore.toFixed(2), after: +mediaAfter.toFixed(3), speedup: +(searchBefore / mediaAfter).toFixed(1) },
    { name: '/api/control QR poll', before: +qrBefore.toFixed(2), after: +qrAfter.toFixed(3), speedup: +(qrBefore / qrAfter).toFixed(1) },
    { name: 'Client sort 2.5k items', before: +sortBefore.toFixed(2), after: +sortAfter.toFixed(3), speedup: +(sortBefore / sortAfter).toFixed(1) },
    { name: 'Row kind()+date() x2.5k', before: +rowRenderBefore.toFixed(2), after: +rowRenderAfter.toFixed(3), speedup: +(rowRenderBefore / rowRenderAfter).toFixed(1) },
    { name: 'Static app.js (304/gzip)', before: +staticBefore.toFixed(3), after: +staticAfter.toFixed(3), gzipBytes: firstApp.bytes },
  ]
  console.log(JSON.stringify(results, null, 2))
} finally {
  await rm(root, { recursive: true, force: true })
}
