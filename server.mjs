import { staging, manage, trashList, duplicates } from './drive.mjs'
import { pairedDevices } from './pairing.mjs'
import { createInterface } from 'node:readline'
import { createServer } from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes, createHash, timingSafeEqual, randomInt } from 'node:crypto'
import { homedir, hostname } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs/promises'
import { statSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { once } from 'node:events'
import QRCode from 'qrcode'
import { library, sendFile, fail } from './files.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const distDir = path.join(here, 'dist')

const secret = () => randomBytes(32).toString('base64url')
const hash = (s) => createHash('sha256').update(s).digest('hex')
const sha256Buf = (s) => createHash('sha256').update(String(s)).digest()

export function timingSafeStrEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return timingSafeEqual(sha256Buf(a), sha256Buf(b))
}

export function isJsonContentType(header) {
  if (typeof header !== 'string') return false
  return header.split(';', 1)[0].trim().toLowerCase() === 'application/json'
}

export function getCookie(header, name) {
  if (typeof header !== 'string' || !header) return ''
  const prefix = name + '='
  let start = 0
  while (start < header.length) {
    let end = header.indexOf(';', start)
    if (end === -1) end = header.length
    while (start < end && header.charCodeAt(start) <= 32) start++
    let trimEnd = end
    while (trimEnd > start && header.charCodeAt(trimEnd - 1) <= 32) trimEnd--
    if (trimEnd - start >= prefix.length && header.startsWith(prefix, start)) {
      return header.slice(start + prefix.length, trimEnd)
    }
    start = end + 1
  }
  return ''
}

const types = Object.assign(Object.create(null), {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  webmanifest: 'application/manifest+json',
  wasm: 'application/wasm',
})
const compressible = new Set(['html', 'js', 'mjs', 'css', 'svg', 'webmanifest'])
const staticCache = new Map()
const MAX_STATIC_CACHE = 256

function loadStatic(file) {
  const full = path.join(distDir, file)
  const st = statSync(full)
  const cached = staticCache.get(file)
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached
  }
  const raw = readFileSync(full)
  const ext = path.extname(file).slice(1)
  const type = types[ext] || 'application/octet-stream'
  const immutable = /-[A-Z0-9]{8}\./.test(file)
  const etag = '"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"'
  const gz = compressible.has(ext) && raw.length >= 512 ? gzipSync(raw, { level: 6 }) : null
  const entry = { raw, gz, type, immutable, etag, mtimeMs: st.mtimeMs, size: st.size }
  if (staticCache.size >= MAX_STATIC_CACHE) staticCache.delete(staticCache.keys().next().value)
  staticCache.set(file, entry)
  return entry
}
function json(res, value) {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(value))
}
export async function body(req) {
  const chunks = []
  let bytes = 0
  for await (const part of req) {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part)
    bytes += buf.length
    if (bytes > 65536) fail(413, 'Request too large.')
    chunks.push(buf)
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
  } catch {
    fail(400, 'Invalid request.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'Invalid request.')
  return parsed
}
async function listen(server, port) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return '127.0.0.1:' + server.address().port
}
function headers(res) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'",
  )
}

export async function start({
  roots = [homedir()],
  adminPort = 0,
  phonePort = 0,
  fixedOrigin = '',
  tunnel = path.join(here, 'bin/cloudflared'),
  privateBinary = path.join(here, 'bin/private-connect'),
  stateDir = null,
  installed = false,
  serverName = '',
} = {}) {
  const hostName = serverName || hostname()
  let lib = await library(roots)
  if (fixedOrigin && (new URL(fixedOrigin).origin !== fixedOrigin || !fixedOrigin.startsWith('https://')))
    throw Error('LC_ORIGIN must be an HTTPS origin without a path or trailing slash.')
  const owner = secret()
  let local,
    upstream,
    child,
    origin = '',
    originHost = '',
    pairing = null,
    phase = 'off',
    message = '',
    deadline,
    folderBusy = false,
    cachedQrLink = '',
    cachedQrData = ''
  function setOrigin(next) {
    origin = next
    originHost = next ? new URL(next).host : ''
  }
  const devices = new Map()
  let activeUploads = 0
  const parts = staging(stateDir)
  let messages = []
  function prune() {
    messages = messages.filter((m) => m.expires > Date.now())
  }
  const expireMessages = setInterval(prune, 30000)
  expireMessages.unref()
  const store = pairedDevices(stateDir, lib.roots, fixedOrigin || 'private')
  const appOrigin = 'https://laptop-connect.invalid'
  const savedMode = () => (store.load()?.origin === appOrigin ? 'app' : 'private')
  let mode = fixedOrigin ? 'fixed' : stateDir ? (store.load() ? savedMode() : 'app') : 'quick'
  let approval = null,
    permission = '',
    account = '',
    detail = ''
  function currentApproval() {
    if (approval && Date.now() >= approval.expires) approval = null
    return approval
  }
  let login = '',
    setup = false,
    resume = false,
    retry,
    pending = false
  const durable = () => mode !== 'quick' && !!stateDir && lib.roots.length === roots.length
  function savePhones() {
    if (!durable() || phase !== 'on') return
    if (!devices.size) resume = false
    store.save(origin, devices, resume)
  }
  const client = makeServer(false),
    desktop = makeServer(true)
  local = await listen(desktop, adminPort)
  try {
    upstream = await listen(client, phonePort)
  } catch (e) {
    desktop.close()
    throw e
  }
  const adminOrigin = 'http://' + local
  const adminHost = local
  function revoke(id) {
    const d = devices.get(id)
    if (d) for (const stream of d.streams) stream.destroy()
    devices.delete(id)
    if (d) messages = messages.filter((m) => m.sender !== d.key && m.to !== d.key)
    savePhones()
  }
  function shutdown(reason = '') {
    clearTimeout(deadline)
    clearTimeout(retry)
    login = ''
    permission = ''
    approval = null
    setup = false
    account = ''
    detail = ''
    const proc = child
    child = null
    if (proc) {
      proc.kill()
      setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
      }, 5000).unref()
    }
    phase = 'off'
    message = reason
    setOrigin('')
    pairing = null
    for (const id of devices.keys()) revoke(id)
    client.closeAllConnections()
  }
  function issue() {
    if (phase !== 'on') fail(409, 'Start sharing first.')
    pairing = { token: secret(), expires: Date.now() + 300000 }
  }
  function online(url) {
    clearTimeout(deadline)
    setOrigin(url)
    phase = 'on'
    login = ''
    const saved = durable() && store.load()
    if (saved && saved.origin === origin) {
      resume = saved.resume
      for (const { id, ...device } of saved.phones) devices.set(id, { ...device, streams: new Set() })
    } else if (durable()) {
      store.forget()
      resume = false
    }
    permission = ''
    setup = false
    if (!devices.size && mode !== 'app') issue()
  }
  function startPrivate(attempt = 0) {
    if (!stateDir) fail(400, 'Private access needs the installed app.')
    setup = false
    phase = 'starting'
    message = ''
    const proc = spawn(privateBinary, [upstream, path.join(stateDir, 'network'), mode], {
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        HOME: homedir(),
        PATH: '/usr/bin:/bin',
        TS_NO_LOGS_NO_SUPPORT: 'true',
        LC_SERVER_NAME: serverName,
      },
    })
    child = proc
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', (line) => {
      if (child !== proc || phase !== 'starting') return
      let event
      try {
        event = JSON.parse(line)
      } catch {
        return
      }
      if (event.account) {
        account = String(event.account).slice(0, 180)
        login = ''
      } else if (event.permission && mode === 'private') {
        login = ''
        setup = true
        try {
          const u = new URL(event.permission)
          if (u.origin === 'https://login.tailscale.com' && !u.username && !u.password) permission = u.href
        } catch {}
        if (!permission) permission = 'https://login.tailscale.com/admin/dns'
      } else if (event.detail) {
        detail = String(event.detail).slice(0, 100)
      } else if (event.app === 'ready' && mode === 'app') online(appOrigin)
      else if (event.setup === 'user') {
        shutdown('Use a personal Tailscale identity for this laptop.')
      } else if (event.setup === 'https') {
        shutdown('Browser access needs approval. Try again or use the Android app.')
      } else if (!account && /^https:\/\/login\.tailscale\.com\/[\w/-]+$/.test(event.login)) {
        login = event.login
      } else if (mode === 'private' && /^https:\/\/[a-z0-9.-]+\.ts\.net$/.test(event.origin))
        online(event.origin)
    })
    proc.once('error', () => {
      if (child === proc) shutdown('Private connector unavailable. Reinstall Laptop Connect.')
    })
    proc.once('exit', () => {
      if (child !== proc) return
      const count = phase === 'on' ? 0 : attempt
      shutdown('The private connection closed. Check your internet and try again.')
      if (count >= 4) return
      phase = 'starting'
      message = 'Reconnecting to your private network…'
      retry = setTimeout(() => startPrivate(count + 1), 1500 * 2 ** count)
    })
    deadline = setTimeout(() => shutdown('The connection timed out. Try connecting again.'), 300000)
  }
  async function setResume(enabled) {
    if (!durable() || phase !== 'on' || !devices.size || pending)
      fail(409, 'Pair a phone on a stable address first.')
    pending = true
    const current = origin
    try {
      if (installed)
        await promisify(execFile)(
          '/usr/bin/systemctl',
          ['--user', enabled ? 'enable' : 'disable', 'laptop-connect.service'],
          { timeout: 8000 },
        )
      if (origin === current && devices.size) {
        resume = enabled
        savePhones()
      }
    } finally {
      pending = false
    }
  }
  function connect(attempt = 0) {
    if (phase !== 'off') return
    message = ''
    if (fixedOrigin) return online(fixedOrigin)
    if (mode === 'private' || mode === 'app') return startPrivate()

    phase = 'starting'
    const proc = spawn(
      tunnel,
      ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', 'http://' + upstream],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    child = proc
    let output = '',
      checking = false
    async function ready(addr) {
      checking = true
      setOrigin(addr)
      // New hostnames can briefly return NXDOMAIN. Avoid seeding the OS negative cache.
      const host = new URL(addr).hostname
      for (let i = 0; i < 6 && child === proc; i++) {
        await new Promise((resolve) => setTimeout(resolve, 2000))
        try {
          const result = await fetch('https://cloudflare-dns.com/dns-query?type=A&name=' + host, {
            headers: { accept: 'application/dns-json' },
            signal: AbortSignal.timeout(2000),
          })
          if ((await result.json()).Answer?.length) break
        } catch {
          break
        }
      }
      // Wait for the public hostname to resolve and reach this server before showing a code.
      while (child === proc && phase === 'starting') {
        try {
          const resp = await fetch(addr + '/api/status', {
            redirect: 'error',
            signal: AbortSignal.timeout(3500),
          })
          const state = await resp.json()
          if (child !== proc) return
          if (resp.ok && state.admin === false && state.authorized === false) return online(addr)
        } catch (e) {
          if (process.env.LC_DEBUG) console.log('Waiting for tunnel', e.cause?.code || e.message)
        }
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
    }
    function read(data) {
      if (child !== proc || phase !== 'starting') return
      output = (output + data).slice(-8192)
      const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)
      if (!checking && match && output.includes('Registered tunnel connection')) ready(match[0])
    }
    proc.stdout.on('data', read)
    proc.stderr.on('data', read)
    proc.on('error', () => {
      if (child === proc) shutdown('Could not start cloudflared. Check the installation.')
    })
    proc.on('exit', () => {
      if (child === proc) shutdown('The tunnel closed. Check your connection and try again.')
    })
    deadline = setTimeout(() => {
      if (attempt === 0) {
        shutdown()
        connect(1)
      } else shutdown('Cloudflare took too long to connect. Check your internet and try again.')
    }, 32000)
  }
  const reap = setInterval(() => {
    for (const [id, d] of devices) if (d.expires <= Date.now()) revoke(id)
    if (pairing?.expires <= Date.now()) pairing = null
    if (approval?.expires <= Date.now()) approval = null
  }, 15000)
  async function changeFolders(action, key) {
    if (phase !== 'off') fail(409, 'Stop sharing before changing folders.')
    if (folderBusy) fail(409, 'Finish the current folder change first.')
    folderBusy = true
    try {
      const next = [...lib.roots]
      if (action === 'add') {
        const { stdout } = await promisify(execFile)(
          '/usr/bin/python3',
          ['-I', path.join(here, 'choose-folder.py')],
          { timeout: 120000 },
        )
        if (!stdout) return
        const folder = await fs.realpath(stdout)
        if (next.some((r) => folder === r || folder.startsWith(r + '/') || r.startsWith(folder + '/')))
          fail(400, 'That folder is already included.')
        if (!['/mnt/', '/media/', '/run/media/', homedir() + '/'].some((prefix) => folder.startsWith(prefix)))
          fail(400, 'Choose a personal folder or mounted drive.')
        next.push(folder)
      } else {
        if (!Number.isInteger(key) || key < roots.length || key >= next.length)
          fail(400, 'Cannot remove the default library.')
        next.splice(key, 1)
      }
      const updated = await library(next).catch(() => fail(400, 'Choose a readable, non-private folder.'))
      if (phase !== 'off') fail(409, 'Stop sharing before changing folders.')
      store.forget()
      lib = updated
    } finally {
      folderBusy = false
    }
  }
  async function control(res) {
    const pair = pairing && pairing.expires > Date.now() ? pairing : null
    const link = pair ? origin + '/#pair=' + pair.token : ''
    let qr = ''
    if (link) {
      if (link === cachedQrLink && cachedQrData) {
        qr = cachedQrData
      } else {
        qr = await QRCode.toDataURL(link, {
          width: 460,
          margin: 3,
          errorCorrectionLevel: 'M',
          color: { dark: '#102e29' },
        })
        cachedQrLink = link
        cachedQrData = qr
      }
    }
    json(res, {
      phase,
      message,
      host: hostName,
      roots: lib.roots,
      defaultCount: roots.length,
      fixed: !!fixedOrigin,
      mode,
      login,
      setup,
      permission,
      detail,
      account,
      approval: currentApproval()
        ? {
            label: approval.label,
            key: approval.key,
            code: approval.code,
            expires: approval.expires,
            approved: approval.approved,
          }
        : null,
      resume,
      stable: durable(),
      privateAvailable: !!stateDir,
      address: phase === 'on' && mode !== 'app' ? origin : '',
      saved: phase === 'off' && !!store.load(),
      link,
      qr,
      expires: pair?.expires,
      devices: [...devices.values()].map(({ key, name, since, last, uploads, manage }) => ({
        key,
        name,
        since,
        last,
        uploads: uploads === true,
        manage: manage === true,
      })),
    })
  }
  function makeServer(admin) {
    return createServer({ requestTimeout: 4 * 60 * 60 * 1000 }, async (req, res) => {
      headers(res)
      try {
        const expected = admin ? adminOrigin : origin
        const expectedHost = admin ? adminHost : originHost
        if (!expected || req.headers.host !== expectedHost)
          fail(403, 'Sharing is off or this address has changed.')
        if (req.headers.origin && req.headers.origin !== expected) fail(403, 'Invalid origin.')
        if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers['sec-fetch-mode'] !== 'navigate')
          fail(403, 'Invalid request.')
        const { pathname: route, searchParams: params } = new URL(req.url, 'http://localhost')
        const post = req.method === 'POST'
        if (
          post
            ? (route === '/api/upload' || route === '/api/part'
                ? req.headers['content-type'] !== 'application/octet-stream'
                : !isJsonContentType(req.headers['content-type'])) || req.headers.origin !== expected
            : req.method !== 'GET' && req.method !== 'HEAD'
        )
          fail(400, 'Invalid request.')
        if (!route.startsWith('/api/')) {
          const file = route === '/' ? 'index.html' : route.slice(1)
          if (post || !/^[A-Za-z0-9_-][\w.-]*$/.test(file)) fail(404, 'Page not found.')
          const asset = loadStatic(file)
          res.setHeader('Content-Type', asset.type)
          res.setHeader('ETag', asset.etag)
          if (asset.immutable) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
          else res.setHeader('Cache-Control', 'private, no-cache')
          if (req.headers['if-none-match'] === asset.etag) {
            res.statusCode = 304
            res.end()
            return
          }
          const useGzip = asset.gz && /\bgzip\b/i.test(req.headers['accept-encoding'] || '')
          const payload = useGzip ? asset.gz : asset.raw
          if (useGzip) {
            res.setHeader('Content-Encoding', 'gzip')
            res.setHeader('Vary', 'Accept-Encoding')
          }
          res.setHeader('Content-Length', payload.length)
          if (req.method === 'HEAD') res.end()
          else res.end(payload)
          return
        }
        const privateMode = mode === 'private' || mode === 'app'
        const peer = !admin && privateMode ? req.headers['x-lc-device'] : ''
        if (!admin && privateMode && !peer) fail(403, 'Private connection required.')
        const deviceId = (token) => hash(JSON.stringify([peer, token]))
        const cookie = getCookie(req.headers.cookie, admin ? 'lc_owner' : '__Host-lc')
        if (!admin && privateMode && post && route === '/api/request') {
          const input = await body(req)
          if (phase !== 'on' || origin !== expected) fail(409, 'Sharing stopped.')
          if (typeof input?.claim !== 'string' || !/^[a-zA-Z0-9_-]{40,64}$/.test(input.claim))
            fail(400, 'Start a new request.')
          const id = deviceId(input.claim)
          if (input.cancel) {
            if (currentApproval() && timingSafeStrEqual(approval.id, id)) approval = null
            return json(res, { ok: true })
          }
          if (currentApproval() && !timingSafeStrEqual(approval.id, id)) {
            if (approval.peer === peer && !approval.approved) {
              // Same authenticated phone reloaded before approval; replace its own stale request.
              approval = null
            } else {
              fail(409, 'Another phone is waiting. Finish that request on your laptop first.')
            }
          }
          if (!approval)
            approval = {
              id,
              peer,
              label:
                typeof input.label === 'string'
                  ? input.label
                      .replace(/[\x00-\x1f\x7f]/g, '')
                      .trim()
                      .slice(0, 48)
                  : '',
              key: secret().slice(0, 16),
              code: String(randomInt(100000, 1000000)),
              expires: Date.now() + 180000,
              approved: false,
            }
          return json(res, { code: approval.code, expires: approval.expires })
        }
        if (post && route === '/api/pair') {
          const input = await body(req)
          if (admin) {
            if (!timingSafeStrEqual(input?.token, owner)) fail(403, 'Reopen Laptop Connect on this computer.')
            res.setHeader('Set-Cookie', 'lc_owner=' + owner + '; Path=/; HttpOnly; SameSite=Strict')
          } else {
            if (phase !== 'on' || origin !== expected) fail(409, 'Sharing stopped.')
            let phoneLabel = '',
              uploads = false
            if (mode === 'app' || (privateMode && input?.claim)) {
              if (
                !currentApproval() ||
                typeof input?.claim !== 'string' ||
                !timingSafeStrEqual(approval.id, deviceId(input.claim))
              )
                fail(403, 'Request declined or expired. Please try again.')
              if (!approval.approved) return json(res, { waiting: true })
              phoneLabel = approval.label
              uploads = approval.uploads === true
              approval = null
            } else if (
              !origin ||
              !pairing ||
              pairing.expires <= Date.now() ||
              !timingSafeStrEqual(input?.token, pairing.token)
            )
              fail(403, 'This code expired or was already used. Create a new code on your laptop.')
            pairing = null
            const token = secret(),
              now = Date.now()
            const name =
              mode === 'app'
                ? phoneLabel || 'Android app'
                : /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(req.headers['user-agent'])?.[0] ||
                  'Browser'
            let display = name
            for (let i = 2; [...devices.values()].some((d) => d.name === display); i++)
              display = name + ' (' + i + ')'
            devices.set(deviceId(token), {
              name: display,
              uploads,
              key: secret().slice(0, 16),
              since: now,
              last: now,
              expires: now + (durable() ? 30 : 7) * 86400000,
              streams: new Set(),
            })
            try {
              savePhones()
            } catch (e) {
              devices.delete(deviceId(token))
              throw e
            }
            res.setHeader(
              'Set-Cookie',
              '__Host-lc=' +
                token +
                '; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=' +
                (durable() ? 2592000 : 604800),
            )
          }
          return json(res, { ok: true })
        }
        const device = !admin && cookie ? devices.get(deviceId(cookie)) : undefined
        const authorized = admin ? timingSafeStrEqual(cookie, owner) : device?.expires > Date.now()
        const mayUpload = () =>
          !!(
            admin ||
            (privateMode &&
              phase === 'on' &&
              device?.uploads === true &&
              devices.get(deviceId(cookie)) === device &&
              device.expires > Date.now())
          )
        if (!admin && authorized && req.headers['x-lc-pair'] && req.headers['x-lc-pair'] !== device.key)
          fail(409, 'Pairing changed. Choose the destination again.')
        if (route === '/api/status')
          return json(res, {
            admin,
            ...(!admin && mode === 'private' ? { canRequest: true } : {}),
            authorized,
            ...(authorized && (privateMode || admin)
              ? { uploads: mayUpload(), ...(!admin ? { grant: device.key } : {}) }
              : {}),
            host: authorized ? hostName : '',
            places: authorized ? lib.places : [],
          })
        if (!authorized) fail(401, 'Pair this device again to continue.')
        if (admin && route === '/api/control') {
          if (post) {
            const { action, key, uploads } = await body(req)
            if (action === 'start') {
              if (phase === 'off' && !fixedOrigin) {
                const next = stateDir
                  ? key === 'quick'
                    ? 'quick'
                    : key === 'private'
                      ? 'private'
                      : 'app'
                  : 'quick'
                if (store.load() && next !== savedMode())
                  fail(409, 'Use the saved connection or forget your phones first.')
                mode = next
              }
              connect()
            } else if (action === 'stop') {
              const forget = phase === 'on' && mode !== 'quick'
              shutdown()
              if (forget) {
                resume = false
                store.forget()
              }
            } else if (action === 'forget' && phase === 'off') {
              store.forget()
              resume = false
            } else if (action === 'resume') await setResume(key === true)
            else if (action === 'allow' || action === 'deny') {
              if (!currentApproval() || !timingSafeStrEqual(key, approval.key))
                fail(409, 'That request expired. Ask the phone to reconnect.')
              if (action === 'allow') {
                approval.approved = true
                approval.uploads = uploads === true
              } else approval = null
            } else if ((action === 'uploads' || action === 'manage') && privateMode) {
              const phone = [...devices.values()].find((d) => d.key === key?.device)
              if (!phone || typeof key.enabled !== 'boolean') fail(400, 'Select a paired phone.')
              const before = phone[action]
              phone[action] = key.enabled
              try {
                savePhones()
              } catch (e) {
                phone[action] = before
                throw e
              }
              if (!phone[action])
                for (const stream of phone.streams) if (stream.req.method === 'POST') stream.destroy()
            } else if (action === 'renew' && mode !== 'app') issue()
            else if (action === 'cancel') pairing = null
            else if (action === 'add' || action === 'remove') await changeFolders(action, key)
            else if (action === 'revoke') {
              for (const [id, d] of devices) if (d.key === key) revoke(id)
            } else fail(400, 'Unknown action.')
          }
          return await control(res)
        }
        if (!admin) {
          if (post && route === '/api/logout') {
            revoke(deviceId(cookie))
            res.setHeader('Set-Cookie', '__Host-lc=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0')
            return json(res, { ok: true })
          }
          device.last = Date.now()
          device.streams.add(res)
          res.on('close', () => device.streams.delete(res))
        }
        const key = params.get('path'),
          action = route.slice(5)
        const live = () =>
          !res.destroyed &&
          (admin || (devices.get(deviceId(cookie)) === device && device.expires > Date.now() && privateMode))
        const edit = () => live() && (admin || device.manage === true)
        if ((admin || privateMode) && post && action === 'workspace') {
          const data = await body(req)
          if (!live()) fail(403, 'Sharing stopped.')
          const self = admin ? 'desktop' : device.key
          const peers = [...devices.values()]
            .filter((d) => d.expires > Date.now() && d.key !== self)
            .map(({ key, name, last }) => ({ key, name, last }))
          if (!admin) peers.unshift({ key: 'desktop', name: hostName, last: Date.now() })
          prune()
          if (data.op === 'send') {
            if (!peers.some((d) => d.key === data.to)) fail(404, 'Choose a paired device.')
            if (messages.length >= 100) fail(429, 'Inbox full. Dismiss some items first.')
            const msg = { id: secret(), sender: self, from: admin ? hostName : device.name, to: data.to }
            if (typeof data.path !== 'string' || Object.hasOwn(data, 'text')) fail(400, 'Choose a file.')
            msg.file = await lib.info(data.path)
            if (msg.file.dir) fail(400, 'Choose a file.')
            msg.expires = Date.now() + 86400000
            if (!live()) fail(403, 'Sharing stopped.')
            messages.push(msg)
            return json(res, { ok: true })
          }
          if (data.op === 'dismiss') messages = messages.filter((m) => m.to !== self || m.id !== data.id)
          if (data.op === 'duplicates') return json(res, await duplicates(lib, data.path, live))
          if (data.op === 'trashList') {
            permittedEdit()
            return json(res, await trashList(lib))
          }
          function permittedEdit() {
            if (!edit()) fail(403, 'Enable file management on the laptop.')
          }
          if (['rename', 'move', 'copy', 'trash', 'restore', 'purge'].includes(data.op)) {
            if (data.op === 'copy' ? !mayUpload() : !edit())
              fail(403, 'Enable file management on the laptop.')
            return json(
              res,
              await manage(lib, data, data.op === 'copy' ? () => live() && mayUpload() : edit, admin),
            )
          }
          const storage = await Promise.all(
            lib.roots.map(async (root, i) => {
              const stat = await fs.statfs(root).catch(() => null)
              return {
                ...lib.places[i],
                free: stat ? stat.bavail * stat.bsize : null,
                total: stat ? stat.blocks * stat.bsize : null,
              }
            }),
          )
          return json(res, {
            peers,
            storage,
            manage: edit(),
            uploads: mayUpload(),
            grant: self,
            host: hostName,
            inbox: messages.filter((m) => m.to === self),
          })
        }
        if (post && (action === 'upload' || action === 'mkdir' || action === 'part')) {
          if (!mayUpload()) fail(403, 'Enable uploads for this phone on the laptop.')
          if (activeUploads >= 4) fail(429, 'The laptop is busy. Try again shortly.')
          const onTimeout = () => req.destroy()
          req.setTimeout(120000, onTimeout)
          activeUploads++
          try {
            if (action === 'part')
              return json(
                res,
                await parts.part(
                  lib,
                  admin ? 'desktop' : device.key,
                  key,
                  params,
                  req,
                  () => live() && mayUpload(),
                ),
              )
            const name = action === 'mkdir' ? (await body(req))?.name : params.get('name')
            return json(
              res,
              await lib.add(key, name, action === 'upload' ? req : null, () => !res.destroyed && mayUpload()),
            )
          } finally {
            activeUploads--
            req.off('timeout', onTimeout)
            if (!req.destroyed) req.setTimeout(0)
          }
        }
        if (post && action === 'items') {
          const { paths } = await body(req)
          if (!Array.isArray(paths) || paths.length > 100) fail(400, 'Choose up to 100 items.')
          return json(
            res,
            (await Promise.all(paths.map((k) => lib.info(k).catch(() => null)))).filter(Boolean),
          )
        }
        if (post) fail(404, 'Not found.')
        if (action === 'list') {
          const abort = new AbortController()
          res.on('close', () => abort.abort())
          return json(
            res,
            await lib.list(
              key,
              params.has('hidden'),
              (params.get('q') || '').trim().toLowerCase(),
              abort.signal,
              params.get('filter'),
            ),
          )
        }
        if (['file', 'download', 'thumb', 'screen', 'playlist', 'segment'].includes(action))
          return await sendFile(lib, key, action, req, res)
        fail(404, 'Not found.')
      } catch (err) {
        if (res.headersSent || res.destroyed) return res.destroy()
        const status = err.status || { ENOENT: 404, EACCES: 403, ENOTDIR: 404, EPERM: 403 }[err.code] || 500
        res.statusCode = status
        json(res, {
          error: err.status
            ? err.message
            : status === 404
              ? 'Item no longer available.'
              : status === 403
                ? 'You do not have permission to open this.'
                : 'Unable to open this item.',
        })
      }
    })
  }
  if (store.load()?.resume) connect()
  return {
    url: adminOrigin + '/#owner=' + owner,
    upstream: 'http://' + upstream,
    close() {
      clearInterval(expireMessages)
      parts.close()
      clearInterval(reap)
      shutdown()
      client.close()
      desktop.close()
      desktop.closeAllConnections()
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await start({
    roots: process.env.LC_ROOTS ? process.env.LC_ROOTS.split(':').filter(Boolean) : undefined,
    adminPort: Number(process.env.LC_PORT || 42731),
    phonePort: Number(process.env.LC_PHONE_PORT || 42732),
    fixedOrigin: process.env.LC_ORIGIN,
    stateDir: path.join(homedir(), '.local', 'state', 'laptop-connect'),
    installed: !!process.env.LC_LAUNCH_FILE,
  })
  const launch = process.env.LC_LAUNCH_FILE
  if (launch) await fs.writeFile(launch, app.url, { mode: 0o600 })
  else console.log('Open privately on this laptop: ' + app.url)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close())
}
