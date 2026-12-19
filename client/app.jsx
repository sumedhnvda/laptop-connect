import React, { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Laptop,
  Bell,
  Search,
  Clock3,
  Star,
  FolderOpen,
  ArrowLeft,
  ChevronRight,
  Ellipsis,
  X,
  ArrowDownToLine,
  ArrowUpDown,
  ArrowUp,
  List,
  LayoutGrid,
  HardDrive,
  Monitor,
  Images,
  FileText,
  BriefcaseBusiness,
  Film,
  Music,
  Check,
  RefreshCw,
  FolderSearch,
  LogOut,
  Eye,
  EyeOff,
  PlusSquare,
  Settings2,
  Download,
  House,
  CircleAlert,
} from 'lucide-react'
import { Brand, api, Loading, IconBtn, Glyph, kind, bytes, date, src, storageKey } from './common'
import { Gate, Console } from './connect'
import './style.css'
import './desktop.css'
import { Phone } from './phone'
import { QuickTools, Workspace } from './workspace'
import { UploadFlow } from './transfers'
const android = navigator.userAgent.includes('LaptopConnectAndroid/')
const Viewer = lazy(() => import('./viewer'))
const params = new URLSearchParams(location.hash.slice(1))
history.replaceState(null, '', '/')
let installPrompt
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  installPrompt = e
})
function App() {
  const [status, set] = useState(),
    [error, warn] = useState('')
  async function init(token) {
    let err = ''
    try {
      if (token)
        await api('pair', { token }).catch((e) => {
          err = e.message
        })
      const state = await api('status')
      set(state)
      warn(err)
      if (!state.admin && 'serviceWorker' in navigator)
        navigator.serviceWorker.register('/sw.js').catch(() => {})
    } catch {
      warn('Cannot reach your laptop. Check your connection and retry.')
    }
  }
  useEffect(() => {
    init(params.get('pair') || params.get('owner'))
    const unpair = () => set((s) => ({ ...s, authorized: false }))
    window.addEventListener('unpaired', unpair)
    return () => window.removeEventListener('unpaired', unpair)
  }, [])
  if (!status && !error) return <Loading />
  if (!status)
    return (
      <div className="center">
        <p>{error}</p>
        <button className="light" onClick={() => init(params.get('pair') || params.get('owner'))}>
          Retry
        </button>
      </div>
    )
  if (!status.authorized && status.canRequest) return <Phone Browser={Browser} web />
  if (!status.authorized)
    return (
      <Gate
        admin={status.admin}
        error={error}
        pair={(link) => {
          try {
            const u = new URL(link)
            const token = new URLSearchParams(u.hash.slice(1)).get('pair')
            if (u.origin !== location.origin || !token) throw Error()
            init(token)
          } catch {
            warn('Open the new link from your laptop directly in your browser.')
          }
        }}
      />
    )
  if (status.admin) return <Console />
  return <Browser status={status} />
}
const shortcuts = {
  Work: BriefcaseBusiness,
  Downloads: ArrowDownToLine,
  Documents: FileText,
  Pictures: Images,
  Desktop: Monitor,
  Videos: Film,
  Music: Music,
}
const pages = [
  ['Browse', FolderOpen],
  ['Media', Images],
  ['Recent', Clock3],
  ['Starred', Star],
]
const initial = { path: '0', page: 'Browse', input: '', file: null }
function saved(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(storageKey(key))) ?? fallback
  } catch {
    return fallback
  }
}
function useSaved(key, init) {
  const [state, set] = useState(() => saved(key, init))
  useEffect(() => {
    try {
      localStorage.setItem(storageKey(key), JSON.stringify(state))
    } catch {}
  }, [state])
  return [state, set]
}
function parent(k) {
  return k.split('/').slice(0, -1).join('/') || '0'
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
function naturalKey(s) {
  let out = ''
  const n = s.length
  let i = 0
  while (i < n) {
    let c = s.charCodeAt(i)
    if (c >= 128) return null
    if (c >= 48 && c <= 57) {
      let z = i
      while (z < n && s.charCodeAt(z) === 48) z++
      let e = z
      while (e < n && s.charCodeAt(e) >= 48 && s.charCodeAt(e) <= 57) e++
      const digits = e === z ? '0' : s.slice(z, e)
      if (digits.length > 90) return null
      out += '\x01' + String.fromCharCode(32 + digits.length) + digits
      i = e
      continue
    }
    if (c >= 65 && c <= 90) c += 32
    out += String.fromCharCode(c)
    i++
  }
  return out
}
function sortItems(list, by) {
  const n = list.length
  if (n <= 1) return list
  const keyed = new Array(n)
  let allAscii = true
  for (let i = 0; i < n; i++) {
    const item = list[i]
    const k = allAscii ? naturalKey(item.name) : null
    if (k === null) allAscii = false
    keyed[i] = { item, k }
  }
  if (!allAscii) {
    return [...list].sort(
      (a, b) =>
        Number(b.dir) - Number(a.dir) ||
        (by === 'Modified' ? b.time - a.time : by === 'Size' ? b.size - a.size : 0) ||
        collator.compare(a.name, b.name),
    )
  }
  keyed.sort(
    (a, b) =>
      Number(b.item.dir) - Number(a.item.dir) ||
      (by === 'Modified' ? b.item.time - a.item.time : by === 'Size' ? b.item.size - a.item.size : 0) ||
      (a.k < b.k ? -1 : a.k > b.k ? 1 : 0),
  )
  const out = new Array(n)
  for (let i = 0; i < n; i++) out[i] = keyed[i].item
  return out
}
function Sheet({ title, close, children }) {
  const ref = useRef()
  useEffect(() => {
    const el = ref.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="sheet">
        <header>
          <h2>{title}</h2>
          <IconBtn label="Close" onClick={close}>
            <X />
          </IconBtn>
        </header>
        {children}
      </div>
    </dialog>
  )
}
const FileRow = React.memo(function FileRow({ item, grid, subtitle, starred, onOpen, onMenu, onPrefetch }) {
  return (
    <div className="row">
      <button
        className="entry"
        onClick={() => onOpen(item)}
        onPointerDown={item.dir ? () => onPrefetch(item.path) : undefined}
        title={item.name}
      >
        <Glyph item={item} />
        {grid && kind(item) === 'video' && (
          <span className="movieTag">
            <Film size={13} />
            Video
          </span>
        )}
        <div>
          <b>{item.name}</b>
          <small>{subtitle}</small>
        </div>
        {starred && <Star size={15} fill="#f4bd48" color="#d69825" />}
        <span className="date">{date(item.time)}</span>
        <span className="size">{item.dir ? '—' : bytes(item.size)}</span>
      </button>
      <IconBtn label={'Options for ' + item.name} onClick={() => onMenu(item)}>
        <Ellipsis size={21} />
      </IconBtn>
    </div>
  )
})

function Browser({ status, changeLaptop, choose }) {
  const [work, tool] = useState(null)
  function launch(initial, item) {
    show(null)
    tool({ initial, item })
  }
  const folderCache = useRef(new Map())
  const prefetching = useRef(new Set())
  const lastSearch = useRef(null)
  const refresh = () => {
    mediaCache.current = null
    lastSearch.current = null
    folderCache.current.clear()
    reload((t) => t + 1)
  }
  const [permission, permit] = useState(status.uploads)
  const scope = status.device?.id

  const { places, host } = status
  const [route, setRoute] = useState(initial),
    { path, page, input, file } = route
  const [rawItems, setItems] = useState(null),
    [problem, warn] = useState(''),
    [partial, cut] = useState(false)
  const [sheet, show] = useState(null),
    [tick, reload] = useState(0),
    [limit, more] = useState(100),
    [offline, disconnected] = useState(false)
  const mediaCache = useRef(null)
  const media = page === 'Media'
  const gallery = useRef([])
  const disconnectedOnce = useRef(false)
  const [filter, changeFilter] = useState('media')
  const [mediaGrid, changeMediaLayout] = useSaved('mediaGrid', true)
  const [listGrid, changeLayout] = useSaved('grid', false)
  const grid = media ? mediaGrid : listGrid,
    layout = media ? changeMediaLayout : changeLayout
  const [mediaSort, changeOrder] = useSaved('mediaSort', 'Modified')
  const [listSort, listOrder] = useSaved('order', 'Name')
  const by = media ? mediaSort : listSort,
    order = media ? changeOrder : listOrder,
    [hidden, hide] = useSaved('hidden', false)
  const [stars, favorites] = useSaved('starred', []),
    [recent, remember] = useSaved('recent', [])
  const starSet = useMemo(() => new Set(stars), [stars])
  const items = useMemo(() => {
    if (!rawItems) return null
    if (!(page === 'Browse' || page === 'Media' || page === 'Starred')) return rawItems
    return sortItems(rawItems, by)
  }, [rawItems, page, by])
  const search = useRef(),
    crumbs = useRef(),
    sentinel = useRef()
  const browse = page === 'Browse',
    home = browse && path === '0'
  const query = input.trim(),
    collection = browse || media ? '' : (page === 'Recent' ? recent : stars).join('\0')
  const title = home
    ? places[0]?.name || 'Home'
    : browse
      ? path.includes('/')
        ? path.split('/').at(-1)
        : places[path].name
      : page
  const crumbsFor = (k) => k.split('/').map((n, i) => (i ? n : places[n]?.name || 'Home'))
  const [installHelp, help] = useState(false)
  const star = (item) =>
    favorites(
      stars.includes(item.path) ? stars.filter((s) => s !== item.path) : [item.path, ...stars].slice(0, 100),
    )
  function go(next, replace = false) {
    const state = { ...initial, ...next, scope }
    history[replace ? 'replaceState' : 'pushState'](state, '', '/')
    setRoute(state)
    show(null)
    if (!state.file && !replace) window.scrollTo(0, 0)
  }
  function open(item) {
    if (item.dir) go({ path: item.path })
    else {
      if (!file) gallery.current = (items || []).filter((i) => ['image', 'video'].includes(kind(i)))
      remember([item.path, ...recent.filter((s) => s !== item.path)].slice(0, 60))
      go({ ...route, file: item }, !!file)
    }
  }
  const openRef = useRef(open)
  openRef.current = open
  const onOpenRow = useCallback((it) => openRef.current(it), [])
  const onMenuRow = useCallback((it) => show(it), [])
  const prefetchFolder = useCallback(
    (dirPath) => {
      const folderKey = `${hidden ? 1 : 0}:${dirPath}`
      const existing = folderCache.current.get(folderKey)
      if ((existing && existing.until > Date.now()) || prefetching.current.has(folderKey)) return
      prefetching.current.add(folderKey)
      const p = new URLSearchParams({ path: dirPath })
      if (hidden) p.set('hidden', '1')
      api('list?' + p)
        .then(({ results }) => {
          const fc = folderCache.current
          fc.delete(folderKey)
          fc.set(folderKey, { results, until: Date.now() + 30000 })
          if (fc.size > 64) fc.delete(fc.keys().next().value)
        })
        .catch(() => {})
        .finally(() => prefetching.current.delete(folderKey))
    },
    [hidden],
  )
  useEffect(() => {
    function queued() {
      launch('jobs')
    }
    window.addEventListener('lc-queued', queued)
    history.replaceState({ ...initial, scope }, '', '/')
    if (status.firstItem) open(status.firstItem)
    const pop = (e) => {
      show(null)
      setRoute(e.state?.page && e.state.scope === scope ? e.state : initial)
    }
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener('popstate', pop)
      window.removeEventListener('lc-queued', queued)
    }
  }, [])
  useEffect(() => {
    let live = true
    async function check() {
      if (document.hidden) return
      try {
        const s = await api('status', null, AbortSignal.timeout(8000))
        if (!live) return
        permit(s.uploads)
        if (!s.authorized) window.dispatchEvent(new Event('unpaired'))
        if (disconnectedOnce.current) reload((t) => t + 1)
        disconnectedOnce.current = false
        disconnected(false)
      } catch {
        disconnectedOnce.current = true
        disconnected(true)
      }
    }
    const id = setInterval(check, 20000)
    window.addEventListener('lc-resume', check)
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      live = false
      clearInterval(id)
      window.removeEventListener('lc-resume', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const folderKey = browse && !query ? `${hidden ? 1 : 0}:${path}` : ''
    const searchScope = `${page}:${path}:${hidden ? 1 : 0}:${filter}:${tick}`
    const qLow = query.toLowerCase()
    const prev = lastSearch.current
    if (
      (browse || media) &&
      qLow &&
      prev &&
      prev.scope === searchScope &&
      !prev.partial &&
      prev.until > Date.now() &&
      prev.query &&
      qLow.includes(prev.query)
    ) {
      setItems(prev.results.filter((it) => it.name.toLowerCase().includes(qLow)))
      cut(false)
      more(100)
      warn('')
      return () => controller.abort()
    }
    const swr = folderKey ? folderCache.current.get(folderKey) : null
    if (swr && swr.until > Date.now()) {
      setItems(swr.results)
      cut(false)
    } else {
      setItems(null)
      cut(false)
    }
    more(100)
    warn('')
    const timer = setTimeout(
      async () => {
        try {
          const params = new URLSearchParams({ path, q: query })
          if (hidden) params.set('hidden', '1')
          if (media) params.set('filter', filter)
          const key = [tick, hidden, query].join(':')
          const cached = mediaCache.current
          const reuse =
            media &&
            cached?.key === key &&
            cached.until > Date.now() &&
            (!cached.partial || cached.filter === filter) &&
            (cached.filter === filter || cached.filter === 'media')
          const { results, partial } = reuse
            ? {
                results: cached.results.filter((item) => filter === 'media' || kind(item) === filter),
                partial: cached.partial,
              }
            : browse || media
              ? await api('list?' + params, null, controller.signal)
              : {
                  results: collection
                    ? (await api('items', { paths: collection.split('\0') }, controller.signal)).filter((i) =>
                        i.name.toLowerCase().includes(qLow),
                      )
                    : [],
                }
          if (!controller.signal.aborted) {
            if (media && !reuse)
              mediaCache.current = { key, results, partial, filter, until: Date.now() + 30000 }
            if ((browse || media) && qLow && !partial) {
              lastSearch.current = {
                scope: searchScope,
                query: qLow,
                results,
                partial: false,
                until: Date.now() + 30000,
              }
            }
            if (folderKey) {
              const fc = folderCache.current
              fc.delete(folderKey)
              fc.set(folderKey, { results, until: Date.now() + 30000 })
              if (fc.size > 64) fc.delete(fc.keys().next().value)
            }
            setItems(results)
            cut(partial)
            disconnected(false)
          }
        } catch (e) {
          if (!controller.signal.aborted)
            warn(
              e.message === 'Failed to fetch' ? 'Cannot reach your laptop. Check the connection.' : e.message,
            )
        }
      },
      query ? 90 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [page, path, query, hidden, tick, collection, filter])
  useEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth
  }, [path])
  useEffect(() => {
    if (!sentinel.current) return
    const watch = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) more((n) => n + 100)
      },
      { rootMargin: '500px' },
    )
    watch.observe(sentinel.current)
    return () => watch.disconnect()
  }, [limit, items])
  const quick =
    home && !query && items
      ? [
          ...places.slice(1),
          ...Object.keys(shortcuts)
            .map((n) => items.find((i) => i.dir && i.name === n))
            .filter(Boolean),
        ]
      : []
  const nav = (
    <nav>
      {pages.map(([key, Icon]) => (
        <button key={key} className={key === page ? 'active' : ''} onClick={() => go({ page: key })}>
          <Icon size={22} />
          {key}
        </button>
      ))}
    </nav>
  )
  const device = (
    <button
      className={'device' + (changeLaptop ? ' selectable' : '')}
      aria-label={permission !== undefined ? 'Devices' : 'Device settings'}
      onClick={() => {
        help(false)
        if (permission !== undefined) launch('devices')
        else show('device')
      }}
    >
      <span className="monitor">
        <Laptop size={23} />
        <i className={offline ? 'offline' : ''} />
      </span>
      <div>
        <b>{host}</b>
        <small>{offline ? 'Offline' : 'Devices'}</small>
      </div>
      <Settings2 size={19} />
    </button>
  )
  const close = () => show(null)
  return (
    <div className="shell">
      <aside>
        <Brand />
        {nav}
        <div className="bottom">{device}</div>
      </aside>
      <main className="browser">
        <div className="mobiletop">
          <Brand />
          {device}
        </div>
        {offline && <p role="alert">Laptop offline. Trying to reconnect…</p>}
        <div className="heading">
          <div>
            {browse && !home && (
              <div className="crumbs" ref={crumbs}>
                {crumbsFor(path).map((name, i, a) => (
                  <React.Fragment key={i}>
                    <button
                      onClick={() =>
                        go({
                          path: path
                            .split('/')
                            .slice(0, i + 1)
                            .join('/'),
                        })
                      }
                    >
                      {i === 0 ? (
                        <>
                          <House size={15} />
                          {name}
                        </>
                      ) : (
                        name
                      )}
                    </button>
                    {i < a.length - 1 && <ChevronRight size={13} />}
                  </React.Fragment>
                ))}
              </div>
            )}
            <div className="line">
              {browse && !home && (
                <IconBtn label="Up a folder" onClick={() => go({ path: parent(path) })}>
                  <ArrowLeft />
                </IconBtn>
              )}
              <h1>{title}</h1>
              <IconBtn label="Refresh" onClick={refresh}>
                <RefreshCw size={17} />
              </IconBtn>
              {permission !== undefined && (
                <UploadFlow
                  showButton={browse && !query}
                  host={host}
                  start={browse ? path : '0'}
                  places={places}
                  permission={permission}
                  device={status.device}
                  changeLaptop={changeLaptop}
                  onSaved={(dest, open) => {
                    mediaCache.current = null
                    folderCache.current.clear()
                    reload((t) => t + 1)
                    if (open) go({ path: dest })
                  }}
                />
              )}
            </div>
          </div>
          <label className="search">
            <Search size={20} />
            <input
              type="text"
              ref={search}
              value={input}
              onChange={(e) => go({ ...route, input: e.target.value }, true)}
              placeholder={browse ? 'Search files and folders' : 'Search ' + page.toLowerCase()}
              aria-label="Search files and folders"
            />
            {input && (
              <IconBtn
                label="Clear search"
                onClick={() => {
                  go({ ...route, input: '' }, true)
                  search.current.focus()
                }}
              >
                <X size={18} />
              </IconBtn>
            )}
          </label>
        </div>
        {permission !== undefined && home && !query && <QuickTools launch={(k) => launch(k)} />}
        {quick.length > 0 && (
          <section className="quick">
            <h2>Quick access</h2>
            <div>
              {quick.map((item, i) => {
                const Icon = Object.hasOwn(shortcuts, item.name) ? shortcuts[item.name] : HardDrive
                return (
                  <button
                    key={item.path}
                    className={'shortcut color' + (i % 6)}
                    onPointerDown={() => prefetchFolder(item.path)}
                    onClick={() => open(item)}
                  >
                    <span>
                      <Icon size={22} />
                    </span>
                    <b>{item.name}</b>
                  </button>
                )
              })}
            </div>
          </section>
        )}
        {media && (
          <div className="filters">
            {[
              ['media', 'All media'],
              ['image', 'Photos'],
              ['video', 'Videos'],
            ].map(([key, label]) => (
              <button key={key} aria-pressed={filter === key} onClick={() => changeFilter(key)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <section className="library">
          <div className="toolbar">
            <h2>
              {query
                ? 'Search results'
                : media
                  ? 'Library'
                  : home
                    ? 'All files'
                    : page === 'Recent'
                      ? 'Recently opened'
                      : page === 'Starred'
                        ? 'Saved items'
                        : 'Contents'}
              {items && (
                <em>
                  {items.length}
                  {partial ? '+' : ''}
                </em>
              )}
            </h2>
            {page !== 'Recent' && (
              <button className="sort" onClick={() => show('sort')}>
                <ArrowUpDown size={16} />
                {by}
              </button>
            )}
            <IconBtn label={grid ? 'List view' : 'Grid view'} onClick={() => layout(!grid)}>
              {grid ? <List size={20} /> : <LayoutGrid size={19} />}
            </IconBtn>
          </div>
          {problem ? (
            <div className="center">
              <CircleAlert />
              {problem}
              <button className="light" onClick={() => reload(tick + 1)}>
                Retry
              </button>
            </div>
          ) : !items ? (
            <Loading />
          ) : !items.length ? (
            <div className="center empty">
              <span className="bigicon">
                {query ? (
                  <FolderSearch />
                ) : page === 'Starred' ? (
                  <Star />
                ) : page === 'Recent' ? (
                  <Clock3 />
                ) : (
                  <FolderOpen />
                )}
              </span>
              <b>
                {query
                  ? 'No matches'
                  : page === 'Starred'
                    ? 'No starred items'
                    : page === 'Recent'
                      ? 'No recent files'
                      : media
                        ? 'No matching media'
                        : 'This folder is empty'}
              </b>
              <small>
                {query
                  ? 'Try another name or search a different folder.'
                  : page === 'Starred'
                    ? 'Use the ••• menu to star a file or folder.'
                    : page === 'Recent'
                      ? 'Files you open here will appear in this list.'
                      : media
                        ? 'Try another filter or open a folder in Browse.'
                        : 'No visible files or folders.'}
              </small>
            </div>
          ) : (
            <div className={grid ? (media ? 'mediaGrid grid' : 'grid') : 'list'}>
              {items.slice(0, limit).map((item) => {
                const subtitle =
                  query || !browse
                    ? crumbsFor(parent(item.path)).join(' / ')
                    : [!item.dir && bytes(item.size), date(item.time)].filter(Boolean).join(' · ')
                return (
                  <FileRow
                    key={item.path}
                    item={item}
                    grid={grid}
                    subtitle={subtitle}
                    starred={starSet.has(item.path)}
                    onOpen={onOpenRow}
                    onMenu={onMenuRow}
                    onPrefetch={prefetchFolder}
                  />
                )
              })}
            </div>
          )}
          {items?.length > limit && <div ref={sentinel} />}
          {partial && (
            <p className="note">Showing partial results. Open a folder in Browse to see all its files.</p>
          )}
        </section>
      </main>
      <div className="mobilenav">{nav}</div>
      {work && (
        <Workspace
          {...work}
          status={status}
          folder={browse ? path : '0'}
          close={() => {
            tool(null)
            refresh()
          }}
          refresh={refresh}
          open={open}
          choose={choose}
          offline={offline}
          switchLaptop={changeLaptop}
          settings={() => {
            tool(null)
            show('device')
          }}
        />
      )}
      {sheet === 'device' && (
        <Sheet title="Settings" close={close}>
          {window.LibraryTasks && (
            <button onClick={() => window.LibraryTasks.notifications()}>
              <Bell />
              Transfer notification settings
            </button>
          )}
          <button
            onClick={() => {
              hide(!hidden)
              close()
            }}
          >
            {hidden ? <EyeOff /> : <Eye />}
            {hidden ? 'Hide' : 'Show'} hidden items
          </button>
          {!android && (
            <button
              onClick={async () => {
                if (installPrompt) {
                  await installPrompt.prompt()
                  installPrompt = null
                } else help(true)
              }}
            >
              <PlusSquare />
              Add to home screen
            </button>
          )}
          {installHelp && (
            <p className="note">
              On iPhone, use Safari → Share → Add to Home Screen. In Android Chrome, open the ⋮ menu → Add to
              Home screen. If asked to pair again, follow the prompt on your phone.
            </p>
          )}
          <button
            className="stop"
            onClick={async () => {
              try {
                await api('logout', {})
                if (android) {
                  localStorage.removeItem('lc.laptop')
                  localStorage.removeItem('lc.host.' + scope)
                }
              } finally {
                location.replace('/')
              }
            }}
          >
            <LogOut />
            Disconnect phone
          </button>
        </Sheet>
      )}
      {sheet === 'sort' && (
        <Sheet title="Sort by" close={close}>
          {['Name', 'Modified', 'Size'].map((option) => (
            <button
              key={option}
              onClick={() => {
                order(option)
                close()
              }}
            >
              {option}
              {option === by && <Check />}
            </button>
          ))}
        </Sheet>
      )}
      {sheet?.path && (
        <Sheet title={sheet.name} close={close}>
          <p className="note">
            {crumbsFor(sheet.path).join(' / ')}
            <br />
            {!sheet.dir && bytes(sheet.size) + ' · '}
            {date(sheet.time)}
          </p>
          <button onClick={() => open(sheet)}>
            <FolderOpen />
            Open
          </button>
          <button
            onClick={() => {
              star(sheet)
              close()
            }}
          >
            <Star />
            {stars.includes(sheet.path) ? 'Remove from starred' : 'Add to starred'}
          </button>
          {!sheet.dir && (
            <a href={src(sheet, 'download')} download>
              <Download />
              Download original
            </a>
          )}
          {permission !== undefined && (
            <>
              {sheet.path.includes('/') && (
                <button onClick={() => launch('manage', sheet)}>
                  <Settings2 />
                  Manage item
                </button>
              )}
            </>
          )}
          {(query || !browse) && (
            <button onClick={() => go({ path: parent(sheet.path) })}>
              <ArrowUp />
              Open containing folder
            </button>
          )}
        </Sheet>
      )}
      {file && (
        <div className="overlay">
          <Suspense fallback={<Loading />}>
            <Viewer
              key={file.path}
              item={file}
              gallery={gallery.current.some((i) => i.path === file.path) ? gallery.current : [file]}
              choose={open}
              starred={stars.includes(file.path)}
              star={() => star(file)}
              close={() => history.back()}
            />
          </Suspense>
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(android ? <Phone Browser={Browser} /> : <App />)
