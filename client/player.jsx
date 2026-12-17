import React, { useState, useEffect, useRef } from 'react'
import { Play, Pause, Maximize, Minimize, Volume2, VolumeX, RotateCcw, RotateCw } from 'lucide-react'
import { IconBtn, src } from './common'

export function togglePlayback(video) {
  if (video.paused) video.play().catch(() => {})
  else video.pause()
}
function clock(time) {
  const n = Math.max(0, Math.floor(time || 0))
  const pad = (x) => String(x).padStart(2, '0')
  return (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + pad(Math.floor(n / 60) % 60) + ':' + pad(n % 60)
}
// One outstanding request at a time. While it runs we keep only the latest position.
function useFrame(item, at) {
  const [picture, set] = useState(null)
  const latest = useRef(null),
    pump = useRef()
  useEffect(() => {
    const cache = new Map()
    let live = true,
      busy = false,
      timer,
      controller
    const run = async () => {
      timer = null
      const tick = latest.current
      if (!live || busy || tick === null) return
      if (cache.has(tick)) {
        set(cache.get(tick))
        return
      }
      busy = true
      controller = new AbortController()
      const deadline = setTimeout(() => controller.abort(), 6000)
      try {
        const r = await fetch(src(item, 'frame') + '&at=' + tick, { signal: controller.signal })
        if (!r.ok) throw Error()
        const blob = await r.blob()
        if (!live) return
        const url = URL.createObjectURL(blob)
        cache.set(tick, url)
        if (cache.size > 32) {
          const oldest = cache.keys().next().value
          URL.revokeObjectURL(cache.get(oldest))
          cache.delete(oldest)
        }
        if (latest.current !== null) set(cache.get(latest.current) || url)
      } catch {
        if (live) set(null)
      } finally {
        clearTimeout(deadline)
        busy = false
        if (live && latest.current !== null && latest.current !== tick) timer = setTimeout(run, 55)
      }
    }
    pump.current = () => {
      if (latest.current === null) {
        clearTimeout(timer)
        timer = null
        set(null)
        controller?.abort()
        return
      }
      if (cache.has(latest.current)) set(cache.get(latest.current))
      else if (!busy && !timer) timer = setTimeout(run, 45)
    }
    return () => {
      live = false
      clearTimeout(timer)
      controller?.abort()
      cache.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [item.path, item.time])
  useEffect(() => {
    latest.current = at
    pump.current()
  }, [at, item.path, item.time])
  return picture
}
export function PlayerControls({ player, item }) {
  const [state, set] = useState({ time: 0, duration: 0, paused: true })
  const [point, preview] = useState(null)
  const [drag, dragging] = useState(false)
  const [full, fullscreen] = useState(false)
  const [visible, show] = useState(true)
  const pointer = useRef(null)
  const { duration, time, paused, muted } = state
  const frame = useFrame(
    item,
    point === null ? null : Math.floor(Math.min(point, Math.max(0, duration - 0.15)) * 10),
  )
  const seek = (t) => {
    if (duration) player.current.currentTime = Math.min(duration, Math.max(0, t))
  }
  useEffect(() => {
    const video = player.current,
      box = video.parentElement
    function sync() {
      set({
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        time: video.currentTime,
        paused: video.paused,
        muted: video.muted,
      })
    }
    const update = () => fullscreen(document.fullscreenElement === box)
    const events = [
      'timeupdate',
      'loadedmetadata',
      'durationchange',
      'play',
      'pause',
      'volumechange',
      'emptied',
      'seeked',
    ]
    events.forEach((ev) => video.addEventListener(ev, sync))
    sync()
    let timer
    const wake = () => {
      show(true)
      clearTimeout(timer)
      timer = setTimeout(() => {
        show(false)
        if (pointer.current === null) preview(null)
      }, 3200)
    }
    const keys = (e) => {
      if (e.target.closest('input,button')) return
      if (e.key === ' ') {
        e.preventDefault()
        togglePlayback(video)
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft')
        video.currentTime = Math.max(0, video.currentTime + (e.key === 'ArrowLeft' ? -10 : 10))
      wake()
    }
    const tap = () => wake()
    box.addEventListener('pointermove', wake)
    box.addEventListener('pointerdown', tap, true)
    box.addEventListener('play', wake, true)
    window.addEventListener('keydown', keys)
    document.addEventListener('fullscreenchange', update)
    wake()
    return () => {
      clearTimeout(timer)
      events.forEach((ev) => video.removeEventListener(ev, sync))
      box.removeEventListener('pointermove', wake)
      box.removeEventListener('pointerdown', tap, true)
      box.removeEventListener('play', wake, true)
      window.removeEventListener('keydown', keys)
      document.removeEventListener('fullscreenchange', update)
    }
  }, [])
  const locate = (e) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return duration * Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  }
  const value = drag && point !== null ? point : time
  const pct = (t) => Math.max(0, Math.min(100, (100 * (t || 0)) / (duration || 1))) + '%'
  function cancel() {
    pointer.current = null
    dragging(false)
    preview(null)
  }
  return (
    <div className={'movieControls' + (visible || paused || drag || point !== null ? '' : ' resting')}>
      <div className="seekRail" style={{ '--played': pct(value) }}>
        {point !== null && (
          <div className="seekTip" style={{ left: 'clamp(78px,' + pct(point) + ',100% - 78px)' }}>
            {frame && <img src={frame} alt="Video frame preview" />}
            <span>{clock(point)}</span>
          </div>
        )}
        <input
          aria-label="Seek video"
          aria-valuetext={clock(value) + ' of ' + clock(duration)}
          type="range"
          min="0"
          max={duration || 1}
          step="any"
          disabled={!duration}
          value={value}
          onPointerDown={(e) => {
            if (pointer.current !== null) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            pointer.current = e.pointerId
            dragging(true)
            preview(locate(e))
          }}
          onPointerMove={(e) => {
            if (pointer.current === e.pointerId || (pointer.current === null && e.pointerType === 'mouse'))
              preview(locate(e))
          }}
          onPointerLeave={() => {
            if (pointer.current === null) preview(null)
          }}
          onPointerUp={(e) => {
            if (e.pointerId === pointer.current) {
              seek(locate(e))
              cancel()
            }
          }}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onChange={(e) => {
            if (pointer.current === null) seek(Number(e.target.value))
          }}
        />
      </div>
      <div className="transport">
        <IconBtn label={paused ? 'Play' : 'Pause'} onClick={() => togglePlayback(player.current)}>
          {paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
        </IconBtn>
        <IconBtn label="Back 10 seconds" onClick={() => seek(time - 10)}>
          <RotateCcw />
        </IconBtn>
        <IconBtn label="Forward 10 seconds" onClick={() => seek(time + 10)}>
          <RotateCw />
        </IconBtn>
        <span>
          {clock(value)} <i>/</i> {clock(duration)}
        </span>
        <IconBtn
          label={muted ? 'Unmute' : 'Mute'}
          onClick={() => {
            player.current.muted = !muted
          }}
        >
          {muted ? <VolumeX /> : <Volume2 />}
        </IconBtn>
        {(document.fullscreenEnabled || player.current?.webkitEnterFullscreen) && (
          <IconBtn
            label={full ? 'Exit fullscreen' : 'Fullscreen'}
            onClick={async () => {
              try {
                if (full) await document.exitFullscreen()
                else if (document.fullscreenEnabled) await player.current.parentElement.requestFullscreen()
                else player.current.webkitEnterFullscreen()
              } catch {}
            }}
          >
            {full ? <Minimize /> : <Maximize />}
          </IconBtn>
        )}
      </div>
    </div>
  )
}
