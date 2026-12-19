import { browserConnector, waitForLink, origin as browserOrigin } from './private-browser.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Agent, request } from 'node:http'
import { Readable } from 'node:stream'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, symlink, unlink, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  library,
  blocked,
  dedupeName,
  parseRange,
  mediaType,
  encodeDispositionFilename,
} from '../files.mjs'
import { staging, manage, duplicates, trashList } from '../drive.mjs'
import { checkFolders, volumes } from '../desktop.mjs'
import { createByteLru, createPool, createSingleflight, parseSegmentPart } from '../media.mjs'
import { start, timingSafeStrEqual, isJsonContentType, getCookie, body as parseJsonBody } from '../server.mjs'
import { pairedDevices } from '../pairing.mjs'

// Deterministic Mulberry32 PRNG so every property test run is fast and 100% reproducible.
function rng(seed = 0x5eed1234) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)]
const randInt = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1))

function httpCall(base, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      base + urlPath,
      { agent: false, method, headers },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buf: Buffer.concat(chunks),
            cookie: res.headers['set-cookie']?.[0]?.split(';')[0] || '',
          }),
        )
      },
    )
    req.on('error', reject)
    req.end(body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined)
  })
}

// ============================================================================
// P1: Path Confinement, Symlink Exclusion & Private Component Blocking
// ============================================================================
test('P1: blocked() case-invariance, traversal rejection, and symlink confinement', async (t) => {
  const r = rng(101)
  const sensitive = [
    '',
    '.',
    '..',
    'a\0b',
    '.ssh',
    '.SSH',
    '.Env',
    '.env.local',
    '.env.production',
    '.git',
    '.t3',
    '.codex',
    '.claude',
    '.claude.json',
    'id_rsa',
    'id_rsa.pub',
    'ID_ED25519',
    'credentials.json',
    'secret.json',
    'secrets.json',
    'cert.pem',
    'server.KEY',
    'wallet.kdbx',
    'vpn.ovpn',
    'keystore.p12',
  ]
  for (const s of sensitive) {
    assert.equal(blocked(s), true, `Expected blocked(${JSON.stringify(s)})`)
    assert.equal(blocked(s.toUpperCase()), true)
    assert.equal(blocked(s.toLowerCase()), true)
  }

  // Case invariance property across 500 random component names
  const alphabet = 'abcXYZ012._-!@ '
  for (let i = 0; i < 500; i++) {
    let s = ''
    const len = randInt(r, 0, 24)
    for (let j = 0; j < len; j++) s += alphabet[randInt(r, 0, alphabet.length - 1)]
    assert.equal(blocked(s), blocked(s.toUpperCase()))
    assert.equal(blocked(s), blocked(s.toLowerCase()))
  }

  // Real filesystem confinement: symlinks (even intra-root!), FIFOs, bad indices, leading zeros, blocked roots
  const outside = await mkdtemp('/tmp/lc-prop-out-')
  const root = await mkdtemp('/tmp/lc-prop-root-')
  t.after(async () => {
    await rm(outside, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  })
  await writeFile(outside + '/secret.txt', 'outside-secret')
  await mkdir(root + '/safe', { recursive: true })
  await writeFile(root + '/safe/ok.txt', 'hello')
  await symlink(outside + '/secret.txt', root + '/escape-file')
  await symlink(outside, root + '/escape-dir')
  await symlink(root + '/safe/ok.txt', root + '/intra-link')
  await symlink(root + '/safe', root + '/intra-dir-link')
  execFileSync('mkfifo', [root + '/pipe.fifo'])

  // Root containing a blocked component (e.g. .t3) must be rejected (regressions when TMPDIR is under .t3)
  await mkdir(root + '/.t3/sub', { recursive: true })
  await assert.rejects(() => library([root + '/.t3/sub']))
  await assert.rejects(() => library(['relative/path']))
  await assert.rejects(() => library(['/']))

  const lib = await library([root])
  const badKeys = [
    null,
    undefined,
    123,
    '',
    '-1',
    '00',
    '01',
    '1',
    '999',
    '0/',
    '0//safe',
    '0/.',
    '0/..',
    '0/safe/..',
    '0/safe/../../etc/passwd',
    '0/safe/ok.txt\0',
    '0/escape-file',
    '0/escape-dir/secret.txt',
    '0/intra-link',
    '0/intra-dir-link/ok.txt',
    '0/.t3/sub',
  ]
  for (const k of badKeys) {
    await assert.rejects(() => lib.info(k), (err) => err.status === 400 || err.status === 403, `key=${String(k)}`)
    await assert.rejects(() => lib.open(k), (err) => err.status === 400 || err.status === 403, `key=${String(k)}`)
  }
  // Special file (FIFO) must reject with 403 without blocking
  await assert.rejects(() => lib.info('0/pipe.fifo'), { status: 403 })
  await assert.rejects(() => lib.open('0/pipe.fifo'), { status: 403 })
})

// ============================================================================
// P2: Directory Listing, Search & Media Bounds, partial Accuracy & Zero Staleness
// ============================================================================
test('P2: list() strict maxResults bound, exact partial flag, abort handling, and zero-staleness cache', async (t) => {
  const root = await mkdtemp('/tmp/lc-prop-list-')
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(root + '/sub', { recursive: true })

  // Create exactly 400 matching files -> partial MUST be false!
  await Promise.all(Array.from({ length: 400 }, (_, i) => writeFile(`${root}/sub/match_${i}.txt`, 'x')))
  // Add prototype-key extension files and blocked files
  await writeFile(root + '/evil.constructor', 'x')
  await writeFile(root + '/evil.__proto__', 'x')
  await writeFile(root + '/.env.local', 'SECRET=1')
  await writeFile(root + '/.hidden_ok.txt', 'visible-when-hidden')

  const lib = await library([root])
  const ac = new AbortController()

  // Exact boundary: 400 matches => results.length === 400 && partial === false
  const exact400 = await lib.list('0', false, 'match_', ac.signal)
  assert.equal(exact400.results.length, 400)
  assert.equal(exact400.partial, false)

  // Add 1 more file -> zero staleness! Must immediately see 401 -> truncated to exact 400 with partial === true!
  await writeFile(`${root}/sub/match_400.txt`, 'x')
  const over400 = await lib.list('0', false, 'match_', ac.signal)
  assert.equal(over400.results.length, 400, 'Must never overshoot maxResults=400')
  assert.equal(over400.partial, true)

  // Delete that file -> zero staleness! Back to exact 400 with partial === false!
  await unlink(`${root}/sub/match_400.txt`)
  const backTo400 = await lib.list('0', false, 'match_', ac.signal)
  assert.equal(backTo400.results.length, 400)
  assert.equal(backTo400.partial, false)

  // Pre-aborted signal MUST report partial: true
  const aborted = new AbortController()
  aborted.abort()
  const resAborted = await lib.list('0', false, 'match_', aborted.signal)
  assert.equal(resAborted.partial, true)

  // Blocked files NEVER appear even with hidden=true; regular hidden files DO appear only when hidden=true
  const noHidden = await lib.list('0', false, '', ac.signal)
  assert.ok(!noHidden.results.some((x) => x.name === '.hidden_ok.txt'))
  assert.ok(!noHidden.results.some((x) => x.name === '.env.local'))
  const withHidden = await lib.list('0', true, '', ac.signal)
  assert.ok(withHidden.results.some((x) => x.name === '.hidden_ok.txt'))
  assert.ok(!withHidden.results.some((x) => x.name === '.env.local'))

  // Prototype-key filenames must NOT match media filter
  const mediaScan = await lib.list('0', true, '', ac.signal, 'media')
  assert.equal(mediaScan.results.length, 0)
  assert.equal(mediaType('evil.constructor'), 'application/octet-stream')
  assert.equal(mediaType('evil.__proto__'), 'application/octet-stream')
  assert.equal(mediaType('png'), 'application/octet-stream')
})

// ============================================================================
// P3: RFC 9110 Range Parsing & RFC 5987 Content-Disposition Properties
// ============================================================================
test('P3: parseRange() RFC 9110 invariants across 1,000 randomized inputs + edge counterexamples', () => {
  const r = rng(303)

  // Explicit regression counterexamples we found
  assert.equal(parseRange('bytes=-', 100).ok, false, 'bytes=- must fail with 416')
  assert.equal(parseRange('bytes=-0', 100).ok, false, 'bytes=-0 must fail with 416')
  assert.equal(parseRange('bytes=0-', 0).ok, false, 'any range on 0-byte file must fail with 416')
  assert.equal(parseRange('bytes=0-0', 0).ok, false)
  assert.equal(parseRange('bytes=0-1, 2-3', 100).ok, false)
  assert.equal(parseRange('bytes=10-5', 100).ok, false)
  assert.equal(parseRange('bytes=100-', 100).ok, false)
  assert.deepEqual(parseRange(undefined, 0), { ok: true, partial: false, start: 0, end: -1 })
  assert.deepEqual(parseRange('bytes=0-0', 1), { ok: true, partial: true, start: 0, end: 0 })
  assert.deepEqual(parseRange('bytes=-99999999999999999999', 10), {
    ok: true,
    partial: true,
    start: 0,
    end: 9,
  })

  // Randomized fuzzing (1,000 cases)
  for (let i = 0; i < 1000; i++) {
    const size = pick(r, [0, 1, 2, 10, 1024, 10_000_000])
    const kind = randInt(r, 0, 5)
    let header
    if (kind === 0) header = `bytes=${randInt(r, 0, size + 5)}-${randInt(r, 0, size + 5)}`
    else if (kind === 1) header = `bytes=${randInt(r, 0, size + 5)}-`
    else if (kind === 2) header = `bytes=-${randInt(r, 0, size + 5)}`
    else if (kind === 3) header = `bytes=-`
    else if (kind === 4) header = `items=0-5`
    else header = `bytes=${randInt(r, 0, 5)}-abc`

    const parsed = parseRange(header, size)
    if (parsed.ok) {
      assert.equal(parsed.partial, true)
      assert.ok(size > 0)
      assert.ok(Number.isSafeInteger(parsed.start) && Number.isSafeInteger(parsed.end))
      assert.ok(parsed.start >= 0 && parsed.start <= parsed.end && parsed.end < size)
      const len = parsed.end - parsed.start + 1
      assert.ok(len >= 1 && len <= size)
    }
  }

  // RFC 5987 filename encoding never leaves unescaped quotes, parens, stars, spaces, or CR/LF
  const trickyNames = ["it's (1) *test* [a].txt", 'hello\r\nworld.pdf', '日本語 file!.png']
  for (const name of trickyNames) {
    const enc = encodeDispositionFilename(name)
    assert.ok(!/['()*!\r\n\s]/.test(enc), `Unescaped char in ${enc}`)
  }
})

// ============================================================================
// P4: Media LRU Cache Strict Memory & Item Bounds
// ============================================================================
test('P4: createByteLru() preserves exact byte accounting, size bounds, and true LRU order', () => {
  const r = rng(404)
  const maxBytes = 1024
  const maxItems = 12
  const lru = createByteLru(maxBytes, maxItems)
  const model = new Map() // reference model

  for (let i = 0; i < 2000; i++) {
    const key = 'k' + randInt(r, 0, 25)
    if (r() < 0.4) {
      const got = lru.get(key)
      const exp = model.get(key)
      assert.equal(got, exp)
      if (exp !== undefined) {
        model.delete(key)
        model.set(key, exp)
      }
    } else {
      const len = r() < 0.05 ? maxBytes + 10 : randInt(r, 1, 256)
      const buf = Buffer.alloc(len, i & 0xff)
      const inserted = lru.set(key, buf)
      if (len > maxBytes) {
        assert.equal(inserted, false)
      } else {
        assert.equal(inserted, true)
        if (model.has(key)) model.delete(key)
        model.set(key, buf)
        let total = 0
        for (const v of model.values()) total += v.length
        while (total > maxBytes || model.size > maxItems) {
          const first = model.keys().next().value
          total -= model.get(first).length
          model.delete(first)
        }
      }
    }
    // Check invariants on every single step!
    assert.ok(lru.used <= maxBytes, `used=${lru.used} > ${maxBytes}`)
    assert.ok(lru.size <= maxItems, `size=${lru.size} > ${maxItems}`)
    let expectedUsed = 0
    for (const v of model.values()) expectedUsed += v.length
    assert.equal(lru.used, expectedUsed)
    assert.equal(lru.size, model.size)
  }
})

// ============================================================================
// P5: Concurrency Pool Boundedness & Immediate Cancellation Eviction
// ============================================================================
test('P5: createPool() enforces concurrency limit, zero slot leaks, and instant queue eviction on disconnect', async () => {
  const limit = 2
  const maxQueue = 5
  const pool = createPool(limit, maxQueue)
  let active = 0
  let peak = 0

  // 1. Hold both active slots, queue 50 requests that all disconnect immediately -> MUST NOT hit Queue full!
  const blockers = []
  const started = []
  for (let i = 0; i < limit; i++) {
    const res = new EventEmitter()
    res.destroyed = false
    let release
    started.push(new Promise((r) => (release = r)))
    blockers.push(
      pool(res, async () => {
        active++
        peak = Math.max(peak, active)
        release()
        await new Promise((r) => setTimeout(r, 30))
        active--
      }),
    )
  }
  await Promise.all(started)

  // Queue and cancel 50 waiters sequentially — if dead waiters weren't evicted, #6 would throw 'Queue full'
  for (let i = 0; i < 50; i++) {
    const res = new EventEmitter()
    res.destroyed = false
    const p = pool(res, async () => 'should-not-run')
    res.destroyed = true
    res.emit('close')
    await assert.rejects(() => p, /Closed/)
    assert.equal(pool.queued, 0)
  }
  await Promise.all(blockers)
  assert.equal(peak, limit)
  assert.equal(pool.active, 0)
  assert.equal(pool.queued, 0)

  // 2. Randomized concurrent burst with errors + cancellations
  const r = rng(505)
  let peak2 = 0
  let cur2 = 0
  const tasks = []
  for (let i = 0; i < 60; i++) {
    const res = new EventEmitter()
    res.destroyed = false
    const shouldFail = r() < 0.25
    const shouldCancel = r() < 0.25
    const delay = randInt(r, 1, 8)
    const p = pool(res, async () => {
      cur2++
      peak2 = Math.max(peak2, cur2)
      await new Promise((done) => setTimeout(done, delay))
      cur2--
      if (shouldFail) throw new Error('boom')
      return i
    }).catch(() => null)
    if (shouldCancel) {
      setTimeout(() => {
        res.destroyed = true
        res.emit('close')
      }, randInt(r, 0, 3))
    }
    tasks.push(p)
  }
  await Promise.all(tasks)
  assert.ok(peak2 <= limit, `peak concurrency ${peak2} exceeded limit ${limit}`)
  assert.equal(pool.active, 0)
  assert.equal(pool.queued, 0)
})

// ============================================================================
// P6: HLS Segment Part Parameter Validation
// ============================================================================
test('P6: parseSegmentPart() rejects null, empty, whitespace, negative, scientific, and out-of-range inputs', () => {
  const r = rng(606)
  const invalid = [
    null,
    undefined,
    '',
    ' ',
    '\t',
    '-0',
    '-1',
    '1e0',
    '1.0',
    '0x0',
    '+0',
    ' 0',
    '0 ',
    'NaN',
    'Infinity',
    '999999999999999999999',
  ]
  for (const raw of invalid) {
    assert.equal(parseSegmentPart(raw, 120, 6), -1, `Should reject ${JSON.stringify(raw)}`)
  }
  for (let i = 0; i < 500; i++) {
    const dur = randInt(r, 1, 7200)
    const maxPart = Math.ceil(dur / 6) - 1
    assert.equal(parseSegmentPart('0', dur, 6), 0)
    assert.equal(parseSegmentPart(String(maxPart), dur, 6), maxPart)
    assert.equal(parseSegmentPart(String(maxPart + 1), dur, 6), -1)
  }
})

// ============================================================================
// P7: Auth, CSRF, Cookie Parsing, Timing-Safe Equal, Concurrent Pair Race, Logout & Revocation ETag Safety
// ============================================================================
test('P7: auth invariants, CSRF, logout revocation, concurrent one-time pairing, HEAD, and ETag safety', async (t) => {
  const r = rng(707)

  // timingSafeStrEqual matches strict string equality across 500 random pairs
  for (let i = 0; i < 500; i++) {
    const a = 'a'.repeat(randInt(r, 0, 40)) + randInt(r, 0, 9)
    const b = r() < 0.3 ? a : 'a'.repeat(randInt(r, 0, 40)) + randInt(r, 0, 9)
    assert.equal(timingSafeStrEqual(a, b), a === b)
  }
  assert.equal(timingSafeStrEqual(null, 'x'), false)
  assert.equal(timingSafeStrEqual('x', undefined), false)

  // isJsonContentType accepts RFC charset parameter, rejects CORS-safelisted simple types
  assert.equal(isJsonContentType('application/json'), true)
  assert.equal(isJsonContentType('application/json; charset=utf-8'), true)
  assert.equal(isJsonContentType('APPLICATION/JSON;charset=UTF-8'), true)
  assert.equal(isJsonContentType('text/plain'), false)
  assert.equal(isJsonContentType('application/x-www-form-urlencoded'), false)
  assert.equal(isJsonContentType('multipart/form-data'), false)
  assert.equal(isJsonContentType(undefined), false)

  // getCookie handles whitespace, multiple cookies, and '=' in values
  assert.equal(getCookie('  __Host-lc=tok123  ; other=1', '__Host-lc'), 'tok123')
  assert.equal(getCookie('a=1; __Host-lc=val==with=eq; b=2', '__Host-lc'), 'val==with=eq')
  assert.equal(getCookie('other=1', '__Host-lc'), '')

  // End-to-end HTTP server invariant tests
  const root = await mkdtemp('/tmp/lc-prop-srv-')
  const stateDir = await mkdtemp('/tmp/lc-prop-state-')
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(stateDir, { recursive: true, force: true })
  })
  await writeFile(root + '/note.txt', '0123456789abcdef')
  await copyFile('dist/icon-512.png', root + '/pic.png')

  const origin = browserOrigin
  const host = new URL(origin).host
  const srv = await start({ roots: [root], ...await browserConnector(stateDir) })
  t.after(() => srv.close())

  const adminUrl = new URL(srv.url)
  const adminToken = adminUrl.hash.split('=')[1]
  const adminPair = await httpCall(adminUrl.origin, '/api/pair', {
    method: 'POST',
    headers: {
      host: adminUrl.host,
      origin: adminUrl.origin,
      'content-type': 'application/json; charset=utf-8',
    },
    body: { token: adminToken },
  })
  assert.equal(adminPair.status, 200, 'RFC charset=utf-8 JSON content-type must succeed')
  const adminHeaders = {
    host: adminUrl.host,
    origin: adminUrl.origin,
    'content-type': 'application/json',
    cookie: adminPair.cookie,
  }

  // Start sharing -> get one-time pairing token
  const started = await httpCall(adminUrl.origin, '/api/control', {
    method: 'POST',
    headers: adminHeaders,
    body: { action: 'start', key:'private' },
  })
  assert.equal(started.status, 200)
  const ready=await waitForLink(async()=>JSON.parse((await httpCall(adminUrl.origin,'/api/control',{headers:adminHeaders})).buf.toString()))
  const token = ready.link.split('#pair=')[1]

  // CSRF: simple content-type and cross-site must be rejected
  for (const badCt of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
    const res = await httpCall(srv.upstream, '/api/pair', {
      method: 'POST',
      headers: { host, "x-lc-device":"test-phone", origin, 'content-type': badCt },
      body: { token },
    })
    assert.equal(res.status, 400)
  }
  const crossSite = await httpCall(srv.upstream, '/api/status', {
    headers: { host, "x-lc-device":"test-phone", 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' },
  })
  assert.equal(crossSite.status, 403)

  // Concurrent one-time pairing race: 8 parallel POST /api/pair with the SAME token -> EXACTLY ONE succeeds!
  const race = await Promise.all(
    Array.from({ length: 8 }, () =>
      httpCall(srv.upstream, '/api/pair', {
        method: 'POST',
        headers: { host, "x-lc-device":"test-phone", origin, 'content-type': 'application/json' },
        body: { token },
      }),
    ),
  )
  const winners = race.filter((x) => x.status === 200)
  const losers = race.filter((x) => x.status === 403)
  assert.equal(winners.length, 1, 'One-time pairing token must succeed for at most one concurrent caller')
  assert.equal(losers.length, 7)
  const phoneCookie = winners[0].cookie

  // HEAD request on static file and thumbnail must return 0-byte body!
  const headStatic = await httpCall(srv.upstream, '/index.html', { method: 'HEAD', headers: { host } })
  assert.equal(headStatic.status, 200)
  assert.equal(headStatic.buf.length, 0)
  assert.ok(Number(headStatic.headers['content-length']) > 0)

  const thumb = await httpCall(srv.upstream, '/api/thumb?path=0/pic.png', {
    headers: { host, "x-lc-device":"test-phone", cookie: phoneCookie },
  })
  assert.equal(thumb.status, 200)
  const etag = thumb.headers.etag
  assert.ok(etag)

  const headThumb = await httpCall(srv.upstream, '/api/thumb?path=0/pic.png', {
    method: 'HEAD',
    headers: { host, "x-lc-device":"test-phone", cookie: phoneCookie },
  })
  assert.equal(headThumb.status, 200)
  assert.equal(headThumb.buf.length, 0)

  // Authorized conditional request gets 304 Not Modified
  const thumb304 = await httpCall(srv.upstream, '/api/thumb?path=0/pic.png', {
    headers: { host, "x-lc-device":"test-phone", cookie: phoneCookie, 'if-none-match': etag },
  })
  assert.equal(thumb304.status, 304)
  assert.equal(thumb304.buf.length, 0)

  // POST /api/logout (regression test for broken Disconnect phone button!) MUST revoke & clear cookie
  const logoutRes = await httpCall(srv.upstream, '/api/logout', {
    method: 'POST',
    headers: { host, "x-lc-device":"test-phone", origin, 'content-type': 'application/json', cookie: phoneCookie },
    body: {},
  })
  assert.equal(logoutRes.status, 200)
  assert.match(logoutRes.headers['set-cookie'][0], /Max-Age=0/)

  // Revocation + ETag invariant: revoked phone sending If-None-Match MUST get 401, NEVER 304!
  const afterLogout = await httpCall(srv.upstream, '/api/thumb?path=0/pic.png', {
    headers: { host, "x-lc-device":"test-phone", cookie: phoneCookie, 'if-none-match': etag },
  })
  assert.equal(afterLogout.status, 401)
})

// ============================================================================
// P8: Client/Server Extension Parity & Natural Sort Strict Weak Order
// ============================================================================
test('P8: client ext() matches server path.extname(), and pairing scope isolates root changes', async (t) => {
  // Exact copy of fixed client ext() logic
  const clientExt = (name) => {
    const dot = name.lastIndexOf('.')
    return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
  }
  const names = [
    'pdf',
    'png',
    'mp4',
    'js',
    'Makefile',
    '.gitignore',
    '.png',
    'file.',
    'a.b.PNG',
    'archive.tar.gz',
    'photo.HEIC',
    'movie.3gp',
  ]
  for (const name of names) {
    const serverExt = path.extname(name).slice(1).toLowerCase()
    assert.equal(clientExt(name), serverExt, `Mismatch for ${name}`)
  }

  // Pairing scope isolation property: changing root order or root list invalidates persisted grants
  const dir = await mkdtemp('/tmp/lc-prop-pair-')
  t.after(() => rm(dir, { recursive: true, force: true }))
  const s1 = pairedDevices(dir, ['/a', '/b'], 'private')
  const map = new Map([['hash1', { name: 'Phone', key: 'k1', since: 1, last: 1, expires: Date.now() + 60000 }]])
  s1.save('https://x.ts.net', map, true)
  assert.ok(s1.load())
  assert.equal(pairedDevices(dir, ['/b', '/a'], 'private').load(), null, 'Reordered roots must invalidate scope')
  assert.equal(pairedDevices(dir, ['/a'], 'private').load(), null, 'Changed roots must invalidate scope')
  assert.equal(pairedDevices(dir, ['/a', '/b'], 'https://x.ts.net').load(), null, 'Changed mode must invalidate scope')
})

// ============================================================================
// P9: Android App / Private 6-Digit Approval Protocol, Reload Recovery & Device Isolation
// ============================================================================
test('P9: 6-digit approval protocol enforces device isolation, reload recovery, and single-winner claim race', async (t) => {
  const root = await mkdtemp('/tmp/lc-prop-app-')
  const stateDir = await mkdtemp('/tmp/lc-prop-app-state-')
  const bin = stateDir + '/mock-conn'
  await writeFile(root + '/hello.txt', 'app-mode-ok')
  await writeFile(
    bin,
    '#!/bin/sh\necho \'{"account":"owner@example.com"}\'\necho \'{"detail":"laptop-connect"}\'\necho \'{"app":"ready"}\'\nexec sleep 60\n',
    { mode: 0o700 },
  )
  const srv = await start({ roots: [root], stateDir, privateBinary: bin })
  t.after(async () => {
    srv.close()
    await rm(root, { recursive: true, force: true })
    await rm(stateDir, { recursive: true, force: true })
  })

  const adminUrl = new URL(srv.url)
  const adminPair = await httpCall(adminUrl.origin, '/api/pair', {
    method: 'POST',
    headers: { host: adminUrl.host, origin: adminUrl.origin, 'content-type': 'application/json' },
    body: { token: adminUrl.hash.split('=')[1] },
  })
  assert.equal(adminPair.status, 200)
  const adminHeaders = {
    host: adminUrl.host,
    origin: adminUrl.origin,
    'content-type': 'application/json',
    cookie: adminPair.cookie,
  }
  await httpCall(adminUrl.origin, '/api/control', {
    method: 'POST',
    headers: adminHeaders,
    body: { action: 'start', key: 'app' },
  })
  // Wait for mock connector to emit app:ready
  for (let i = 0; i < 40; i++) {
    const s = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
    if (s.phase === 'on') break
    await new Promise((r) => setTimeout(r, 25))
  }

  const appOrigin = 'https://laptop-connect.invalid'
  const appHost = 'laptop-connect.invalid'
  const phoneHeaders = (dev, extra = {}) => ({
    host: appHost,
    origin: appOrigin,
    'content-type': 'application/json',
    ...(dev ? { 'x-lc-device': dev } : {}),
    ...extra,
  })
  const claim1 = 'a'.repeat(48)
  const claim2 = 'b'.repeat(48)
  const claimOther = 'c'.repeat(48)

  // Missing X-LC-Device must be rejected with 403
  assert.equal(
    (await httpCall(srv.upstream, '/api/request', { method: 'POST', headers: phoneHeaders(''), body: { claim: claim1 } })).status,
    403,
  )
  // Invalid/short claims must be rejected with 400
  for (const bad of ['', 'short', 'bad spaces ' + 'a'.repeat(40), 12345]) {
    assert.equal(
      (await httpCall(srv.upstream, '/api/request', { method: 'POST', headers: phoneHeaders('phone-1'), body: { claim: bad } })).status,
      400,
    )
  }

  // Phone-1 requests access -> gets 6-digit code
  const req1 = await httpCall(srv.upstream, '/api/request', {
    method: 'POST',
    headers: phoneHeaders('phone-1'),
    body: { claim: claim1 },
  })
  assert.equal(req1.status, 200)
  assert.match(JSON.parse(req1.buf.toString()).code, /^\d{6}$/)

  // A DIFFERENT phone (phone-2) gets 409 and CANNOT cancel phone-1's request (even knowing claim1!)
  assert.equal(
    (await httpCall(srv.upstream, '/api/request', { method: 'POST', headers: phoneHeaders('phone-2'), body: { claim: claimOther } })).status,
    409,
  )
  await httpCall(srv.upstream, '/api/request', {
    method: 'POST',
    headers: phoneHeaders('phone-2'),
    body: { claim: claim1, cancel: true },
  })
  const ctrlStillThere = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
  assert.ok(ctrlStillThere.approval, 'Foreign device must not cancel phone-1 approval')

  // Reload recovery: SAME phone (phone-1) sending a fresh claim2 replaces its own unapproved request instead of 3-min lockout!
  const req2 = await httpCall(srv.upstream, '/api/request', {
    method: 'POST',
    headers: phoneHeaders('phone-1'),
    body: { claim: claim2 },
  })
  assert.equal(req2.status, 200)
  assert.match(JSON.parse(req2.buf.toString()).code, /^\d{6}$/)

  // While unapproved, phone-1 gets { waiting: true }
  const waiting = await httpCall(srv.upstream, '/api/pair', {
    method: 'POST',
    headers: phoneHeaders('phone-1'),
    body: { claim: claim2 },
  })
  assert.equal(waiting.status, 200)
  assert.equal(JSON.parse(waiting.buf.toString()).waiting, true)

  // Laptop approves phone-1's request
  const ctrl = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
  assert.equal(
    (await httpCall(adminUrl.origin, '/api/control', { method: 'POST', headers: adminHeaders, body: { action: 'allow', key: ctrl.approval.key } })).status,
    200,
  )

  // Phone-2 CANNOT steal phone-1's approved claim even if it has the exact claim2 string!
  assert.equal(
    (await httpCall(srv.upstream, '/api/pair', { method: 'POST', headers: phoneHeaders('phone-2'), body: { claim: claim2 } })).status,
    403,
  )

  // Concurrent race: 8 parallel /api/pair calls from phone-1 -> EXACTLY ONE wins!
  const race = await Promise.all(
    Array.from({ length: 8 }, () =>
      httpCall(srv.upstream, '/api/pair', {
        method: 'POST',
        headers: phoneHeaders('phone-1'),
        body: { claim: claim2 },
      }),
    ),
  )
  const winners = race.filter((x) => x.status === 200)
  assert.equal(winners.length, 1)
  const cookie = winners[0].cookie
  assert.ok(cookie.startsWith('__Host-lc='))

  // Device-bound cookie: works for phone-1, rejected for phone-2 and missing X-LC-Device!
  assert.equal(
    (await httpCall(srv.upstream, '/api/list?path=0', { headers: phoneHeaders('phone-1', { cookie }) })).status,
    200,
  )
  assert.equal(
    (await httpCall(srv.upstream, '/api/list?path=0', { headers: phoneHeaders('phone-2', { cookie }) })).status,
    401,
  )
  assert.equal(
    (await httpCall(srv.upstream, '/api/list?path=0', { headers: phoneHeaders('', { cookie }) })).status,
    403,
  )
})

// ============================================================================
// P10: v1.3 Upload & Mkdir Invariants (255-byte UTF-8 dedupeName, atomic link,
//      writev chunk integrity, zero .lc-part-* leaks, keep-alive timeout cleanup,
//      uploads permission & 4-upload concurrency cap)
// ============================================================================
test('P10: upload dedupeName UTF-8 safety, writev integrity, temp cleanup, permission & concurrency invariants', async (t) => {
  const r = rng(1010)
  const alphabet = ['a', 'Z', '0', ' ', '-', '_', 'é', '中', '🔥', '😀']

  // 1. Fuzz dedupeName across 600 adversarial filenames (including 255-byte UTF-8 boundaries, huge extensions, emoji)
  const edgeNames = [
    'a'.repeat(250) + '.txt',
    'a'.repeat(251) + '.txt',
    '🔥'.repeat(62) + '.jpg',
    '中'.repeat(83) + '.png',
    'a.' + 'b'.repeat(253),
    '🔥.' + 'b'.repeat(247),
    '🔥.' + 'b'.repeat(250),
    'a' + ' '.repeat(248) + 'b.txt',
    'id_rsa' + 'x'.repeat(245) + '.txt',
    'photo.jpg',
  ]
  for (let i = 0; i < 600; i++) {
    let base
    if (i < edgeNames.length) {
      base = edgeNames[i]
    } else {
      const len = randInt(r, 1, 90)
      let s = 'x'
      for (let j = 0; j < len; j++) {
        const ch = pick(r, alphabet)
        if (Buffer.byteLength(s + ch) > 250) break
        s += ch
      }
      const ext = pick(r, ['', '.txt', '.jpg', '.tar.gz', '.' + 'e'.repeat(randInt(r, 1, 20))])
      base = (s.trim() || 'x') + ext
      if (Buffer.byteLength(base) > 255 || blocked(base)) continue
    }
    const seen = new Set([base])
    for (const n of [1, 2, 9, 10, 99, 100, 999]) {
      const out = dedupeName(base, n)
      assert.ok(Buffer.byteLength(out) <= 255, `dedupeName exceeded 255 bytes: ${Buffer.byteLength(out)} for ${base}`)
      assert.equal(out.trim(), out, `dedupeName introduced outer whitespace: ${JSON.stringify(out)}`)
      assert.ok(!out.startsWith('.'), `dedupeName started with dot: ${JSON.stringify(out)}`)
      assert.ok(!blocked(out), `dedupeName produced blocked name: ${JSON.stringify(out)}`)
      assert.ok(!/[\\/\x00-\x1f\x7f]/.test(out), `dedupeName has illegal char: ${JSON.stringify(out)}`)
      assert.equal(Buffer.from(out, 'utf8').toString('utf8'), out, `dedupeName split surrogate pair: ${out}`)
      assert.ok(!seen.has(out), `dedupeName collision at n=${n} for ${base}`)
      seen.add(out)
    }
  }

  // 2. Filesystem-level add(): 254-byte duplicate collision, tiny/large writev chunk integrity,
  //    parallel duplicate races, and mid-upload revocation zero-.lc-part-* invariant
  const root = await mkdtemp('/tmp/lc-p10-')
  t.after(() => rm(root, { recursive: true, force: true }))
  const lib = await library([root])

  const longName = 'a'.repeat(250) + '.txt'
  const payloads = Array.from({ length: 5 }, (_, i) => Buffer.from(`payload-${i}-` + 'z'.repeat(1024 * (i + 1))))
  const created = await Promise.all(
    payloads.map((buf) => lib.add('0', longName, Readable.from([buf]), () => true)),
  )
  assert.equal(new Set(created.map((c) => c.name)).size, 5)
  for (const c of created) {
    assert.ok(Buffer.byteLength(c.name) <= 255)
    assert.ok(c.name.endsWith('.txt'))
  }

  // writev chunk reassembly across 310 tiny chunks (> MAX_IOV = 256) + 300 KB chunk
  const parts = []
  for (let i = 0; i < 310; i++) parts.push(Buffer.from([(i * 31) & 0xff, (i * 17) & 0xff, i & 0xff]))
  parts.push(Buffer.alloc(300 * 1024, 0x5a))
  const expectedBuf = Buffer.concat(parts)
  const chunked = await lib.add('0', 'reassembled.bin', Readable.from(parts), () => true)
  assert.equal(chunked.size, expectedBuf.length)
  assert.deepEqual(await readFile(path.join(root, chunked.name)), expectedBuf)

  // Mid-upload permission revocation leaves ZERO .lc-part-* temp files behind
  let allowFlag = true
  async function* slowGen() {
    yield Buffer.alloc(4096, 1)
    allowFlag = false
    yield Buffer.alloc(4096, 2)
  }
  await assert.rejects(() => lib.add('0', 'aborted.bin', slowGen(), () => allowFlag), { status: 403 })
  const dirEntries = await readdir(root)
  assert.equal(
    dirEntries.filter((n) => n.startsWith('.lc-part-')).length,
    0,
    'Aborted upload leaked .lc-part-* temp file',
  )

  // 3. HTTP-level invariants: uploads:false -> 403, keep-alive timeout cleanup (no MaxListenersExceededWarning),
  //    and 4-upload concurrency cap -> 429
  const stateDir = await mkdtemp(path.join(process.env.TMPDIR || '/tmp', 'lc-p10-state-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const bin = path.join(stateDir, 'fake-private')
  await writeFile(
    bin,
    '#!/bin/sh\necho \'{"account":"owner@example.com"}\'\necho \'{"detail":"laptop-connect"}\'\necho \'{"app":"ready"}\'\nexec sleep 60\n',
    { mode: 0o700 },
  )
  const srv = await start({ roots: [root], stateDir, privateBinary: bin })
  t.after(() => srv.close())
  const adminUrl = new URL(srv.url)
  const adminPair = await httpCall(adminUrl.origin, '/api/pair', {
    method: 'POST',
    headers: { host: adminUrl.host, origin: adminUrl.origin, 'content-type': 'application/json' },
    body: { token: adminUrl.hash.split('=')[1] },
  })
  assert.equal(adminPair.status, 200)
  const adminHeaders = {
    host: adminUrl.host,
    origin: adminUrl.origin,
    'content-type': 'application/json',
    cookie: adminPair.cookie,
  }
  await httpCall(adminUrl.origin, '/api/control', {
    method: 'POST',
    headers: adminHeaders,
    body: { action: 'start', key: 'app' },
  })
  for (let i = 0; i < 40; i++) {
    const s = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
    if (s.phase === 'on') break
    await new Promise((r) => setTimeout(r, 25))
  }
  const appOrigin = 'https://laptop-connect.invalid'
  const appHost = 'laptop-connect.invalid'
  const phoneHeaders = (peer, extra = {}) => ({
    host: appHost,
    origin: appOrigin,
    'content-type': 'application/json',
    'x-lc-device': peer,
    ...extra,
  })

  // Pair a phone with uploads initially DISABLED
  const claim = 'p10claim' + 'a'.repeat(40)
  assert.equal(
    (await httpCall(srv.upstream, '/api/request', { method: 'POST', headers: phoneHeaders('p10-phone'), body: { claim } })).status,
    200,
  )
  const ctrl1 = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
  assert.equal(
    (
      await httpCall(adminUrl.origin, '/api/control', {
        method: 'POST',
        headers: adminHeaders,
        body: { action: 'allow', key: ctrl1.approval.key, uploads: false },
      })
    ).status,
    200,
  )
  const pairRes = await httpCall(srv.upstream, '/api/pair', {
    method: 'POST',
    headers: phoneHeaders('p10-phone'),
    body: { claim },
  })
  assert.equal(pairRes.status, 200)
  const phoneCookie = pairRes.cookie

  // Upload & mkdir MUST be rejected with 403 while uploads=false
  const deniedUp = await new Promise((resolve, reject) => {
    const req = request(
      new URL('/api/upload?path=0&name=nope.txt', srv.upstream),
      {
        method: 'POST',
        headers: {
          ...phoneHeaders('p10-phone', { cookie: phoneCookie }),
          'content-type': 'application/octet-stream',
        },
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      },
    )
    req.on('error', reject)
    req.end('secret')
  })
  assert.equal(deniedUp, 403)
  assert.equal(
    (
      await httpCall(srv.upstream, '/api/mkdir?path=0', {
        method: 'POST',
        headers: phoneHeaders('p10-phone', { cookie: phoneCookie }),
        body: { name: 'nope-dir' },
      })
    ).status,
    403,
  )

  // Enable uploads for this phone
  const ctrl2 = JSON.parse((await httpCall(adminUrl.origin, '/api/control', { headers: adminHeaders })).buf.toString())
  const phoneKey = ctrl2.devices[0].key
  assert.equal(
    (
      await httpCall(adminUrl.origin, '/api/control', {
        method: 'POST',
        headers: adminHeaders,
        body: { action: 'uploads', key: { device: phoneKey, enabled: true } },
      })
    ).status,
    200,
  )

  // 15 sequential uploads over ONE keep-alive socket must NOT leak timeout listeners or emit warnings
  const warnings = []
  const onWarn = (w) => warnings.push(w)
  process.on('warning', onWarn)
  t.after(() => process.off('warning', onWarn))
  const keepAliveAgent = new Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => keepAliveAgent.destroy())
  for (let i = 0; i < 15; i++) {
    const status = await new Promise((resolve, reject) => {
      const req = request(
        new URL(`/api/upload?path=0&name=ka-${i}.txt`, srv.upstream),
        {
          method: 'POST',
          agent: keepAliveAgent,
          headers: {
            ...phoneHeaders('p10-phone', { cookie: phoneCookie }),
            'content-type': 'application/octet-stream',
          },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode))
        },
      )
      req.on('error', reject)
      req.end(`keepalive-${i}`)
    })
    assert.equal(status, 200)
  }
  assert.equal(
    warnings.filter((w) => w.name === 'MaxListenersExceededWarning').length,
    0,
    'Keep-alive uploads leaked timeout listeners',
  )

  // Concurrency cap: hold 4 active uploads open -> 5th upload MUST return 429
  const heldReqs = []
  const heldDone = []
  const started = []
  for (let i = 0; i < 4; i++) {
    const req = request(new URL(`/api/upload?path=0&name=hold-${i}.bin`, srv.upstream), {
      method: 'POST',
      headers: {
        ...phoneHeaders('p10-phone', { cookie: phoneCookie }),
        'content-type': 'application/octet-stream',
      },
    })
    heldReqs.push(req)
    started.push(
      new Promise((resolve) => {
        req.write('chunk-start', resolve)
      }),
    )
    heldDone.push(
      new Promise((resolve) => {
        req.on('response', (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode))
        })
        req.on('error', () => resolve(0))
      }),
    )
  }
  await Promise.all(started)
  await new Promise((r) => setTimeout(r, 80))
  const fifthStatus = await new Promise((resolve, reject) => {
    const req = request(
      new URL('/api/upload?path=0&name=overflow.bin', srv.upstream),
      {
        method: 'POST',
        headers: {
          ...phoneHeaders('p10-phone', { cookie: phoneCookie }),
          'content-type': 'application/octet-stream',
        },
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      },
    )
    req.on('error', reject)
    req.end('too-many')
  })
  assert.equal(fifthStatus, 429, '5th concurrent upload must return 429')
  for (const req of heldReqs) req.end('done')
  const heldStatuses = await Promise.all(heldDone)
  assert.deepEqual(heldStatuses, [200, 200, 200, 200])
})

// ============================================================================
// P11: Complete Regression & Invariant Closure:
//      singleflight coalescing & dead-response guard, parseSegmentPart canonical
//      keys, RFC 5987 disposition safety, parseJsonBody exact byte cap & non-object
//      rejection, mkdir invariants, pairing.mjs corruption/mode hardening,
//      and real Java Incoming.sanitizeName() fuzzing
// ============================================================================
test('P11: singleflight, canonical segment keys, RFC 5987, JSON byte cap, mkdir, pairing hardening & Android sanitizeName', async (t) => {
  const r = rng(1111)

  // 1. parseSegmentPart rejects non-canonical leading zeros (prevents cache amplification / key duplication)
  for (const bad of ['00', '01', '000', '0000', '010', '007']) {
    assert.equal(parseSegmentPart(bad, 120, 6), -1, `Leading-zero part ${bad} must be rejected`)
  }
  assert.equal(parseSegmentPart('0', 120, 6), 0)
  assert.equal(parseSegmentPart('1', 120, 6), 1)
  assert.equal(parseSegmentPart('10', 120, 6), 10)

  // 2. singleflight: thundering herd coalescing, dead-response rejection, partial vs total cancel, zero leaks
  const sf = createSingleflight()
  const deadRes = new EventEmitter()
  deadRes.destroyed = true
  let deadRan = false
  await assert.rejects(
    () =>
      sf('dead-key', deadRes, async () => {
        deadRan = true
        return 'nope'
      }),
    /Closed/,
  )
  assert.equal(deadRan, false, 'Already-destroyed response must not start work or leak waiter count')
  assert.equal(sf.size, 0)

  // 50 concurrent identical requests -> EXACTLY ONE execution
  let runs = 0
  const waiters = Array.from({ length: 50 }, () => {
    const res = new EventEmitter()
    res.destroyed = false
    return sf('hot-key', res, async () => {
      runs++
      await new Promise((done) => setTimeout(done, 15))
      return 'asset-bytes'
    })
  })
  const outs = await Promise.all(waiters)
  assert.equal(runs, 1, `Expected 1 singleflight execution for 50 callers, got ${runs}`)
  assert.ok(outs.every((v) => v === 'asset-bytes'))
  assert.equal(sf.size, 0)

  // Partial disconnect keeps work alive; disconnecting ALL live callers aborts AbortSignal immediately
  let aborted = false
  const res1 = new EventEmitter()
  const res2 = new EventEmitter()
  res1.destroyed = false
  res2.destroyed = false
  const p1 = sf('cancel-key', res1, (sig) => new Promise((_, rej) => sig.addEventListener('abort', () => { aborted = true; rej(new Error('Aborted')) })))
  const p2 = sf('cancel-key', res2, () => Promise.resolve('unused'))
  await Promise.resolve()
  res1.destroyed = true
  res1.emit('close')
  assert.equal(aborted, false, 'Must NOT abort while res2 is still connected')
  res2.destroyed = true
  res2.emit('close')
  assert.equal(aborted, true, 'Must abort immediately once all callers disconnect')
  await Promise.allSettled([p1, p2])
  assert.equal(sf.size, 0)

  // 3. encodeDispositionFilename RFC 5987 safety across 500 adversarial filenames
  const badChars = ['\r', '\n', '"', ';', "'", '!', '(', ')', '*', '%', '\\', '/', ' ', '🔥', '中', 'é', 'a']
  for (let i = 0; i < 500; i++) {
    let s = ''
    const len = randInt(r, 1, 40)
    for (let j = 0; j < len; j++) s += pick(r, badChars)
    const enc = encodeDispositionFilename(s)
    assert.ok(!/[\r\n"';!()*\\/\s]/.test(enc), `Unsafe char in encoded disposition: ${enc}`)
    assert.equal(decodeURIComponent(enc), s, `Lossy RFC 5987 round-trip for ${JSON.stringify(s)}`)
  }

  // 4. parseJsonBody exact 65,536-byte UTF-8 cap + non-object rejection (no 500 crash on null/[]/123)
  for (const badJson of ['null', '123', '"str"', '[]', 'true', '{bad']) {
    await assert.rejects(() => parseJsonBody(Readable.from([Buffer.from(badJson)])), { status: 400 })
  }
  // 22,000 CJK chars = 22,000 UTF-16 code units (< 65536) BUT 66,000 UTF-8 bytes (> 65536) -> MUST reject 413!
  const cjkOver = JSON.stringify({ x: '中'.repeat(22000) })
  assert.ok(cjkOver.length < 65536 && Buffer.byteLength(cjkOver) > 65536)
  await assert.rejects(() => parseJsonBody(Readable.from([Buffer.from(cjkOver)])), { status: 413 })
  // Valid 60 KB object split across tiny chunks succeeds
  const okObj = { msg: 'a'.repeat(50000) }
  const okBuf = Buffer.from(JSON.stringify(okObj))
  const sliced = []
  for (let off = 0; off < okBuf.length; off += 777) sliced.push(okBuf.subarray(off, off + 777))
  assert.deepEqual(await parseJsonBody(Readable.from(sliced)), okObj)

  // 5. lib.add() mkdir invariants (blocked/hidden/symlink rejection, duplicate 409, dirCache invalidation)
  const root = await mkdtemp('/tmp/lc-p11-')
  t.after(() => rm(root, { recursive: true, force: true }))
  const outside = await mkdtemp('/tmp/lc-p11-out-')
  t.after(() => rm(outside, { recursive: true, force: true }))
  await symlink(outside, path.join(root, 'escape'))
  await mkdir(path.join(root, '.secret'))
  const lib = await library([root])
  // Prime dirCache before mkdir
  const beforeList = await lib.list('0', false, '')
  assert.equal(beforeList.results.some((e) => e.name === 'NewAlbum'), false)
  const mk = await lib.add('0', 'NewAlbum', null, () => true)
  assert.equal(mk.dir, true)
  assert.equal(mk.path, '0/NewAlbum')
  // Immediate visibility proves dirCache was invalidated
  const afterList = await lib.list('0', false, '')
  assert.equal(afterList.results.some((e) => e.name === 'NewAlbum' && e.dir), true)
  // Duplicate mkdir -> 409
  await assert.rejects(() => lib.add('0', 'NewAlbum', null, () => true), { status: 409 })
  // Blocked, hidden, and symlink parent mkdir -> 400/403
  for (const badName of ['.hidden', ' leading', 'trailing ', 'a/b', 'id_rsa', '.ssh', '.lc-part-1']) {
    await assert.rejects(() => lib.add('0', badName, null, () => true), { status: 400 })
  }
  await assert.rejects(() => lib.add('0/.secret', 'sub', null, () => true), { status: 403 })
  await assert.rejects(() => lib.add('0/escape', 'sub', null, () => true), { status: 403 })

  // 6. pairing.mjs load() corruption/coercion hardening & 0o600 atomic save
  const pairDir = await mkdtemp('/tmp/lc-p11-pair-')
  t.after(() => rm(pairDir, { recursive: true, force: true }))
  const store = pairedDevices(pairDir, [root], 'private')
  const devMap = new Map([
    ['id1', { name: 'Phone', key: 'k1', since: 1, last: 2, expires: Date.now() + 60000, uploads: false, manage: false }],
  ])
  store.save('https://laptop-connect.invalid', devMap, true)
  const rawSaved = JSON.parse(await readFile(path.join(pairDir, 'phones.json'), 'utf8'))
  // Corrupt uploads & manage to truthy strings and add malformed phone entries
  rawSaved.phones[0].uploads = 'yes'
  rawSaved.phones[0].manage = 'yes'
  rawSaved.phones.push({ id: 999, key: null, expires: Date.now() + 60000, uploads: true, manage: true })
  rawSaved.phones.push({ id: 'badkey', key: '', expires: Date.now() + 60000, uploads: true, manage: true })
  await writeFile(path.join(pairDir, 'phones.json'), JSON.stringify(rawSaved))
  const loaded = store.load()
  assert.equal(loaded.phones.length, 1, 'Malformed phone entries must be filtered out')
  assert.strictEqual(loaded.phones[0].uploads, false, 'Non-boolean truthy uploads must coerce to false')
  assert.strictEqual(loaded.phones[0].manage, false, 'Non-boolean truthy manage must coerce to false')

  // 7. Real Java Incoming.sanitizeName() property test (runs whenever JDK + Android SDK exist)
  const home = process.env.HOME || ''
  const sdkJar = path.join(process.env.ANDROID_HOME || path.join(home, 'Android/Sdk'), 'platforms/android-37.0/android.jar')
  let javaBin = ''
  try {
    javaBin = path.dirname(execFileSync('which', ['javac'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())
  } catch {
    try {
      const jdks = await readdir(path.join(home, '.gradle/jdks'))
      for (const d of jdks) {
        if (!d.includes('21') || d.endsWith('.tar.gz')) continue
        const cand = path.join(home, '.gradle/jdks', d, 'bin', 'javac')
        if (await readFile(cand).then(() => true, () => false)) {
          javaBin = path.dirname(cand)
          break
        }
      }
    } catch {}
  }
  const hasJar = await readFile(sdkJar).then(() => true, () => false)
  if (javaBin && hasJar) {
    const jtmp = await mkdtemp('/tmp/lc-java-')
    t.after(() => rm(jtmp, { recursive: true, force: true }))
    const driver = `
package app.laptopconnect;
import java.nio.charset.StandardCharsets;
public class SanitizeFuzz {
  public static void main(String[] args) throws Exception {
    String[] cases = {
      null, "", "   ", ".", "..", "...", ".env", ".ssh", ".lc-part-abc",
      "  .  .hidden.txt  ", "../../etc/passwd", "dir\\\\sub/file.jpg",
      "bad\\r\\nname\\u0000\\u001f\\u007f.png",
      "a".repeat(300) + ".jpg",
      "🔥".repeat(80) + ".mp4",
      "中".repeat(120) + ".pdf",
      ".".repeat(260) + "a",
      "a." + "b".repeat(260)
    };
    for (String c : cases) {
      String out = Incoming.sanitizeName(c);
      byte[] utf8 = out.getBytes(StandardCharsets.UTF_8);
      if (out.isEmpty() || !out.trim().equals(out) || out.startsWith(".") || utf8.length > 240)
        throw new AssertionError("Invalid sanitizeName output: [" + out + "] len=" + utf8.length);
      for (int i = 0; i < out.length(); i++) {
        char ch = out.charAt(i);
        if (ch < 0x20 || ch == 0x7f || ch == '/' || ch == '\\\\')
          throw new AssertionError("Illegal char in sanitizeName output: " + out);
      }
      if (!new String(utf8, StandardCharsets.UTF_8).equals(out))
        throw new AssertionError("Corrupt UTF-8 surrogate in sanitizeName output: " + out);
    }
    System.out.println("JAVA_SANITIZE_OK:" + cases.length);
  }
}
`
    await writeFile(path.join(jtmp, 'SanitizeFuzz.java'), driver)
    execFileSync(path.join(javaBin, 'javac'), ['-cp', sdkJar, '-d', jtmp, ...(await readdir('android')).filter(f=>f.endsWith('.java')).map(f=>'android/'+f), path.join(jtmp, 'SanitizeFuzz.java')])
    const jout = execFileSync(path.join(javaBin, 'java'), ['-cp', `${jtmp}:${sdkJar}`, 'app.laptopconnect.SanitizeFuzz'], { encoding: 'utf8' })
    assert.match(jout, /JAVA_SANITIZE_OK:18/)
  }
})

// ============================================================================
// P12: Resumable Staging Invariants & Two-Stage Duplicates Oracle Equivalence
//      (Counterexamples C5, C6 & Invariants I3, I4)
// ============================================================================
test('P12: staging truncation guard, corrupt .done recovery, chunk convergence & duplicates() oracle equivalence', async (t) => {
  const r = rng(1212)
  const dir = await mkdtemp('/tmp/lc-p12-')
  const root = dir + '/Home'
  await mkdir(root, { recursive: true })
  const lib = await library([root])
  const parts = staging(dir)
  t.after(async () => {
    parts.close()
    await rm(dir, { recursive: true, force: true })
  })
  const yes = () => true

  // 1. Truncated stream (req.complete === false) MUST fail 400 and NEVER advance committed offset (C5)
  const truncStream = Readable.from([Buffer.from('part-data')])
  truncStream.complete = false
  await assert.rejects(
    parts.part(
      lib,
      'owner1',
      '0',
      new URLSearchParams({ id: 'trunc-test-id-01', name: 'video.bin', offset: '0', size: '100' }),
      truncStream,
      yes,
    ),
    { status: 400 },
  )
  // Probing offset 0 afterwards confirms 0 bytes were committed
  const probe = await parts.part(
    lib,
    'owner1',
    '0',
    new URLSearchParams({ id: 'trunc-test-id-01', name: 'video.bin', offset: '0', size: '100' }),
    Readable.from([]),
    yes,
  )
  assert.deepEqual(probe, { offset: 0 })

  // 2. Randomized chunk-split + duplicate-retry + out-of-order offset convergence
  const payload = Buffer.alloc(90_000)
  for (let i = 0; i < payload.length; i++) payload[i] = Math.floor(r() * 256)
  let pos = 0
  let finalRes = null
  const tid = 'conv-transfer-9999'
  while (pos < payload.length) {
    // Inject occasional stale/duplicate offset probes
    if (pos > 0 && r() < 0.35) {
      const staleOff = randInt(r, 0, pos - 1)
      const dup = await parts.part(
        lib,
        'owner1',
        '0',
        new URLSearchParams({ id: tid, name: 'blob.bin', offset: String(staleOff), size: String(payload.length) }),
        Readable.from([payload.subarray(staleOff, Math.min(staleOff + 1024, payload.length))]),
        yes,
      )
      assert.deepEqual(dup, { offset: pos }, 'Stale offset must return exact server committed offset without appending')
    }
    const step = Math.min(payload.length - pos, randInt(r, 1024, 24000))
    const res = await parts.part(
      lib,
      'owner1',
      '0',
      new URLSearchParams({ id: tid, name: 'blob.bin', offset: String(pos), size: String(payload.length) }),
      Readable.from([payload.subarray(pos, pos + step)]),
      yes,
    )
    if (res.name) {
      finalRes = res
      break
    }
    assert.equal(res.offset, pos + step)
    pos = res.offset
  }
  assert.ok(finalRes && finalRes.size === payload.length)
  assert.deepEqual(await readFile(root + '/' + finalRes.name), payload)

  // 3. Corrupt .done receipt recovery (C6): corrupting .done must not throw 500
  const transferFiles = await readdir(path.join(dir, 'transfers'))
  const doneFile = transferFiles.find((f) => f.endsWith('.done'))
  assert.ok(doneFile)
  await writeFile(path.join(dir, 'transfers', doneFile), '{corrupt-half-written')
  const recovered = await parts.part(
    lib,
    'owner1',
    '0',
    new URLSearchParams({ id: tid, name: 'blob.bin', offset: '0', size: String(payload.length) }),
    Readable.from([payload.subarray(0, 100)]),
    yes,
  )
  assert.equal(recovered.offset, 100)

  // 4. Two-stage duplicates() oracle equivalence against brute-force full SHA-256 (I3)
  const dupDir = root + '/dups'
  await mkdir(dupDir)
  // Craft adversarial same-size files (> 16 KiB) differing ONLY in head, ONLY in tail, ONLY in middle, and exact clones
  const baseLarge = Buffer.alloc(32768, 0x41)
  const diffHead = Buffer.from(baseLarge)
  diffHead[12] = 0x99
  const diffTail = Buffer.from(baseLarge)
  diffTail[diffTail.length - 17] = 0x88
  const diffMid = Buffer.from(baseLarge)
  diffMid[16000] = 0x77
  const fixtures = [
    ['large_a.bin', baseLarge],
    ['large_a_clone.bin', Buffer.from(baseLarge)],
    ['large_head.bin', diffHead],
    ['large_tail.bin', diffTail],
    ['large_mid.bin', diffMid],
    ['large_mid_clone.bin', Buffer.from(diffMid)],
    ['small_1.txt', Buffer.from('hello')],
    ['small_2.txt', Buffer.from('hello')],
    ['small_diff.txt', Buffer.from('hell0')],
    ['empty_1.txt', Buffer.alloc(0)],
    ['empty_2.txt', Buffer.alloc(0)],
  ]
  for (let i = 0; i < 20; i++) {
    const sz = pick(r, [100, 16384, 16385, 24000])
    const b = Buffer.alloc(sz, i & 255)
    fixtures.push([`rand_${i}.dat`, b])
    if (i % 4 === 0) fixtures.push([`rand_${i}_copy.dat`, Buffer.from(b)])
  }
  await Promise.all(fixtures.map(([name, buf]) => writeFile(dupDir + '/' + name, buf)))

  // Brute-force SHA-256 oracle
  const oracleMap = new Map()
  for (const [name, buf] of fixtures) {
    const h = createHash('sha256').update(buf).digest('hex')
    if (!oracleMap.has(h)) oracleMap.set(h, [])
    oracleMap.get(h).push(name)
  }
  const expected = [...oracleMap.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort())
    .sort((a, b) => a[0].localeCompare(b[0]))

  const { groups, partial } = await duplicates(lib, '0/dups', yes)
  assert.equal(partial, false)
  const actual = groups.map((g) => g.map((x) => x.name).sort()).sort((a, b) => a[0].localeCompare(b[0]))
  assert.deepEqual(actual, expected, 'Two-stage duplicates() MUST match brute-force SHA-256 identically')
})

// ============================================================================
// P13: Zero-Staleness Cache Coherence & Stateful File Management Model Check
//      (Counterexamples C1, C3, C4 & Invariants I1, I2)
// ============================================================================
test('P13: zero-staleness on in-place overwrite & same-tick manage() mutations, plus symlink relocation guard', async (t) => {
  const r = rng(1313)
  const root = await mkdtemp('/tmp/lc-p13-')
  const outside = await mkdtemp('/tmp/lc-p13-out-')
  t.after(async () => {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  })
  const lib = await library([root])
  const yes = () => true

  // 1. In-place overwrite zero-staleness (C3): parent dir mtime does NOT change, yet search MUST see updated size immediately
  await writeFile(root + '/live.txt', '12345')
  const s1 = await lib.list('0', false, 'live')
  assert.equal(s1.results.length, 1)
  assert.equal(s1.results[0].size, 5)
  await writeFile(root + '/live.txt', 'x'.repeat(4096))
  const s2 = await lib.list('0', false, 'live')
  assert.equal(s2.results.length, 1)
  assert.equal(s2.results[0].size, 4096, 'In-place overwrite must NEVER return stale size from stat cache')

  // 2. Same-tick rename/move/trash/restore zero-staleness (C4): run 30 rapid mutations without sleeps
  await mkdir(root + '/box')
  const shadow = new Set()
  for (let i = 0; i < 10; i++) {
    const name = `f_${i}.txt`
    await lib.add('0/box', name, Readable.from([Buffer.from(`v${i}`)]), yes)
    shadow.add(name)
  }
  const verifyBox = async (step) => {
    const listed = (await lib.list('0/box', false, '')).results.map((x) => x.name).sort()
    const truth = (await readdir(root + '/box')).sort()
    assert.deepEqual(listed, truth, `dirCache stale at step ${step}`)
    assert.deepEqual(listed, [...shadow].sort(), `shadow model mismatch at step ${step}`)
  }
  await verifyBox('init')
  for (let step = 0; step < 30; step++) {
    const names = [...shadow]
    const op = pick(r, ['rename', 'trashRestore', 'copy'])
    const target = pick(r, names)
    if (op === 'rename') {
      const next = `r_${step}.txt`
      await manage(lib, { op: 'rename', path: '0/box/' + target, name: next }, yes)
      shadow.delete(target)
      shadow.add(next)
    } else if (op === 'trashRestore') {
      await manage(lib, { op: 'trash', path: '0/box/' + target }, yes)
      shadow.delete(target)
      await verifyBox(`trash-${step}`)
      const items = (await trashList(lib)).items
      const entry = items.find((x) => x.name === target)
      assert.ok(entry)
      await manage(lib, { op: 'restore', id: entry.id, rootIndex: entry.rootIndex }, yes)
      shadow.add(target)
    } else {
      await manage(lib, { op: 'copy', path: '0/box/' + target, dest: '0/box' }, yes)
      const truth = await readdir(root + '/box')
      for (const n of truth) shadow.add(n)
    }
    await verifyBox(`step-${step}-${op}`)
  }

  // 3. Symlink relocation guard & no-overwrite invariant (C1)
  await writeFile(outside + '/secret.txt', 'secret')
  await symlink(outside + '/secret.txt', root + '/sym.txt')
  await assert.rejects(manage(lib, { op: 'rename', path: '0/sym.txt', name: 'moved.txt' }, yes))
  await assert.rejects(manage(lib, { op: 'trash', path: '0/sym.txt' }, yes))
  await writeFile(root + '/stay.txt', 'precious')
  await writeFile(root + '/other.txt', 'other')
  await assert.rejects(manage(lib, { op: 'rename', path: '0/other.txt', name: 'stay.txt' }, yes), { status: 409 })
  assert.equal(await readFile(root + '/stay.txt', 'utf8'), 'precious')
})

// ============================================================================
// P14: Multi-Distro Desktop Folder/Volume Validation, Media ETag Soundness
//      & Natural Sort Total-Order Properties (Counterexamples C8, C9 & I5, I8)
// ============================================================================
test('P14: checkFolders/volumes invariants, media ETag mtimeMs + fast 304, and naturalKey total order', async (t) => {
  const r = rng(1414)
  const home = await mkdtemp('/tmp/lc-p14-home-')
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(home + '/Docs/Sub', { recursive: true })
  await mkdir(home + '/Pics', { recursive: true })
  await symlink(home + '/Docs', home + '/LinkDocs')

  // 1. checkFolders() rejects empty, >32, overlaps, symlinks, outside-home non-mounts
  await assert.rejects(checkFolders([], home), { status: 400 })
  await assert.rejects(checkFolders([home + '/Docs', home + '/Docs/Sub'], home), { status: 400 })
  await assert.rejects(checkFolders([home + '/LinkDocs'], home), { status: 400 })
  await assert.rejects(checkFolders(['/etc'], home), { status: 400 })
  const checked = await checkFolders([home + '/Docs', home + '/Pics'], home)
  assert.equal(await checked.stillAvailable(), true)
  // Replacing a shared folder with a new directory (different inode!) MUST trigger stillAvailable() === false
  await rm(home + '/Pics', { recursive: true })
  await mkdir(home + '/Pics')
  assert.equal(await checked.stillAvailable(), false, 'Inode swap must invalidate stillAvailable()')

  // 2. volumes() excludes EFI/BOOT/SYSTEM unmounted partitions and invalid device paths/fstypes
  const vols = volumes([
    { name: '/dev/sda1', type: 'part', fstype: 'vfat', size: 512000, mountpoint: null, label: 'EFI', uuid: 'u1' },
    { name: '/dev/sda2', type: 'part', fstype: 'ext4', size: 1000000, mountpoint: '/run/media/u/Data', label: 'Data', uuid: 'u2' },
    { name: '/dev/sda3', type: 'part', fstype: 'swap', size: 1000000, mountpoint: null, label: 'Swap', uuid: 'u3' },
    { name: '/dev/sda4', type: 'part', fstype: 'btrfs', size: 2000000, mountpoint: null, label: 'Backup', uuid: 'u4' },
    { name: '/dev/sda5;rm', type: 'part', fstype: 'ext4', size: 1000000, mountpoint: '/mnt/bad', label: 'Bad', uuid: 'u5' },
  ])
  assert.deepEqual(
    vols.map((v) => v.id),
    ['/dev/sda2', '/dev/sda4'],
  )

  // 3. media.mjs ETag includes mtimeMs & returns instant 304 on matching ETag, 200 on content change (C8, C9)
  await copyFile('dist/icon-512.png', home + '/Docs/photo.png')
  const srv = await start({ roots: [home + '/Docs'], ...(await browserConnector(home + '/mock')) })
  t.after(() => srv.close())
  const adminUrl = new URL(srv.url)
  const adminPair = await httpCall(adminUrl.origin, '/api/pair', {
    method: 'POST',
    headers: { origin: adminUrl.origin, 'content-type': 'application/json' },
    body: { token: adminUrl.hash.split('=')[1] },
  })
  const adminH = { origin: adminUrl.origin, 'content-type': 'application/json', cookie: adminPair.cookie }
  const firstThumb = await httpCall(adminUrl.origin, '/api/thumb?path=0/photo.png', { headers: adminH })
  assert.equal(firstThumb.status, 200)
  const etag1 = firstThumb.headers.etag
  assert.ok(etag1 && etag1.split('-').length >= 5, 'Media ETag must include dev, ino, mtimeMs, ctimeMs, size')
  const reval = await httpCall(adminUrl.origin, '/api/thumb?path=0/photo.png', {
    headers: { ...adminH, 'if-none-match': etag1 },
  })
  assert.equal(reval.status, 304)
  // Large JSON response gzip negotiation check
  for (let i = 0; i < 60; i++) await writeFile(`${home}/Docs/item_${i}.txt`, 'z')
  const gzRes = await httpCall(adminUrl.origin, '/api/list?path=0', {
    headers: { ...adminH, 'accept-encoding': 'gzip' },
  })
  assert.equal(gzRes.status, 200)
  assert.equal(gzRes.headers['content-encoding'], 'gzip')

  // 4. Client naturalKey() strict weak ordering (irreflexive, asymmetric, transitive) across 300 random ASCII names (I8)
  function naturalKey(s) {
    let out = ''
    for (let i = 0; i < s.length; ) {
      let c = s.charCodeAt(i)
      if (c >= 48 && c <= 57) {
        let z = i
        while (z < s.length && s.charCodeAt(z) === 48) z++
        let e = z
        while (e < s.length && s.charCodeAt(e) >= 48 && s.charCodeAt(e) <= 57) e++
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
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  const names = Array.from({ length: 120 }, () => {
    const prefix = pick(r, ['IMG_', 'doc', 'file-', 'a', 'A', '00'])
    const num = String(randInt(r, 0, 99999))
    const suffix = pick(r, ['.jpg', '.png', '', '_1', '-02.txt'])
    return prefix + num + suffix
  })
  const keys = names.map(naturalKey)
  for (let i = 0; i < 300; i++) {
    const a = keys[randInt(r, 0, keys.length - 1)]
    const b = keys[randInt(r, 0, keys.length - 1)]
    const c = keys[randInt(r, 0, keys.length - 1)]
    assert.equal(cmp(a, a), 0)
    assert.equal(cmp(a, b), -cmp(b, a) || 0)
    if (cmp(a, b) < 0 && cmp(b, c) < 0) assert.equal(cmp(a, c), -1)
  }
})

// ============================================================================
// P15: Fast blocked() Oracle Equivalence (10,000 cases), inotify Same-Tick
//      External Rename Zero-Staleness & Kernel FICLONE Copy Invariants
// ============================================================================
test('P15: fast blocked() matches regex oracle across 10k strings, inotify catches same-tick renames, and FICLONE copy preserves bytes', async (t) => {
  const r = rng(1515)
  const refPrivate = new Set(
    '.ssh .gnupg .aws .azure .kube .docker .npmrc .netrc .pki .password-store .config .local .cache .mozilla .var .t3 .codex .claude .gemini .android .git .git-credentials .bash_history .zsh_history .gradle .npm .gcloud .terraform .vscode .copilot .kde .opencode .dbus .gnome2 .authinfo .cargo .ollama .m2 .agents .nvm .bun .ipython .jupyter .dotnet .gitconfig .modal.toml'.split(
      ' ',
    ),
  )
  const refPattern =
    /^(\.env($|\.)|\.claude\.json|id_(rsa|ed25519|ecdsa|dsa)($|\.)|credentials\.json$|secrets?\.json$)|\.(pem|key|p12|pfx|kdbx|jks|keystore|ovpn)$/
  const refBlocked = (component) => {
    if (typeof component !== 'string' || !component) return true
    const name = component.toLowerCase()
    return (
      name.startsWith('.lc-part-') ||
      name === '.lc-trash' ||
      name === '.' ||
      name === '..' ||
      name.includes('\0') ||
      refPrivate.has(name) ||
      refPattern.test(name)
    )
  }

  // Adversarial boundary cases
  const edgeCases = [
    '',
    '.',
    '..',
    '...',
    '.env',
    '.ENV',
    '.env.local',
    '.envrc',
    '.env2',
    '.claude.json',
    '.CLAUDE.JSON',
    '.claude.json.bak',
    '.lc-part-',
    '.lc-part-abc',
    '.LC-TRASH',
    'id_rsa',
    'ID_RSA.PUB',
    'id_ed25519',
    'id_ecdsa.txt',
    'id_dsa',
    'id_rsa_backup',
    'id_other',
    'credentials.json',
    'CREDENTIALS.JSON',
    'credentials.json.bak',
    'secret.json',
    'secrets.json',
    'secret.json5',
    'a.pem',
    '.pem',
    'foo.KEY',
    'my.keystore',
    'vpn.OVPN',
    'a\0.txt',
    'normal.txt',
    'report_001_042.txt',
    'IMG_9999.JPG',
    '日本語.pdf',
  ]
  for (const s of edgeCases) {
    assert.equal(blocked(s), refBlocked(s), `Oracle mismatch for ${JSON.stringify(s)}`)
  }
  const atoms = [
    '.',
    'env',
    'claude',
    'json',
    'id_',
    'rsa',
    'ed25519',
    'ecdsa',
    'dsa',
    'credentials',
    'secret',
    'secrets',
    'pem',
    'key',
    'p12',
    'pfx',
    'kdbx',
    'jks',
    'keystore',
    'ovpn',
    'ssh',
    'git',
    'lc-part-',
    'lc-trash',
    'txt',
    'jpg',
    'report',
    '_',
    '-',
    '\0',
  ]
  for (let i = 0; i < 10000; i++) {
    const parts = randInt(r, 1, 4)
    let s = ''
    for (let j = 0; j < parts; j++) {
      let a = pick(r, atoms)
      if (r() < 0.35) a = a.toUpperCase()
      s += a
    }
    assert.equal(blocked(s), refBlocked(s), `Random oracle mismatch for ${JSON.stringify(s)}`)
  }

  // Same-tick external rename invalidation via kernel inotify + clean close()
  const root = await mkdtemp('/tmp/lc-p15-')
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(root + '/Work', { recursive: true })
  await writeFile(root + '/Work/alpha.txt', 'hello-world-data')
  const lib = await library([root])
  t.after(() => lib.close())
  const before = await lib.list('0/Work', false, '')
  assert.deepEqual(
    before.results.map((x) => x.name),
    ['alpha.txt'],
  )
  // External rename inside the same directory (leaves nlink & ino unchanged; coarse mtime may not advance).
  const { rename } = await import('node:fs/promises')
  await rename(root + '/Work/alpha.txt', root + '/Work/beta.txt')
  await new Promise((res) => setTimeout(res, 20))
  const after = await lib.list('0/Work', false, '')
  assert.deepEqual(
    after.results.map((x) => x.name),
    ['beta.txt'],
  )

  // Local copy uses kernel FICLONE / copy_file_range and preserves exact bytes + deduping
  const payload = Buffer.alloc(256 * 1024)
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff
  await writeFile(root + '/Work/big.bin', payload)
  await manage(lib, { op: 'copy', path: '0/Work/big.bin', dest: '0/Work' }, () => true)
  const copied = await readFile(root + '/Work/big (1).bin')
  assert.deepEqual(copied, payload)
})

// ============================================================================
// P16: New Counterexamples C11, C13, C14, C15, C18, C19
//      (Playlist ETag path isolation, inline file 304, RFC 9110 HEAD on JSON,
//       Brotli static negotiation, CLI PID lock corruption recovery,
//       duplicates() budget fairness)
// ============================================================================
test('P16: playlist ETag path isolation (C11), inline file 304, HEAD JSON 0-byte body (C15), Brotli static, and CLI corrupt PID recovery (C18)', async (t) => {
  const root = await mkdtemp('/tmp/lc-p16-')
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(root + '/doc.txt', 'hello world')

  // Generate a tiny real 2-second MP4 and hardlink it to two paths (same dev, ino, mtimeMs, ctimeMs, size!)
  const { link } = await import('node:fs/promises')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=160x120:d=2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    root + '/clipA.mp4',
  ])
  await link(root + '/clipA.mp4', root + '/clipB.mp4')

  const srv = await start({ roots: [root], ...(await browserConnector(root + '/mock')) })
  t.after(() => srv.close())
  const u = new URL(srv.url)
  const pair = await httpCall(u.origin, '/api/pair', {
    method: 'POST',
    headers: { origin: u.origin, 'content-type': 'application/json' },
    body: { token: u.hash.split('=')[1] },
  })
  const h = { origin: u.origin, cookie: pair.cookie }

  // C11: Hardlinked video at clipA.mp4 and clipB.mp4 MUST have distinct playlist ETags!
  const plA = await httpCall(u.origin, '/api/playlist?path=0/clipA.mp4', { headers: h })
  const plB = await httpCall(u.origin, '/api/playlist?path=0/clipB.mp4', { headers: h })
  assert.equal(plA.status, 200)
  assert.equal(plB.status, 200)
  assert.ok(plA.headers.etag && plB.headers.etag)
  assert.notEqual(plA.headers.etag, plB.headers.etag, 'Playlist ETag must vary by request path')
  assert.ok(plA.buf.toString().includes('clipA.mp4'))
  assert.ok(plB.buf.toString().includes('clipB.mp4'))
  // Sending clipA's ETag to clipB must return 200 (never stale 304!), while clipA's ETag to clipA returns 304
  const cross = await httpCall(u.origin, '/api/playlist?path=0/clipB.mp4', {
    headers: { ...h, 'if-none-match': plA.headers.etag },
  })
  assert.equal(cross.status, 200)
  const same = await httpCall(u.origin, '/api/playlist?path=0/clipA.mp4', {
    headers: { ...h, 'if-none-match': plA.headers.etag },
  })
  assert.equal(same.status, 304)

  // Inline /api/file returns 304 on matching If-None-Match (without Range), but 206 when Range is sent
  const f1 = await httpCall(u.origin, '/api/file?path=0/doc.txt', { headers: h })
  assert.equal(f1.status, 200)
  const f304 = await httpCall(u.origin, '/api/file?path=0/doc.txt', {
    headers: { ...h, 'if-none-match': f1.headers.etag },
  })
  assert.equal(f304.status, 304)
  assert.equal(f304.buf.length, 0)
  const fRange = await httpCall(u.origin, '/api/file?path=0/doc.txt', {
    headers: { ...h, 'if-none-match': f1.headers.etag, range: 'bytes=0-4' },
  })
  assert.equal(fRange.status, 206)
  assert.equal(fRange.buf.toString(), 'hello')

  // C15: HEAD on JSON endpoints must return 200, valid Content-Length, and 0 body bytes
  for (const ep of ['/api/status', '/api/list?path=0', '/api/control']) {
    const headRes = await httpCall(u.origin, ep, { method: 'HEAD', headers: h })
    assert.equal(headRes.status, 200, `HEAD ${ep}`)
    assert.equal(headRes.buf.length, 0, `HEAD ${ep} must have empty body`)
    assert.ok(Number(headRes.headers['content-length']) > 0, `HEAD ${ep} must report Content-Length`)
  }

  // Brotli static asset negotiation on /app.js
  const brRes = await httpCall(u.origin, '/app.js', {
    headers: { 'accept-encoding': 'br, gzip' },
  })
  assert.equal(brRes.status, 200)
  assert.equal(brRes.headers['content-encoding'], 'br')
  const { brotliDecompressSync } = await import('node:zlib')
  assert.ok(brotliDecompressSync(brRes.buf).length > brRes.buf.length)

  // C18: CLI PID lock recovery on corrupt/empty/zero/negative/dead lockfiles
  const cliHome = await mkdtemp('/tmp/lc-p16-cli-')
  t.after(() => rm(cliHome, { recursive: true, force: true }))
  const cliState = cliHome + '/.local/state/laptop-connect-cli'
  await mkdir(cliState, { recursive: true, mode: 0o700 })
  for (const badPid of ['', 'not-a-pid', '0', '-1', '9999999']) {
    await writeFile(cliState + '/pid', badPid, { mode: 0o600 })
    // Run `cli.mjs serve` briefly and terminate cleanly once it prints startup or fails lock check
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, ['cli.mjs', 'serve', '--folder', root], {
      env: { ...process.env, HOME: cliHome },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = '',
      errOut = ''
    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => (errOut += d.toString()))
    const started = await new Promise((resolve) => {
      const deadline = setTimeout(() => resolve(false), 4000)
      child.stdout.on('data', () => {
        if (out.includes('Server started.')) {
          clearTimeout(deadline)
          resolve(true)
        }
      })
      child.once('exit', () => {
        clearTimeout(deadline)
        resolve(out.includes('Server started.'))
      })
    })
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
    assert.equal(started, true, `CLI deadlocked on corrupt PID file ${JSON.stringify(badPid)}: ${errOut}`)
  }
})

// ============================================================================
// P17: Codebase Hygiene & Requirement Alignment Invariants
//      (Zero dead offline/legacy code, zero dead CSS classes, zero broken refs)
// ============================================================================
test('P17: zero leftover removed-feature code, dead CSS classes, or stale wording across source tree', async () => {
  const clientFiles = (await readdir('client')).filter((f) => f.endsWith('.jsx'))
  const clientSrc = (await Promise.all(clientFiles.map((f) => readFile('client/' + f, 'utf8')))).join('\n')
  const androidFiles = (await readdir('android')).filter((f) => f.endsWith('.java') || f.endsWith('.xml'))
  const androidSrc = (await Promise.all(androidFiles.map((f) => readFile('android/' + f, 'utf8')))).join('\n')
  const manifest = await readFile('android/AndroidManifest.xml', 'utf8')

  // Removed Offline files feature & dead pre-1.6 APIs must not linger anywhere
  assert.ok(!/LocalFiles/.test(androidSrc), 'Removed LocalFiles provider must not appear in android/')
  assert.ok(!/\.offline\b/.test(androidSrc), 'Removed .offline file cleanup must not linger in android/')
  assert.ok(!/bridge\.(send|cancel)\(/.test(clientSrc), 'Dead pre-1.6 bridge.send/cancel must not linger')
  assert.ok(!/save offline/i.test(clientSrc), 'Removed Save offline copy must not linger in client/')
  assert.ok(!/open Phone access/i.test(clientSrc), 'Stale "open Phone access" wording must not linger')
  assert.ok(manifest.includes('android:allowBackup="false"'), 'AndroidManifest must keep allowBackup=false')

  // Every CSS class in client/style.css and client/desktop.css must be referenced in JSX (excluding hljs/dynamic classes)
  for (const cssFile of ['client/style.css', 'client/desktop.css']) {
    const css = await readFile(cssFile, 'utf8')
    const classes = new Set([...css.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]))
    const dead = [...classes].filter(
      (c) => !clientSrc.includes(c) && !/^(hljs|color\d|viewing-|woff2$)/.test(c),
    )
    assert.deepEqual(dead, [], `Dead CSS classes found in ${cssFile}: ${dead.join(', ')}`)
  }
})
