import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { availableParallelism } from 'node:os'
import sharp from 'sharp'

// Processes receive only the already-open file. Disable playlist/network demuxers.
const source = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov,matroska,webm,avi,mp4,mpeg,mpegts,flv,asf,3gp,m4a,mj2',
  '-i',
  '/proc/self/fd/3',
]
export const chunkSeconds = 6

export function createByteLru(maxBytes = 48 * 1024 ** 2, maxItems = 1500) {
  const map = new Map()
  let used = 0
  function get(key) {
    const val = map.get(key)
    if (val === undefined) return undefined
    // Promote to most-recently-used in O(1).
    map.delete(key)
    map.set(key, val)
    return val
  }
  function set(key, data) {
    const len = data.length
    if (len > maxBytes) return false
    const existing = map.get(key)
    if (existing !== undefined) {
      used -= existing.length
      map.delete(key)
    }
    used += len
    map.set(key, data)
    while (used > maxBytes || map.size > maxItems) {
      const first = map.keys().next().value
      used -= map.get(first).length
      map.delete(first)
    }
    return true
  }
  return {
    get,
    set,
    has: (k) => map.has(k),
    get size() {
      return map.size
    },
    get used() {
      return used
    },
  }
}

export function createPool(limit, maxQueue = 160) {
  let active = 0
  const queue = new Set()
  function release() {
    active--
    while (queue.size > 0 && active < limit) {
      const next = queue.values().next().value
      queue.delete(next)
      if (next.cleanup) next.cleanup()
      if (!next.cancelled) {
        active++
        next.resolve()
        return
      }
    }
  }
  async function schedule(res, work) {
    if (res?.destroyed) throw new Error('Closed')
    if (active >= limit) {
      if (queue.size >= maxQueue) throw new Error('Queue full')
      await new Promise((resolve, reject) => {
        const waiter = { resolve, reject, cancelled: false, cleanup: null }
        const onClose = () => {
          waiter.cancelled = true
          if (queue.delete(waiter)) {
            reject(new Error('Closed'))
          }
        }
        if (res && typeof res.once === 'function') {
          res.once('close', onClose)
          waiter.cleanup = () => res.off?.('close', onClose)
        }
        queue.add(waiter)
      })
    } else {
      active++
    }
    try {
      if (res?.destroyed) throw new Error('Closed')
      return await work()
    } finally {
      release()
    }
  }
  return Object.assign(schedule, {
    get active() {
      return active
    },
    get queued() {
      return queue.size
    },
  })
}

export function parseSegmentPart(raw, durationSeconds, chunk = chunkSeconds) {
  if (typeof raw !== 'string' || !/^(?:0|[1-9]\d*)$/.test(raw)) return -1
  const segment = Number(raw)
  if (!Number.isSafeInteger(segment)) return -1
  const start = segment * chunk
  if (start < 0 || start >= durationSeconds) return -1
  return segment
}

function run(binary, args, handle, signal, limit) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Closed'))
    const proc = spawn(binary, ['-v', 'error', ...args], {
      stdio: ['ignore', 'pipe', 'ignore', handle.fd],
      timeout: 45000,
      killSignal: 'SIGKILL',
    })
    const chunks = []
    let bytes = 0
    let settled = false
    const cancel = () => proc.kill('SIGKILL')
    const cleanup = () => {
      signal?.removeEventListener('abort', cancel)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    proc.stdout.on('data', (buf) => {
      bytes += buf.length
      if (bytes > limit) cancel()
      else chunks.push(buf)
    })
    proc.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0 || !bytes || bytes > limit) reject(new Error('Cannot decode media'))
      else resolve(Buffer.concat(chunks))
    })
  })
}

// Reserve capacity for playback while the user scrolls through a gallery.
const posters = createPool(Math.min(4, Math.max(2, availableParallelism())), 160)
const playback = createPool(2, 160)
const cache = createByteLru(64 * 1024 ** 2, 2000)
export function createSingleflight() {
  const inflight = new Map()
  // Coalesce concurrent requests for the same derived asset; cancel underlying work only if all callers disconnect.
  function runFlight(key, res, fn) {
    if (res?.destroyed) return Promise.reject(new Error('Closed'))
    let entry = inflight.get(key)
    if (!entry) {
      const abort = new AbortController()
      const groupRes = {
        get destroyed() {
          return abort.signal.aborted
        },
        once(ev, cb) {
          if (ev === 'close') abort.signal.addEventListener('abort', cb, { once: true })
        },
        off(ev, cb) {
          if (ev === 'close') abort.signal.removeEventListener('abort', cb)
        },
      }
      entry = { waiters: 0, abort, promise: null }
      entry.promise = Promise.resolve()
        .then(() => fn(abort.signal, groupRes))
        .finally(() => {
          if (inflight.get(key) === entry) inflight.delete(key)
        })
      inflight.set(key, entry)
    }
    entry.waiters++
    let detached = false
    const detach = () => {
      if (detached) return
      detached = true
      entry.waiters--
      if (entry.waiters === 0) entry.abort.abort()
    }
    res?.once?.('close', detach)
    return entry.promise.finally(() => {
      res?.off?.('close', detach)
      if (!detached) {
        detached = true
        entry.waiters--
      }
    })
  }
  return Object.assign(runFlight, {
    get size() {
      return inflight.size
    },
  })
}
const singleflight = createSingleflight()

async function duration(handle, res, key) {
  let raw = cache.get(key)
  if (!raw) {
    raw = await singleflight(key, res, (signal, groupRes) =>
      playback(groupRes, () =>
        run(
          'ffprobe',
          ['-show_entries', 'format=duration', '-of', 'csv=p=0', ...source],
          handle,
          signal,
          1024,
        ),
      ),
    )
    cache.set(key, raw)
  }
  const value = Number(raw.toString().trim())
  if (!(value > 0 && value <= 86400)) throw Error('Unknown duration')
  return value
}

export async function mediaResponse(action, info, type, req, res) {
  const { handle, stat } = info
  const id = [stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs, stat.size].join('-')
  const video = type.startsWith('video/')
  const image = type.startsWith('image/')
  const url = new URL(req.url, 'http://localhost')
  const rawPart = url.searchParams.get('part')
  // Integer tenths of a second keep cache keys stable across clients.
  const frame = action === 'frame' ? url.searchParams.get('at') : null
  if (action === 'frame' && (!video || !/^(0|[1-9]\d{0,5})$/.test(frame) || Number(frame) >= 864000))
    throw Error()
  const reqPath = action === 'playlist' ? url.searchParams.get('path') || '' : ''
  const pathHash = action === 'playlist' ? createHash('sha256').update(reqPath).digest('hex').slice(0, 16) : ''
  const key =
    action +
    ':' +
    id +
    (action === 'segment'
      ? ':' + rawPart
      : action === 'playlist'
        ? ':' + pathHash
        : frame !== null
          ? ':' + frame
          : '')
  const etag = '"' + key + '"'

  function send(data, mime) {
    if (res.destroyed) return
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'private, no-cache')
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304)
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': data.length })
    if (req.method === 'HEAD') res.end()
    else res.end(data)
  }

  if (action === 'thumb' || action === 'screen' || action === 'frame') {
    if ((!image && !video) || (action === 'screen' && !image)) throw Error()
    if (req.headers['if-none-match'] === etag) {
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache')
      res.writeHead(304)
      res.end()
      return
    }
    const screen = action === 'screen'
    let data = cache.get(key)
    if (!data) {
      data = await singleflight(key, res, (signal, groupRes) =>
        posters(groupRes, async () => {
          if (video)
            return run(
              'ffmpeg',
              [
                '-nostdin',
                '-threads',
                '2',
                ...(frame !== null ? ['-noaccurate_seek', '-ss', String(Number(frame) / 10)] : []),
                ...source,
                '-map',
                '0:v:0',
                '-an',
                '-frames:v',
                '1',
                '-vf',
                frame === null
                  ? 'scale=360:240:force_original_aspect_ratio=decrease'
                  : 'scale=256:144:force_original_aspect_ratio=decrease',
                '-c:v',
                'libwebp',
                '-f',
                'image2pipe',
                'pipe:1',
              ],
              handle,
              signal,
              1024 ** 2,
            )
          if (stat.size > 96 * 1024 ** 2) throw Error()
          return sharp('/proc/self/fd/' + handle.fd, { limitInputPixels: 96000000 })
            .rotate()
            .resize(screen ? 1800 : 360, screen ? 1800 : 280, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: screen ? 88 : 76, effort: screen ? 2 : 1 })
            .toBuffer()
        }),
      )
      if (!data) return
      cache.set(key, data)
    }
    return send(data, 'image/webp')
  }

  if (!video) throw Error()
  if (action === 'playlist') {
    if (req.headers['if-none-match'] === etag) {
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache')
      res.writeHead(304)
      res.end()
      return
    }
    const seconds = await duration(handle, res, 'length:' + id)
    let buf = cache.get(key)
    if (!buf) {
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXT-X-PLAYLIST-TYPE:VOD',
        '#EXT-X-TARGETDURATION:' + chunkSeconds,
        '#EXT-X-MEDIA-SEQUENCE:0',
        '#EXT-X-INDEPENDENT-SEGMENTS',
      ]
      const params = new URLSearchParams({
        path: reqPath,
        v: String(Math.floor(stat.mtimeMs)),
      })
      for (let start = 0; start < seconds; start += chunkSeconds) {
        lines.push(
          '#EXTINF:' + Math.min(chunkSeconds, seconds - start).toFixed(3) + ',',
          '/api/segment?' + params + '&part=' + start / chunkSeconds,
        )
      }
      lines.push('#EXT-X-ENDLIST', '')
      buf = Buffer.from(lines.join('\n'))
      cache.set(key, buf)
    }
    return send(buf, 'application/vnd.apple.mpegurl')
  }
  const seconds = await duration(handle, res, 'length:' + id)

  const segment = parseSegmentPart(rawPart, seconds, chunkSeconds)
  if (segment < 0) throw Error()
  const segKey = 'segment:' + id + ':' + segment
  if (req.headers['if-none-match'] === etag) {
    res.setHeader('ETag', etag)
    res.setHeader('Cache-Control', 'private, no-cache')
    res.writeHead(304)
    res.end()
    return
  }
  let data = cache.get(segKey)
  if (!data) {
    const start = segment * chunkSeconds
    data = await singleflight(segKey, res, (signal, groupRes) =>
      playback(groupRes, () =>
        run(
          'ffmpeg',
          [
            '-nostdin',
            '-threads',
            '2',
            '-ss',
            String(start),
            ...source,
            '-t',
            String(chunkSeconds),
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-sn',
            '-dn',
            '-vf',
            'scale=w=min(1280\\,iw):h=min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30',
            '-c:v',
            'libx264',
            '-threads',
            '3',
            '-preset',
            'superfast',
            '-pix_fmt',
            'yuv420p',
            '-crf',
            '23',
            '-maxrate',
            '2800k',
            '-bufsize',
            '4000k',
            '-c:a',
            'aac',
            '-ac',
            '2',
            '-ar',
            '48000',
            '-b:a',
            '128k',
            '-output_ts_offset',
            String(start),
            '-muxdelay',
            '0',
            '-f',
            'mpegts',
            'pipe:1',
          ],
          handle,
          signal,
          8 * 1024 ** 2,
        ),
      ),
    )
    if (!data) return
    cache.set(segKey, data)
  }
  return send(data, 'video/mp2t')
}
