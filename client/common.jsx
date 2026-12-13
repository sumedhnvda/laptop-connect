import React from 'react'
import {
  File,
  FileText,
  FileCode2,
  FileSpreadsheet,
  FileArchive,
  Image,
  Film,
  Music,
  Presentation,
  Folder,
  Star,
  HardDrive,
  BookOpen,
  LoaderCircle,
} from 'lucide-react'

export function storageKey(key) {
  const id = navigator.userAgent.includes('LaptopConnectAndroid/') && localStorage.getItem('lc.laptop')
  return id ? 'lc.' + id + '.' + key : 'lc.' + key
}

export async function api(route, data, signal, headers = {}) {
  const r = await fetch('/api/' + route, {
    signal,
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(data),
        }
      : {}),
  })
  if (r.status === 401) window.dispatchEvent(new Event('unpaired'))
  const value = await r.json().catch(() => null)
  if (!r.ok || !value) throw Error(value?.error || 'Laptop unavailable. Make sure it is awake and sharing.')
  return value
}
export function bytes(n) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < 4) {
    n /= 1024
    i++
  }
  return Number(n.toFixed(i && n < 100 ? 1 : 0)) + ' ' + u[i]
}
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const sameYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const otherYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
let dayStamp = 0,
  dayStart = 0,
  dayEnd = 0,
  currentYear = 0
function refreshDayBounds() {
  const now = Date.now()
  if (now - dayStamp < 30000 && now >= dayStart && now < dayEnd) return
  dayStamp = now
  const d = new Date(now)
  currentYear = d.getFullYear()
  dayStart = new Date(currentYear, d.getMonth(), d.getDate()).getTime()
  dayEnd = dayStart + 86400000
}
export function date(t) {
  if (!t) return ''
  refreshDayBounds()
  const d = new Date(t)
  if (t >= dayStart && t < dayEnd) return timeFmt.format(d)
  return (d.getFullYear() === currentYear ? sameYearFmt : otherYearFmt).format(d)
}
export const src = (item, mode = 'file') =>
  '/api/' + mode + '?path=' + encodeURIComponent(item.path) + '&v=' + item.time
export function ext(name) {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : ''
}
const icons = {
  folder: Folder,
  pdf: FileText,
  image: Image,
  video: Film,
  audio: Music,
  table: FileSpreadsheet,
  code: FileCode2,
  archive: FileArchive,
  doc: FileText,
  book: BookOpen,
  slides: Presentation,
  other: File,
  root: HardDrive,
}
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
for (const [k, list] of Object.entries(formats)) {
  for (const e of list.split(' ')) extKind.set(e, k)
}
export function kind(item) {
  if (item.dir) return item.path.includes('/') ? 'folder' : 'root'
  return extKind.get(ext(item.name)) || 'other'
}
export function Glyph({ item }) {
  const k = kind(item),
    Icon = icons[k]
  const [bad, setBad] = React.useState(false)
  React.useEffect(() => {
    setBad(false)
  }, [item.path, item.time])
  return (
    <span className={'glyph ' + k}>
      {(k === 'video' || k === 'image') && !bad ? (
        <img alt="" loading="lazy" src={src(item, 'thumb')} onError={() => setBad(true)} />
      ) : (
        <Icon size={23} strokeWidth={1.8} />
      )}
    </span>
  )
}
export function IconBtn({ label, children, ...props }) {
  return (
    <button type="button" className="icon" title={label} aria-label={label} {...props}>
      {children}
    </button>
  )
}
export function Favorite({ active, click }) {
  return (
    <IconBtn label={active ? 'Remove from starred' : 'Add to starred'} onClick={click}>
      <Star size={20} color={active ? '#d89821' : undefined} fill={active ? '#f3be49' : 'none'} />
    </IconBtn>
  )
}
export function Brand() {
  return (
    <div className="brand">
      <img src="/mark.svg" alt="" />
      Laptop Connect
    </div>
  )
}
export function Loading() {
  return (
    <div className="center" role="status">
      <LoaderCircle className="spin" size={26} />
      Loading…
    </div>
  )
}
