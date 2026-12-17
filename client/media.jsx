import { PlayerControls, togglePlayback } from './player'
import React, { useEffect, useState, useRef } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Expand,
  Minimize2,
  RefreshCw,
  Download,
  Play,
  RotateCcw,
} from 'lucide-react'
import { src, kind, ext, IconBtn, bytes, storageKey } from './common'

function resumeTime(item) {
  try {
    return Number(JSON.parse(localStorage.getItem(storageKey('playback')) || '{}')[src(item)]) || 0
  } catch {
    return 0
  }
}
function save(item, seconds) {
  try {
    const history = JSON.parse(localStorage.getItem(storageKey('playback')) || '{}')
    delete history[src(item)]
    if (seconds >= 3) history[src(item)] = Math.floor(seconds)
    localStorage.setItem(
      storageKey('playback'),
      JSON.stringify(Object.fromEntries(Object.entries(history).slice(-80))),
    )
  } catch {}
}
function Movie({ item }) {
  const player = useRef()
  const [initialTime] = useState(() => resumeTime(item))
  const position = useRef(initialTime)
  const [transcode, setMode] = useState(!/^(mp4|m4v|webm|mov)$/.test(ext(item.name)))
  const [failed, fail] = useState(false),
    [waiting, wait] = useState(true),
    [retry, attempt] = useState(0)
  const [resume, setResume] = useState(position.current)
  const playing = useRef(false)
  useEffect(() => {
    const el = player.current
    let active = true,
      hls,
      saved = -1
    const mark = () => {
      if (!Number.isFinite(el.duration) || el.duration <= 1 || !el.readyState || el.seeking) return
      position.current = el.duration - el.currentTime < 2 ? 0 : el.currentTime
      if (Math.floor(el.currentTime) !== saved) {
        saved = Math.floor(el.currentTime)
        save(item, position.current)
      }
    }
    const ready = () => {
      if (position.current > 0 && position.current < el.duration - 2) el.currentTime = position.current
      wait(false)
      if (playing.current) el.play().catch(() => {})
    }
    function error() {
      if (!active) return
      if (!transcode) setMode(true)
      else {
        fail(true)
        wait(false)
      }
    }
    fail(false)
    wait(true)
    el.addEventListener('error', error)
    el.addEventListener('loadedmetadata', ready)
    el.addEventListener('timeupdate', mark)
    async function load() {
      if (!transcode) {
        el.src = src(item)
        return
      }
      const url = src(item, 'playlist')
      if (el.canPlayType('application/vnd.apple.mpegurl') && !window.MediaSource) {
        el.src = url
        return
      }
      const { default: Hls } = await import('hls.js')
      if (!active) return
      if (Hls.isSupported()) {
        hls = new Hls({
          maxBufferLength: 15,
          maxMaxBufferLength: 24,
          backBufferLength: 20,
          startPosition: position.current,
        })
        hls.on(Hls.Events.ERROR, (_, data) => {
          if (data.fatal) error()
        })
        hls.loadSource(url)
        hls.attachMedia(el)
      } else if (el.canPlayType('application/vnd.apple.mpegurl')) el.src = url
      else error()
    }
    load().catch(error)
    return () => {
      active = false
      el.removeEventListener('error', error)
      el.removeEventListener('loadedmetadata', ready)
      el.removeEventListener('timeupdate', mark)
      hls?.destroy()
      el.removeAttribute('src')
      el.load()
    }
  }, [transcode, retry])
  return (
    <div className="cinema">
      <div className="screen">
        <video
          ref={player}
          hidden={failed}
          poster={src(item, 'thumb')}
          onClick={() => togglePlayback(player.current)}
          playsInline
          preload="metadata"
          onPlay={() => setResume(0)}
        />
        {!failed && <PlayerControls player={player} item={item} />}
        {waiting && (
          <span className="buffer" role="status">
            Preparing {transcode ? '720p stream' : 'video'}…
          </span>
        )}
        {failed && (
          <div className="center">
            <b>Unable to play this video</b>
            <button className="light" onClick={() => attempt(retry + 1)}>
              <RefreshCw />
              Retry
            </button>
            <a download href={src(item, 'download')}>
              <Download size={18} />
              Download original
            </a>
          </div>
        )}
      </div>
      <div className="quality">
        <span>
          {resume > 0 ? (
            <button
              onClick={() => {
                position.current = 0
                save(item, 0)
                player.current.currentTime = 0
                setResume(0)
              }}
            >
              <RotateCcw size={16} />
              Start over
            </button>
          ) : (
            bytes(item.size)
          )}
        </span>
        <button
          className={!transcode ? 'chosen' : ''}
          onClick={() => {
            playing.current = !player.current.paused
            setMode(false)
          }}
        >
          Original
        </button>
        <button
          className={transcode ? 'chosen' : ''}
          onClick={() => {
            playing.current = !player.current.paused
            setMode(true)
          }}
        >
          720p stream
        </button>
      </div>
    </div>
  )
}
function Photo({ item, zoom, expand }) {
  const [source, change] = useState(
    (item.size > 1400000 && !['gif', 'webp'].includes(ext(item.name))) ||
      ['tiff', 'tif', 'heif', 'heic'].includes(ext(item.name))
      ? 'screen'
      : 'file',
  )
  const [failed, fail] = useState(false)
  if (failed)
    return (
      <div className="center">
        <b>Preview unavailable</b>
        <a className="primary" download href={src(item, 'download')}>
          Download original
        </a>
      </div>
    )
  return (
    <div className={'photo ' + (zoom ? 'zoom' : '')}>
      <img
        src={src(item, source)}
        alt={item.name}
        draggable="false"
        onError={() => (source === 'screen' ? change('file') : fail(true))}
        onClick={() => expand(!zoom)}
      />
    </div>
  )
}
export default function Gallery({ item, items, choose }) {
  const [zoom, expand] = useState(false)
  const index = items.findIndex((i) => i.path === item.path)
  const touch = useRef()
  const movie = kind(item) === 'video'
  function step(step) {
    if (items[index + step]) choose(items[index + step])
  }
  useEffect(() => {
    const keyboard = (e) => {
      if (movie || zoom || e.target.closest('input')) return
      if (e.key === 'ArrowRight') step(1)
      if (e.key === 'ArrowLeft') step(-1)
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [index, items, zoom, choose, movie])
  // Prefetch adjacent photos so gallery swipes render immediately.
  useEffect(() => {
    const preloads = []
    for (const delta of [1, -1]) {
      const neighbor = items[index + delta]
      if (!neighbor || kind(neighbor) !== 'image') continue
      const mode =
        (neighbor.size > 1400000 && !['gif', 'webp'].includes(ext(neighbor.name))) ||
        ['tiff', 'tif', 'heif', 'heic'].includes(ext(neighbor.name))
          ? 'screen'
          : 'file'
      const img = new Image()
      img.decoding = 'async'
      img.src = src(neighbor, mode)
      preloads.push(img)
    }
    return () => {
      preloads.length = 0
    }
  }, [index, items])
  return (
    <div
      className="gallery"
      onTouchStart={(e) => {
        touch.current =
          !zoom && e.touches.length === 1 && !e.target.closest('video,button,.movieControls')
            ? e.touches[0]
            : null
      }}
      onTouchEnd={(e) => {
        const p = touch.current
        touch.current = null
        if (!p || e.touches.length || window.visualViewport?.scale > 1) return
        const dx = e.changedTouches[0].clientX - p.clientX,
          dy = e.changedTouches[0].clientY - p.clientY
        if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 2) step(dx > 0 ? -1 : 1)
      }}
    >
      {movie ? <Movie key={src(item)} item={item} /> : <Photo item={item} zoom={zoom} expand={expand} />}
      <div className="slidebar">
        <IconBtn label="Previous media" disabled={index <= 0} onClick={() => step(-1)}>
          <ChevronLeft />
        </IconBtn>
        <div className="filmstrip">
          {items.slice(Math.max(index - 2, 0), index + 3).map((i) => (
            <button
              key={i.path}
              aria-label={'View ' + i.name}
              aria-current={i.path === item.path}
              onClick={() => choose(i)}
            >
              <img
                alt=""
                src={src(i, 'thumb')}
                onError={(e) => {
                  e.target.style.visibility = 'hidden'
                }}
              />
              {kind(i) === 'video' && <Play size={13} fill="white" />}
            </button>
          ))}
        </div>
        <IconBtn label="Next media" disabled={index >= items.length - 1} onClick={() => step(1)}>
          <ChevronRight />
        </IconBtn>
      </div>
      <div className="position">
        {index + 1} of {items.length}
        {!movie && (
          <button onClick={() => expand(!zoom)}>
            {zoom ? <Minimize2 size={15} /> : <Expand size={15} />}
            {zoom ? 'Fit' : 'Zoom'}
          </button>
        )}
      </div>
    </div>
  )
}
