import React, { useState, useEffect, useRef } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ArrowDownUp,
  Laptop,
  Smartphone,
  HardDrive,
  ChevronRight,
  CloudUpload,
  Files,
  Trash2,
  Search,
  X,
  Copy,
  Folder,
  Inbox,
  File,
  RefreshCw,
  Check,
  Pencil,
  FolderInput,
  Pause,
  Play,
  WifiOff,
  CircleAlert,
} from 'lucide-react'
import { bytes, IconBtn } from './common'
const tasks = window.LibraryTasks
const labels = {
  devices: 'My devices',
  jobs: 'Transfers',
  offline: 'Offline files',
  sync: 'Backup & sync',
  storage: 'Storage',
  duplicates: 'Find duplicates',
  trash: 'Trash',
  inbox: 'Inbox',
  manage: 'Manage item',
  send: 'Send to device',
  copy: 'Copy to',
  move: 'Move to',
  rename: 'Rename',
  search: 'Search all laptops',
  relay: 'Send to laptop',
}
const links = [
  ['devices', Laptop],
  ['jobs', ArrowDownUp],
  ['offline', WifiOff],
  ['sync', CloudUpload],
  ['inbox', Inbox],
  ['storage', HardDrive],
  ['trash', Trash2],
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

export function QuickTools({ status, launch }) {
  const [count, set] = useState(0)
  useEffect(() => {
    let alive = true
    const update = async () => {
      try {
        if (!document.hidden) {
          const ws = await request(status.device?.id, 'workspace', { op: 'status' })
          if (alive) set(ws.inbox.length)
        }
      } catch {}
    }
    update()
    const id = setInterval(update, 30000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [status.device?.id])
  return (
    <div className="wsQuick">
      {links
        .slice(0, 5)
        .filter(([key]) => tasks || ['devices', 'inbox'].includes(key))
        .map(([key, Icon]) => (
          <button key={key} onClick={() => launch(key)}>
            <Icon size={16} />
            {key === 'sync'
              ? 'Backup'
              : key === 'devices'
                ? 'Devices'
                : key === 'offline'
                  ? 'Offline'
                  : labels[key]}
            {key === 'inbox' && count > 0 && <b>{count}</b>}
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

export function Workspace({ initial = 'devices', status, folder = '0', item, close, refresh, choose, open }) {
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
    [selection, pick] = useState(item),
    [dest, navigate] = useState(folder),
    [dirs, list] = useState([])
  const [recipient, sendTo] = useState(null),
    [confirm, ask] = useState(null)
  const dialog = useRef(),
    seq = useRef(0)
  const call = (op, extra = {}) => request(target, 'workspace', { op, ...extra })
  function clear() {
    warn('')
    notify('')
    ask(null)
    edit('')
    show([])
    seq.current++
    wait(false)
  }
  function push(next) {
    clear()
    stack([...back, tab])
    go(next)
  }
  function pop() {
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
    if (!tasks) return
    const poll = () => set(local())
    const id = setInterval(poll, 1000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    dialog.current.scrollTop = 0
    if (!status) return
    let live = true
    if (!['offline', 'jobs'].includes(tab)) reload().catch((e) => live && warn(e.message))
    if (tab === 'trash') run(async () => show((await call('trashList')).items))
    if (['devices', 'send', 'search'].includes(tab)) {
      const load = async () => {
        const items = target ? await computers() : [{ id: '', name: status.host, online: true }]
        const sorted = await Promise.all(
          items.map(async (d) => {
            if (!d.online) return d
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
    const timer = tab === 'inbox' ? setInterval(() => reload().catch(() => {}), 5000) : null
    return () => {
      live = false
      clearInterval(timer)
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
    if (op === 'scan' && !err) notify('Checking your folders. See Transfers for progress.')
  }
  function change(key) {
    navigate(key)
    warn('')
    show([])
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
          <p>No subfolders</p>
        )}
      </div>
    </section>
  )
  const inbox = ws?.inbox || []
  const entries = state.jobs.filter((j) => tab !== 'offline' || (j.kind === 'Offline' && j.state === 'Done'))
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
  function sent(file, to) {
    run(async () => {
      await call('send', { path: file.path, to })
      notify('Sent to the device inbox. Available for 24 hours while sharing stays on.')
    })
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
  const messages = (
    <>
      {!inbox.length && <p>Your inbox is empty.</p>}
      {inbox.map((m) => (
        <section key={m.id} className="wsCard">
          <small>
            From {m.from} · expires {new Date(m.expires).toLocaleTimeString()}
          </small>
          <Row
            name={m.file.name}
            desc={dirLabel(m.file.path, status.places)}
            action={() => {
              close()
              open(m.file)
            }}
          />
          {target && tasks && (
            <button
              className="light"
              onClick={() => {
                tasks.download(target, m.file.path, m.file.name, false)
                push('jobs')
              }}
            >
              Download
            </button>
          )}
          <button onClick={() => run(async () => update(await call('dismiss', { id: m.id })))}>
            Dismiss
          </button>
        </section>
      ))}
    </>
  )
  return (
    <dialog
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
        {back.length > 0 && (
          <IconBtn label="Back" onClick={pop}>
            <ArrowLeft size={20} />
          </IconBtn>
        )}
        <h2>{labels[tab]}</h2>
        <IconBtn label="Close" onClick={close}>
          <X size={20} />
        </IconBtn>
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
                {target && (
                  <button className="wsSearch" onClick={() => push('search')}>
                    <Search size={17} />
                    Search all laptops
                  </button>
                )}
                {tasks && (
                  <Disk
                    disk={state}
                    name={window.LaptopTransfers?.model() || 'This phone'}
                    icon={Smartphone}
                    desc="This phone"
                    action={() => push('offline')}
                  />
                )}
                {all.map((d) => (
                  <Disk
                    key={d.id}
                    name={d.ws?.host || localStorage.getItem('lc.host.' + d.id) || d.name}
                    disk={d.ws?.storage[0]}
                    desc={
                      d.name +
                      ' · ' +
                      (!d.online
                        ? 'Offline'
                        : d.ws
                          ? d.id === target
                            ? 'Selected'
                            : 'Online'
                          : 'Pair or reconnect')
                    }
                    action={
                      target && d.online && d.id !== target
                        ? () => choose(d.id)
                        : d.ws
                          ? () => push('storage')
                          : null
                    }
                  />
                ))}
                {ws?.peers
                  .filter((d) => d.key !== 'desktop')
                  .map((d) => (
                    <Row
                      key={d.key}
                      icon={Smartphone}
                      name={d.name}
                      desc={'Last active ' + new Date(d.last).toLocaleString()}
                    />
                  ))}
                <h3>{status.host}</h3>
                {links
                  .slice(1)
                  .filter(([k]) => !['jobs', 'offline', 'sync'].includes(k) || tasks)
                  .map(([k, Icon]) => (
                    <Row
                      key={k}
                      icon={Icon}
                      name={labels[k]}
                      action={() => {
                        navigate(folder)
                        push(k)
                      }}
                      desc={k === 'inbox' && inbox.length ? inbox.length + ' waiting' : ''}
                    />
                  ))}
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
            {(tab === 'jobs' || tab === 'offline') && (
              <>
                {tab === 'offline' ? (
                  <>
                    <p>Private copies on this phone. Open them even when your laptop is asleep.</p>
                    <Disk name="Phone storage" disk={state} icon={Smartphone} />
                  </>
                ) : (
                  <div className="wsActions">
                    <button className="light" onClick={() => tasks.notifications()}>
                      Enable notifications
                    </button>
                    <button
                      onClick={() => {
                        for (const j of entries)
                          if (j.state === 'Done' && j.kind !== 'Offline') cmd(j, 'remove')
                      }}
                    >
                      Clear finished
                    </button>
                  </div>
                )}
                {!entries.length && (
                  <p>
                    {tab === 'offline'
                      ? 'Use the file menu and choose Save offline.'
                      : 'Your uploads and downloads will appear here.'}
                  </p>
                )}
                {entries.map((j) => (
                  <section className="wsCard" key={j.id}>
                    <Row
                      icon={j.state === 'Failed' ? CircleAlert : j.state === 'Done' ? Check : ArrowDownUp}
                      name={j.name}
                      desc={
                        j.kind +
                        ' · ' +
                        peerName(j.target) +
                        ' · ' +
                        (j.duplicate ? 'Already backed up' : j.state)
                      }
                    />
                    {j.state !== 'Done' && (
                      <progress value={j.size > 0 ? j.offset : undefined} max={Math.max(j.size, 1)} />
                    )}
                    <small>
                      {j.size >= 0 ? bytes(j.offset) + ' / ' + bytes(j.size) + ' · ' : ''}
                      {new Date(j.created).toLocaleString()}
                    </small>
                    {j.error && <p>{j.error}</p>}
                    <div className="wsActions">
                      {buttons(j)}
                      {j.state === 'Done' && j.kind === 'Offline' && (
                        <button className="light" onClick={() => cmd(j, 'open')}>
                          Open
                        </button>
                      )}
                      {j.file && j.target === target && (
                        <button
                          onClick={() => {
                            pick({ name: j.name, path: j.file })
                            push('send')
                          }}
                        >
                          Send
                        </button>
                      )}
                      <button
                        onClick={() =>
                          j.state === 'Done' && j.kind !== 'Offline'
                            ? cmd(j, 'remove')
                            : ask({
                                title: j.name,
                                note:
                                  j.state === 'Done'
                                    ? 'Only the offline copy will be removed.'
                                    : 'Cancel this transfer and remove it from the queue?',
                                button: 'Remove',
                                yes: () => cmd(j, 'remove'),
                              })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </section>
                ))}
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
                <h3>Active folders</h3>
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
              </>
            )}
            {tab === 'inbox' && messages}
            {tab === 'storage' && (
              <>
                {ws?.storage.map((d) => (
                  <Disk key={d.path} disk={d} icon={HardDrive} desc={status.host} />
                ))}
                <p>Folders on the same drive share free space.</p>
                <Row
                  icon={Files}
                  name="Find duplicates"
                  action={() => {
                    navigate(folder)
                    push('duplicates')
                  }}
                />
                <Row icon={Trash2} name="Trash" action={() => push('trash')} />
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
                        notify(
                          r.groups.length + ' matching groups' + (r.partial ? ' · Scan limit reached' : ''),
                        )
                      }
                    })
                  }
                >
                  Scan folder
                </button>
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
                {!busy && !error && !results.length && <p>Trash is empty.</p>}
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
                  {tab === 'move' ? 'Move here' : tab === 'copy' ? 'Copy here' : 'Send here'}
                </button>
              </>
            )}
            {tab === 'send' && (
              <>
                <h3>{selection.name}</h3>
                <p>
                  Send a file link to a paired device’s inbox. It works while the file stays here and sharing
                  is on.
                </p>
                {ws?.peers.map((d) => (
                  <Row
                    key={d.key}
                    name={d.name}
                    icon={d.key === 'desktop' ? Laptop : Smartphone}
                    action={() => sent(selection, d.key)}
                  />
                ))}
                {!ws?.peers.length && <p>No other devices paired.</p>}
                {tasks &&
                  all
                    .filter((d) => d.id !== target && d.ws?.uploads)
                    .map((d) => (
                      <Row
                        key={d.id}
                        icon={Laptop}
                        name={d.ws.host}
                        desc={'Copy via this phone · ' + d.name}
                        action={() => {
                          sendTo(d)
                          navigate('0')
                          push('relay')
                        }}
                      />
                    ))}
              </>
            )}
          </>
        )}
      </article>
    </dialog>
  )
}
