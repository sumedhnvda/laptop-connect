// From a built Foldway 1.7.2 checkout (npm ci && npm run build), Linux x86-64:
// node landing/compare.mjs /absolute/path/to/filebrowser > results.json
// Use the official File Browser v2.63.23 Linux amd64 release.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
const { start } = await import(pathToFileURL(resolve('server.mjs')))
const exe = resolve(process.argv[2])
const fileBrowser = execFileSync(exe, ['version'], { encoding: 'utf8' }).trim()
const foldway = JSON.parse(await readFile('package.json')).version
const pad = (i) => String(i).padStart(3, '0')
const folder = (i) => 'project_' + pad(i)
const file = (i, j) => 'report_' + pad(i) + '_' + pad(j) + '.txt'
const order = ['foldway', 'fileBrowser']
const root = await mkdtemp('/tmp/foldway-compare-')
const data = root + '/files'
const rows = []
async function post(origin, path, body) {
  const r = await fetch(origin + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  assert.equal(r.status, 200, path + ' failed with ' + r.status)
  return r
}
async function run(round) {
  const state = root + '/' + round
  await mkdir(state)
  const listener = createServer()
  await new Promise((r) => listener.listen(0, '127.0.0.1', r))
  const port = listener.address().port
  await new Promise((r) => listener.close(r))
  const password = randomUUID()
  const hash = execFileSync(exe, ['hash', password], { encoding: 'utf8', cwd: state }).trim()
  const fb = spawn(
    exe,
    ['-a', '127.0.0.1', '-p', String(port), '-r', data, '-d', state + '/filebrowser.db', '--password', hash],
    { cwd: state, stdio: 'ignore' },
  )
  let fw
  try {
    const base = 'http://127.0.0.1:' + port
    for (let i = 0; i < 100; i++) {
      if (fb.exitCode !== null) throw Error('File Browser stopped')
      if (
        await fetch(base + '/health')
          .then((r) => r.text())
          .catch(() => false)
      )
        break
      await delay(50)
    }
    const login = await post(base, '/api/login', { username: 'admin', password })
    const token = await login.text()
    fw = await start({ roots: [data], stateDir: state + '/foldway' })
    const u = new URL(fw.url)
    const pair = await post(u.origin, '/api/pair', { token: u.hash.split('=')[1] })
    await pair.arrayBuffer()
    const cookie = pair.headers.get('set-cookie').split(';')[0]
    for (const kind of ['firstSearch', 'repeatSearch', 'listFolder']) {
      const search = kind !== 'listFolder'
      for (let i = 0; i < (kind === 'firstSearch' ? 1 : 30); i++) {
        const dir = (i * 37 + round * 11 + (kind === 'firstSearch' ? 1 : 0)) % 100
        const q = 'report_' + pad(dir) + '_14'
        const expected = Array.from(
          { length: search ? 10 : 150 },
          (_, j) => folder(dir) + '/' + file(dir, (search ? 140 : 0) + j),
        )
        const row = { kind, round, i, dir }
        for (const key of (i + round) % 2 ? [...order].reverse() : order) {
          const isFW = key === 'foldway'
          const url = isFW
            ? u.origin + '/api/list?path=0' + (search ? '&q=' + q : '/' + folder(dir))
            : base + (search ? '/api/search/?query=' + q : '/api/resources/' + folder(dir) + '/')
          const headers = { 'accept-encoding': 'gzip', ...(isFW ? { cookie } : { 'X-Auth': token }) }
          const t = performance.now()
          const r = await fetch(url, { headers, redirect: 'error' })
          const body = await r.text()
          const ms = performance.now() - t
          assert.equal(r.status, 200, url + ' returned ' + r.status)
          let names
          if (isFW) {
            const payload = JSON.parse(body)
            assert.equal(payload.partial, false)
            names = payload.results.map((x) => x.path.slice(2))
          } else if (search)
            names = body
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((x) => JSON.parse(x).path.replace(/^\//, ''))
          else names = JSON.parse(body).items.map((x) => folder(dir) + '/' + x.name)
          assert.deepEqual(names.sort(), expected)
          row[key] = +ms.toFixed(4)
        }
        rows.push(row)
      }
    }
  } finally {
    fw?.close()
    if (fb.exitCode === null) {
      const done = new Promise((r) => fb.once('exit', r))
      fb.kill()
      await done
    }
  }
}
try {
  for (let i = 0; i < 100; i++) {
    const path = data + '/' + folder(i)
    await mkdir(path, { recursive: true })
    await Promise.all(Array.from({ length: 150 }, (_, j) => writeFile(path + '/' + file(i, j), 'sample')))
  }
  for (let i = 0; i < 5; i++) await run(i)
  const median = (xs) => {
    xs.sort((a, b) => a - b)
    const n = xs.length
    return (xs[n >> 1] + xs[(n - 1) >> 1]) / 2
  }
  const summary = {}
  for (const kind of ['firstSearch', 'repeatSearch', 'listFolder']) {
    const samples = rows.filter((r) => r.kind === kind)
    const [a, b] = order.map((key) => median(samples.map((r) => r[key])))
    summary[kind] = {
      samples: samples.length,
      foldwayMs: +a.toFixed(4),
      fileBrowserMs: +b.toFixed(4),
      ratio: +(b / a).toFixed(2),
    }
  }
  console.log(
    JSON.stringify(
      {
        date: new Date().toISOString(),
        cpu: cpus()[0].model,
        platform: process.platform,
        node: process.version,
        foldway,
        fileBrowser,
        summary,
        rows,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
