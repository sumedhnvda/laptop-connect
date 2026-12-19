import React, { useState, useEffect, useRef } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ArrowDownUp,
  Laptop,
  HardDrive,
  ChevronRight,
  CloudUpload,
  Files,
  Trash2,
  Search,
  X,
  Copy,
  Folder,
  File,
  RefreshCw,
  Pencil,
  FolderInput,
  Pause,
  Play,
  WifiOff,
  CircleAlert,
  Settings2,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
} from 'lucide-react'
import { bytes, IconBtn } from './common'
const tasks = window.LibraryTasks
const labels = {
  devices: 'Devices',
  jobs: 'Transfers',
  offline: 'Offline files',
  sync: 'Backup & sync',
  storage: 'Laptop storage',
  duplicates: 'Find duplicates',
  trash: 'Trash',
  manage: 'Manage item',
  copy: 'Copy to',
  move: 'Move to',
  rename: 'Rename',
  search: 'Search all laptops',
  relay: 'Copy to laptop',
}
const links = [
  ['offline', WifiOff, 'Offline'],
  ['jobs', ArrowDownUp, 'Transfers'],
  ['sync', CloudUpload, 'Backup'],
]
const local = () => (tasks ? JSON.parse(tasks.status()) : { jobs: [], rules: [] })
const peerName = (id) => localStorage.getItem('lc.host.' + id) || id
const dirLabel = (key, places) =>
  [places?.[key.split('/')[0]]?.name || 'Home', ...key.split('/').slice(1)].join(' / ')
async function request(peer, route, data, signal) {
  const r = await fetch('/api/' + route, {
    signal: signal || AbortSignal.timeout(90000),
    headers: {
      ...(peer ? { 'X-LC-Target': peer, 'X-LC-Peer': peer } : {}),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
  })
  const result = await r.json().catch(() => null)
  if (!result || !r.ok) throw Error(result?.error || 'Laptop unavailable. Try reconnecting.')
  return result
}
async function computers() {
  const r = await fetch('/native/status', { signal: AbortSignal.timeout(7000) })
  return (await r.json()).laptops || []
}
function Row({ icon: Icon = File, name, desc, action, children, danger }) {
  const Tag = action ? 'button' : 'div'
  return (
    <Tag className={'wsRow' + (danger ? ' wsDanger' : '')} onClick={action}>
      <span className="wsMark">
        <Icon size={19} />
      </span>
      <span>
        <b>{name}</b>
        {desc && <small>{desc}</small>}
      </span>
      {children || (action && <ChevronRight size={17} />)}
    </Tag>
  )
}
function Disk({ disk, icon = Laptop, name, desc, action }) {
  return (
    <div className="wsDisk">
      <Row
        icon={icon}
        name={name || disk.name}
        desc={
          disk?.total
            ? [desc, bytes(disk.free) + ' free of ' + bytes(disk.total)].filter(Boolean).join(' · ')
            : desc || 'Unavailable'
        }
        action={action}
      />
      {disk?.total > 0 && <progress value={disk.total - disk.free} max={disk.total} />}
    </div>
  )
}

export function QuickTools({ launch }) {
  if (!tasks) return null
  return (
    <div className="wsQuick">
      {links.map(([key, Icon, title]) => (
        <button key={key} onClick={() => launch(key)}>
          <Icon size={16} />
          {title}
        </button>
      ))}
    </div>
  )
}
export function OfflineAccess() {
  const [active, set] = useState('')
  if (!tasks) return null
  return (
    <>
      <div className="wsQuick">
        <button onClick={() => set('offline')}>
          <WifiOff size={16} />
          Offline files
        </button>
        <button onClick={() => set('jobs')}>
          <ArrowDownUp size={16} />
          Transfers
        </button>
      </div>
      {active && <Workspace initial={active} close={() => set('')} />}
    </>
  )
}

export function Workspace({
  initial = 'devices',
  status,
  folder = '0',
  item,
  close,
  refresh,
  choose,
  open,
  switchLaptop,
  settings,
  offline,
}) {
  const selection = item
  const trail = useRef([])
  const target = status?.device?.id
  const [tab, go] = useState(initial),
    [back, stack] = useState([]),
    [ws, update] = useState(),
    [all, laptops] = useState([]),
    [state, set] = useState(local)
  const [error, warn] = useState(''),
    [notice, notify] = useState(''),
    [busy, wait] = useState(false)
  const [text, edit] = useState(''),
    [wifi, toggle] = useState(true)
  const [results, show] = useState([]),
    [dest, navigate] = useState(folder),
    [dirs, list] = useState([])
  const [recipient, sendTo] = useState(null),
    [confirm, ask] = useState(null),
    [scanned, setScanned] = useState(false)
  const dialog = useRef(),
    seq = useRef(0)
  const call = (op, extra = {}) => request(target, 'workspace', { op, ...extra })
  function clear() {
    warn('')
    notify('')
    ask(null)
    edit('')
    show([])
    setScanned(false)
    seq.current++
    wait(false)
  }
  function push(next) {
    trail.current = []
    clear()
    stack([...back, tab])
    go(next)
  }
  function pop() {
    if (confirm) return ask(null)
    if (picker && trail.current.length) return change(trail.current.pop(), false)
    if (!back.length) return close()
    clear()
    go(back.at(-1))
    stack(back.slice(0, -1))
  }
  async function run(fn) {
    const id = ++seq.current
    warn('')
    notify('')
    wait(true)
    try {
      await fn(id)
    } catch (e) {
      if (id === seq.current) warn(e.message)
    } finally {
      if (id === seq.current) wait(false)
    }
  }
  const reload = async () => {
    const data = await call('status')
    update(data)
    return data
  }
  useEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (!tasks || !['jobs', 'offline', 'sync'].includes(tab)) return
    const poll = () => set(local())
    poll()
    const id = setInterval(poll, 1000)
    return () => clearInterval(id)
  }, [tab])
  useEffect(() => {
    dialog.current.scrollTop = 0
    if (!status) return
    let live = true
    if (!['offline', 'jobs'].includes(tab)) reload().catch((e) => live && warn(e.message))
    if (tab === 'trash') run(async () => show((await call('trashList')).items))
    if (tab === 'search' || (tab === 'manage' && tasks && target && !selection.dir)) {
      const load = async () => {
        const items = target ? await computers() : [{ id: '', name: status.host, online: true }]
        if (tab === 'manage' && !items.some(d => d.online && d.id !== target)) return
        const sorted = await Promise.all(
          items.map(async (d) => {
            if (!d.online || (tab === 'manage' && d.id === target)) return d
            try {
              return {
                ...d,
                ws: await request(d.id, 'workspace', { op: 'status' }, AbortSignal.timeout(8000)),
              }
            } catch {
              return d
            }
          }),
        )
        if (live) laptops(sorted)
      }
      load().catch((e) => live && warn(e.message))
    }
    return () => {
      live = false
    }
  }, [tab])
  const remote = tab === 'relay' ? recipient?.id : target
  const places = tab === 'relay' ? recipient?.ws.storage : status?.places
  const picker = ['move', 'copy', 'relay', 'sync', 'duplicates'].includes(tab)
  useEffect(() => {
    if (!picker) return
    const ac = new AbortController()
    list(null)
    request(remote, 'list?' + new URLSearchParams({ path: dest }), null, ac.signal)
      .then((d) => {
        if (!ac.signal.aborted)
          list([
            ...(dest === '0' ? (places || []).slice(1) : []),
            ...d.results.filter((x) => x.dir).sort((a, b) => a.name.localeCompare(b.name)),
          ])
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(e.message)
      })
    return () => ac.abort()
  }, [dest, remote, tab])
  function cmd(j, op) {
    const err = tasks.command(j.id, op)
    warn(err)
    set(local())
    if (op === 'scan' && !err) notify('Checking for new files…')
  }
  function change(key, remember = true) {
    if (remember && key !== dest) {
      if (trail.current.at(-1) === key) trail.current.pop()
      else trail.current.push(dest)
    }
    navigate(key)
    warn('')
    show([])
    setScanned(false)
    notify('')
  }
  function manage(op, extra = {}) {
    run(async () => {
      await call(op, { path: selection?.path, dest, ...extra })
      refresh?.()
      if (['restore', 'purge'].includes(op)) {
        show(results.filter((x) => x.id !== extra.id))
        notify(op === 'restore' ? 'Restored to original location.' : 'Permanently deleted.')
      } else if (op === 'trash' && tab === 'duplicates') {
        show(results.map((g) => g.filter((x) => x.path !== extra.path)).filter((g) => g.length > 1))
        notify('Moved to trash.')
      } else close()
    })
  }
  const folderPicker = picker && (
    <section className="wsPicker">
      <div className="wsPath">
        <IconBtn
          label="Up one level"
          disabled={dest === '0'}
          onClick={() => change(dest.split('/').slice(0, -1).join('/') || '0')}
        >
          <ArrowUp size={17} />
        </IconBtn>
        <span>
          {tab === 'relay' ? recipient.ws.host : status.host} · {dirLabel(dest, places)}
        </span>
      </div>
      <div>
        {dirs === null ? (
          <p>Reading folders…</p>
        ) : dirs.length ? (
          dirs.map((d) => <Row icon={Folder} name={d.name} key={d.path} action={() => change(d.path)} />)
        ) : (
          <p className="wsSubEmpty">No subfolders here — you can use this folder directly.</p>
        )}
      </div>
    </section>
  )
  const saved = (j) => j.kind === 'Offline' && j.state === 'Done'
  const entries = state.jobs.filter((j) => (tab === 'offline' ? j.kind === 'Offline' : !saved(j) && !j.rule))
  const completed = entries.filter((j) => j.state === 'Done')
  const ongoing = entries.filter((j) => j.state !== 'Done')
  const backups = state.jobs.filter((j) => j.rule)
  function clearHistory() {
    const ids = completed.map((j) => j.id)
    ask({
      title: 'Clear transfer history?',
      note: 'Only completed entries will disappear. Your files and offline copies will stay where they are.',
      button: 'Clear history',
      yes: () => {
        const failed = ids.map((id) => tasks.command(id, 'remove')).some(Boolean)
        if (failed) warn('Some entries could not be cleared.')
        set(local())
      },
    })
  }
  const buttons = (j) =>
    j.state === 'Done' ? null : j.state === 'Paused' || j.state === 'Failed' ? (
      <button onClick={() => cmd(j, 'resume')}>
        <Play size={15} />
        {j.state === 'Paused' ? 'Resume' : 'Retry'}
      </button>
    ) : (
      <button onClick={() => cmd(j, 'pause')}>
        <Pause size={15} />
        Pause
      </button>
    )
  function transfer(j) {
    const done = j.state === 'Done'
    const download = j.kind === 'Download' || j.kind === 'Offline'
    const direction =
      j.kind === 'Offline' ? 'Saving offline' : download ? 'Download' : j.kind === 'Send' ? 'Copy' : 'Upload'
    const device = peerName(j.target)
    const when = done
      ? new Date(j.finished || j.created).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
        })
      : ''
    const statusText = done
      ? [
          j.duplicate
            ? 'Already backed up'
            : !download && j.target === target && j.path
              ? 'Saved to ' + dirLabel(j.path, status.places)
              : direction + (download ? ' from ' : ' to ') + device,
          when,
        ]
          .filter(Boolean)
          .join(' · ')
      : direction + ' · ' + j.state + (j.size > 0 ? ' · ' + bytes(j.offset) + ' of ' + bytes(j.size) : '')
    return (
      <section className={done ? 'transferRecord' : 'wsCard'} key={j.id}>
        <Row
          icon={j.state === 'Failed' ? CircleAlert : download ? ArrowDownToLine : ArrowUpFromLine}
          name={j.name}
          desc={statusText}
        />
        {!done && <progress value={j.size > 0 ? j.offset : undefined} max={Math.max(j.size, 1)} />}
        {j.error && <p>{j.error}</p>}
        {!done && (
          <div className="wsActions">
            {buttons(j)}
            <button
              onClick={() =>
                ask({
                  title: 'Cancel transfer?',
                  note: j.name + ' will be removed from the queue.',
                  button: 'Cancel transfer',
                  yes: () => cmd(j, 'remove'),
                })
              }
            >
              Cancel transfer
            </button>
          </div>
        )}
        {done && !download && j.file && j.target === target && !j.rule && (
          <div className="recordActions">
            <button
              className="recordFolder"
              onClick={() => {
                close()
                open({ dir: true, path: j.path })
              }}
            >
              <Folder size={15} />
              Open folder
            </button>
          </div>
        )}
      </section>
    )
  }
  async function find(id) {
    const sets = await Promise.all(
      all.map(async (d) => {
        if (!d.ws) return { d, offline: true }
        try {
          const groups = await Promise.all(
            d.ws.storage.map((disk) =>
              request(d.id, 'list?' + new URLSearchParams({ path: disk.path, q: text.trim() })),
            ),
          )
          return { d, items: groups.flatMap((g) => g.results), partial: groups.some((g) => g.partial) }
        } catch {
          return { d, offline: true }
        }
      }),
    )
    if (id === seq.current) show(sets)
  }
  return (
    <dialog
      aria-label={labels[tab]}
      className="workspace"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        confirm ? ask(null) : pop()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <header>
        {(back.length > 0 || tab === 'jobs' || picker) && (
          <IconBtn label="Back" onClick={pop}>
            <ArrowLeft size={20} />
          </IconBtn>
        )}
        <h2>{labels[tab]}</h2>
        {(tab !== 'jobs' || back.length > 0) && <IconBtn label="Close" onClick={close}>
          <X size={20} />
        </IconBtn>}
      </header>
      <article>
        {error && <p role="alert">{error}</p>}
        {notice && (
          <p className="wsNotice" role="status">
            {notice}
          </p>
        )}
        {busy && <progress />}
        {confirm ? (
          <section className="wsCard">
            <h3>{confirm.title}</h3>
            <p>{confirm.note}</p>
            <div className="wsActions">
              <button className="light" onClick={() => ask(null)}>
                Cancel
              </button>
              <button
                className="stop"
                onClick={() => {
                  ask(null)
                  confirm.yes()
                }}
              >
                {confirm.button}
              </button>
            </div>
          </section>
        ) : (
          <>
            {tab === 'devices' && (
              <>
                <Row
                  icon={Laptop}
                  name={status.host}
                  desc={offline ? 'Offline' : 'Connected · View storage'}
                  action={() => push('storage')}
                />
                {switchLaptop && <Row icon={RefreshCw} name="Switch laptop" action={switchLaptop} />}
                {target && <Row icon={Search} name="Search all laptops" action={() => push('search')} />}
                {settings && <Row icon={Settings2} name="Settings" action={settings} />}
              </>
            )}
            {tab === 'search' && (
              <>
                <form
                  className="wsActions"
                  onSubmit={(e) => {
                    e.preventDefault()
                    run(find)
                  }}
                >
                  <input
                    value={text}
                    placeholder="File or folder name"
                    onChange={(e) => edit(e.target.value)}
                  />
                  <button className="primary" disabled={busy || !text.trim() || !all.length}>
                    Search
                  </button>
                </form>
                {!busy && !results.length && (
                  <div className="wsEmpty">
                    <Search />
                    <b>Search all paired computers</b>
                    <p>Enter a file or folder name to search every online laptop and server at once.</p>
                  </div>
                )}
                {results.map(({ d, items, partial, offline }) => (
                  <section key={d.id}>
                    <h3>
                      {d.ws?.host || d.name} · {d.name}
                    </h3>
                    {offline ? (
                      <p>Offline or unpaired</p>
                    ) : !items.length ? (
                      <p>No matches</p>
                    ) : (
                      items.map((f) => (
                        <Row
                          key={f.path}
                          icon={f.dir ? Folder : File}
                          name={f.name}
                          desc={dirLabel(f.path, d.ws.storage)}
                          action={() => {
                            if (d.id === target) {
                              close()
                              open(f)
                            } else choose(d.id, f)
                          }}
                        />
                      ))
                    )}
                    {partial && <p>Partial results. Open a folder to narrow the search.</p>}
                  </section>
                ))}
              </>
            )}
            {tab === 'offline' && (
              <>
                {!entries.length && (
                  <div className="wsEmpty">
                    <WifiOff />
                    <b>No offline files yet</b>
                    <p>
                      Open a file’s ⋯ menu and choose Save offline. You can open it here even if your laptop
                      is asleep.
                    </p>
                  </div>
                )}
                {ongoing.map(transfer)}
                {completed.map((j) => (
                  <div className="savedRow" key={j.id}>
                    <Row
                      name={j.name}
                      desc={[peerName(j.target), j.size >= 0 ? bytes(j.size) : null]
                        .filter(Boolean)
                        .join(' · ')}
                      action={() => cmd(j, 'open')}
                    />
                    <IconBtn
                      label={'Remove offline copy of ' + j.name}
                      onClick={() =>
                        ask({
                          title: 'Remove offline copy?',
                          note: j.name + ' will stay on your laptop.',
                          button: 'Remove copy',
                          yes: () => cmd(j, 'remove'),
                        })
                      }
                    >
                      <Trash2 size={17} />
                    </IconBtn>
                  </div>
                ))}
              </>
            )}
            {tab === 'jobs' && (
              <>
                {!entries.length && (
                  <div className="wsEmpty">
                    <ArrowDownUp />
                    <b>Nothing transferred yet</b>
                    <p>Nothing in the queue. Uploads and downloads will appear here.</p>
                  </div>
                )}
                {!!ongoing.length && (
                  <>
                    <h3>In queue</h3>
                    {ongoing.map(transfer)}
                  </>
                )}
                {!!completed.length && (
                  <>
                    {!ongoing.length && <p className="queueIdle">Nothing in the queue right now.</p>}
                    <div className="historyHeader">
                      <h3>Completed</h3>
                      <button onClick={clearHistory}>Clear history</button>
                    </div>
                    {completed.map(transfer)}
                  </>
                )}
              </>
            )}
            {tab === 'sync' && (
              <>
                <p>
                  Pick a laptop destination, then choose a phone folder. New and changed files copy to the
                  laptop about every 30 minutes when Android allows. Deletions stay local. Conflicting
                  versions are kept.
                </p>
                {folderPicker}
                <label>
                  <input type="checkbox" checked={wifi} onChange={(e) => toggle(e.target.checked)} />
                  Wi-Fi only
                </label>
                {ws?.uploads ? (
                  <>
                    <button className="primary" onClick={() => tasks.chooseTree(target, dest, true, wifi)}>
                      <CloudUpload size={18} />
                      Back up photos & videos
                    </button>
                    <button className="light" onClick={() => tasks.chooseTree(target, dest, false, wifi)}>
                      <Folder size={18} />
                      Sync a phone folder
                    </button>
                  </>
                ) : (
                  <p>Enable uploads on the laptop to start.</p>
                )}
                {!state.rules.length && (
                  <div className="wsEmpty">
                    <CloudUpload />
                    <b>No backup folders set up yet</b>
                    <p>Pick a laptop destination above and choose a phone folder to back up automatically.</p>
                  </div>
                )}
                {!!state.rules.length && <h3>Active folders</h3>}
                {state.rules.map((rule) => (
                  <section className="wsCard" key={rule.id}>
                    <b>{rule.name}</b>
                    <p>
                      {rule.kind} → {peerName(rule.target)} /{' '}
                      {dirLabel(rule.path, rule.target === target ? places : null)} ·{' '}
                      {rule.wifi ? 'Wi-Fi only' : 'Any network'}
                    </p>
                    <small>{rule.summary || 'Waiting to scan'}</small>
                    <div className="wsActions">
                      <button
                        onClick={() =>
                          ask({
                            title: 'Stop syncing this folder?',
                            note: 'Copies already saved will stay on your laptop.',
                            button: 'Stop sync',
                            yes: () => cmd(rule, 'disable'),
                          })
                        }
                      >
                        Stop sync
                      </button>
                    </div>
                  </section>
                ))}
                {!!state.rules.length && (
                  <button className="light" onClick={() => cmd({ id: '' }, 'scan')}>
                    <RefreshCw size={16} />
                    Sync now
                  </button>
                )}
                {!!backups.length && (
                  <details className="backupActivity">
                    <summary>Backup activity ({backups.length})</summary>
                    {backups.map(transfer)}
                  </details>
                )}
              </>
            )}
            {tab === 'storage' && (
              <>
                {ws?.storage.map((d) => (
                  <Disk key={d.path} disk={d} icon={HardDrive} desc={status.host} />
                ))}
                {ws?.storage.length > 1 && <p>Folders on the same drive share free space.</p>}
                <Row
                  icon={Files}
                  name="Find duplicates"
                  action={() => {
                    navigate(folder)
                    push('duplicates')
                  }}
                />
                {ws?.manage && <Row icon={Trash2} name="Trash" action={() => push('trash')} />}
              </>
            )}
            {tab === 'duplicates' && (
              <>
                {folderPicker}
                <p>Compare file contents in this folder. No files are removed automatically.</p>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run(async (id) => {
                      const r = await call('duplicates', { path: dest })
                      if (id === seq.current) {
                        show(r.groups)
                        setScanned(true)
                        if (r.groups.length)
                          notify(
                            r.groups.length +
                              ' matching ' +
                              (r.groups.length === 1 ? 'group' : 'groups') +
                              (r.partial ? ' · Scan limit reached' : ''),
                          )
                      }
                    })
                  }
                >
                  Scan folder
                </button>
                {scanned && !busy && !error && !results.length && (
                  <div className="wsEmpty">
                    <Check />
                    <b>No duplicates found</b>
                    <p>Every file in this folder has unique contents.</p>
                  </div>
                )}
                {results.map((g) => (
                  <section className="wsCard" key={g[0].path}>
                    <b>{bytes((g.length - 1) * g[0].size)} in extra copies</b>
                    {g.map((f) => (
                      <Row key={f.path} name={f.name}>
                        {ws?.manage && (
                          <IconBtn
                            label="Move to trash"
                            onClick={() =>
                              ask({
                                title: f.name,
                                note: 'Move this copy to trash?',
                                button: 'Move to trash',
                                yes: () => manage('trash', { path: f.path }),
                              })
                            }
                          >
                            <Trash2 size={17} />
                          </IconBtn>
                        )}
                      </Row>
                    ))}
                  </section>
                ))}
              </>
            )}
            {tab === 'trash' && (
              <>
                {!busy && !error && !results.length && (
                  <div className="wsEmpty">
                    <Trash2 />
                    <b>Trash is empty</b>
                    <p>Files you move to trash appear here so you can restore them anytime.</p>
                  </div>
                )}
                {results.map((f) => (
                  <section key={f.id} className="wsCard">
                    <Row name={f.name} desc={dirLabel(f.path, status.places)} />
                    <div className="wsActions">
                      <button
                        className="light"
                        onClick={() => manage('restore', { id: f.id, rootIndex: f.rootIndex })}
                      >
                        Restore
                      </button>
                      {status.admin && (
                        <button
                          onClick={() =>
                            ask({
                              title: f.name,
                              note: 'Permanently remove this item and its contents? This cannot be undone.',
                              button: 'Delete forever',
                              yes: () => manage('purge', { id: f.id, rootIndex: f.rootIndex }),
                            })
                          }
                        >
                          Delete forever
                        </button>
                      )}
                    </div>
                  </section>
                ))}
              </>
            )}
            {tab === 'manage' && (
              <>
                <h3>{selection.name}</h3>
                {ws?.uploads && (
                  <Row
                    icon={Copy}
                    name="Copy"
                    action={() => {
                      navigate(folder)
                      push('copy')
                    }}
                  />
                )}
                {tasks &&
                  all
                    .filter((d) => d.id !== target && d.ws?.uploads)
                    .map((d) => (
                      <Row
                        key={d.id}
                        icon={Laptop}
                        name={'Copy to ' + d.ws.host}
                        desc="Via this phone"
                        action={() => {
                          sendTo(d)
                          navigate('0')
                          push('relay')
                        }}
                      />
                    ))}
                {ws?.manage ? (
                  <>
                    <Row
                      icon={Pencil}
                      name="Rename"
                      action={() => {
                        push('rename')
                        edit(selection.name)
                      }}
                    />
                    <Row
                      icon={FolderInput}
                      name="Move"
                      action={() => {
                        navigate(folder)
                        push('move')
                      }}
                    />
                    <Row
                      icon={Trash2}
                      danger
                      name="Move to trash"
                      action={() =>
                        ask({
                          title: selection.name,
                          note: 'You can restore this from Trash.',
                          button: 'Move to trash',
                          yes: () => manage('trash'),
                        })
                      }
                    />
                  </>
                ) : (
                  <p>
                    On the laptop, open Phone access to allow rename, move, trash and restore for this phone.
                  </p>
                )}
              </>
            )}
            {tab === 'rename' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  manage('rename', { name: text.trim() })
                }}
              >
                <input aria-label="New name" value={text} onChange={(e) => edit(e.target.value)} />
                <button className="primary" disabled={busy || !text.trim()}>
                  Save name
                </button>
              </form>
            )}
            {['move', 'copy', 'relay'].includes(tab) && (
              <>
                <h3>{selection.name}</h3>
                {folderPicker}
                <button
                  className="primary"
                  disabled={busy || !dirs}
                  onClick={() => {
                    if (tab === 'relay') {
                      if (
                        tasks.copy(
                          target,
                          selection.path,
                          selection.name,
                          recipient.id,
                          dest,
                          recipient.ws.grant,
                        )
                      )
                        push('jobs')
                      else warn('Could not queue transfer.')
                    } else manage(tab)
                  }}
                >
                  {tab === 'move' ? 'Move here' : 'Copy here'}
                </button>
              </>
            )}
          </>
        )}
      </article>
    </dialog>
  )
}
