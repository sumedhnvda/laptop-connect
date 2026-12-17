import React, { useEffect, useRef, useState } from 'react'
import {
  Trash2,
  Folder,
  FolderPlus,
  FolderOpen,
  HardDrive,
  Pencil,
  Plus,
  RefreshCw,
  X,
  House,
  Smartphone,
  Inbox,
  Download,
  Laptop,
  Check,
  Wifi,
  LoaderCircle,
  ShieldCheck,
} from 'lucide-react'
import { api, bytes, date } from './common'

function Popup({ title, close, children, locked }) {
  const modal = useRef()
  useEffect(() => {
    const el = modal.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="deskModal"
      ref={modal}
      aria-labelledby="modalTitle"
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
    >
      <div className="deskLine">
        <h2 id="modalTitle">{title}</h2>
        <button className="icon" disabled={locked} onClick={close} aria-label="Close">
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function FolderEditor({ state, close, update }) {
  const [before] = useState(state.roots)
  const [folders, set] = useState(before)
  const [disks, show] = useState([])
  const [pending, wait] = useState('')
  const [error, warn] = useState('')
  const [input, type] = useState('')
  const [confirm, review] = useState(false)
  const disconnect = state.phase !== 'off' || state.saved
  const changed = state.unavailable || JSON.stringify(before) !== JSON.stringify(folders)
  function add(path, index) {
    if (!path) return
    if (folders.some((p, i) => i !== index && p === path)) {
      warn('That folder is already selected.')
      return
    }
    set(index === undefined ? [...folders, path] : folders.map((p, i) => (index === i ? path : p)))
    type('')
    warn('')
  }
  async function request(action, key) {
    wait(action)
    warn('')
    try {
      const data = await api('control', {
        action,
        key:
          action === 'folders' ? { folders, before, disconnect: confirm } : action === 'choose' ? null : key,
      })
      if (data.drives) show(data.drives)
      if (data.folder) add(data.folder, key)
      if (action === 'folders') {
        update(data)
        close()
      }
    } catch (e) {
      warn(e.message)
      review(false)
    } finally {
      wait('')
    }
  }
  useEffect(() => {
    request('drives')
  }, [])
  return (
    <Popup
      title={confirm ? 'Confirm folder changes' : 'Edit shared folders'}
      close={close}
      locked={!!pending}
    >
      <p>
        {confirm
          ? 'Saving stops sharing and removes current phone approvals. Start sharing and pair each phone again to use the new folders.'
          : 'Only the folders listed below will be shared. Removing a folder here leaves your files on disk.'}
      </p>
      <fieldset disabled={!!pending}>
        {folders.map((p, i) => (
          <div className="deskItem" key={p}>
            <Folder size={20} />
            <div>{p}</div>
            {!confirm && (
              <>
                <button
                  className="icon"
                  aria-label={'Replace ' + p}
                  title="Choose a different folder"
                  onClick={() => request('choose', i)}
                >
                  <Pencil size={17} />
                </button>
                <button
                  className="icon"
                  title="Remove from sharing"
                  aria-label={'Remove ' + p}
                  onClick={() => set(folders.filter((x) => x !== p))}
                >
                  <X size={18} />
                </button>
              </>
            )}
          </div>
        ))}
        {!confirm && (
          <>
            <div className="deskActions">
              <button className="light" onClick={() => request('choose')}>
                <FolderPlus />
                Choose folder
              </button>
              {!folders.includes(state.home) && (
                <button className="light" onClick={() => add(state.home)}>
                  <House />
                  Add home
                </button>
              )}
            </div>
            <form
              className="deskLine"
              onSubmit={(e) => {
                e.preventDefault()
                add(input)
              }}
            >
              <input
                aria-label="Folder path"
                placeholder="Or enter an absolute folder path"
                value={input}
                onChange={(e) => type(e.target.value)}
              />
              <button className="light" disabled={!input} type="submit">
                Add path
              </button>
            </form>
            <div className="deskLine">
              <h3>Drives</h3>
              <button className="icon" aria-label="Refresh drives" onClick={() => request('drives')}>
                <RefreshCw size={17} />
              </button>
            </div>
            {!disks.length && !pending && (
              <small>No additional drives detected. Connect a drive and refresh.</small>
            )}
            {disks.map((d) => (
              <div key={d.id} className="deskItem">
                <HardDrive size={21} />
                <div>
                  <b>{d.name}</b>
                  <small>
                    {bytes(d.size)} · {d.mount || 'Not mounted'}
                  </small>
                </div>
                {d.mount ? (
                  folders.includes(d.mount) ? (
                    <span className="selectedDisk">
                      <Check size={16} />
                      Added
                    </span>
                  ) : (
                    <button className="light" onClick={() => add(d.mount)}>
                      Add drive
                    </button>
                  )
                ) : (
                  <button className="light" onClick={() => request('mount', d.id)}>
                    Mount
                  </button>
                )}
              </div>
            ))}
            <small>
              Mounting makes a drive available in Linux. Select Add drive to include it, or choose a folder on
              it. Linux may ask for permission.
            </small>
          </>
        )}
        {folders.some((p) => !p.startsWith(state.home + '/') && p !== state.home) && (
          <p className="sessionNote">
            Drive selections are remembered. For safety, phones must pair again after restarting the service
            with a mounted drive.
          </p>
        )}
        {pending && (
          <p role="status">
            <LoaderCircle className="spin" size={17} />{' '}
            {pending === 'choose'
              ? 'Choose a folder in the Linux file picker…'
              : pending === 'mount'
                ? 'Waiting for Linux to mount the drive…'
                : 'Updating…'}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="deskActions end">
          <button className="light" onClick={() => (confirm ? review(false) : close())}>
            {confirm ? 'Back' : 'Cancel'}
          </button>
          <button
            className="primary"
            disabled={!folders.length || (!changed && !input)}
            onClick={() => {
              if (input) {
                warn('Add the typed path or clear the field before saving.')
                return
              }
              if (!confirm && disconnect) review(true)
              else request('folders')
            }}
          >
            {confirm ? 'Save and stop sharing' : disconnect ? 'Review changes' : 'Save folders'}
          </button>
        </div>
      </fieldset>
    </Popup>
  )
}

export function DeskSettings({ state, update, action, busy }) {
  const [editor, edit] = useState(false)
  const [stats, show] = useState(null)
  const [error, warn] = useState('')
  const scope = JSON.stringify(state.roots)
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const ws = await api('workspace', { op: 'status' })
        if (alive) show(ws)
      } catch {}
    }
    show(null)
    refresh()
    const timer = setInterval(refresh, 10000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [scope, state.devices.length])
  return (
    <>
      <div className="deskPanels">
        <section className="deskPanel">
          <div className="deskLine">
            <h2>
              Shared folders <em>{state.roots.length}</em>
            </h2>
            {state.editable && (
              <button className="light" disabled={busy} onClick={() => edit(true)}>
                <Pencil />
                Edit folders
              </button>
            )}
          </div>
          {state.unavailable && (
            <p role="alert">Sharing is paused. Reconnect missing drives or edit your folder list.</p>
          )}
          {state.roots.map((p, i) => {
            const disk = stats?.storage[i]
            const external = /^\/(run\/media|media|mnt)\//.test(p)
            return (
              <div className="deskItem rootItem" key={p}>
                <span className="deskSymbol">{external ? <HardDrive /> : <FolderOpen />}</span>
                <div>
                  <b>{p === state.home ? 'Home' : p.split('/').at(-1)}</b>
                  <small>{p}</small>
                  {disk?.total > 0 && (
                    <>
                      <progress max={disk.total} value={disk.total - disk.free} aria-label="Used space" />
                      <small>
                        {bytes(disk.free)} free of {bytes(disk.total)}
                      </small>
                    </>
                  )}
                </div>
              </div>
            )
          })}
          {state.editable ? (
            <button className="deskAdd" onClick={() => edit(true)} disabled={busy}>
              <Plus size={17} />
              Add folder or drive
            </button>
          ) : (
            <small>Folders are set in the server configuration.</small>
          )}
          <small className="deskHint">
            <ShieldCheck size={16} />
            Key stores and private app folders are excluded.
          </small>
        </section>
        <section className="deskPanel">
          <div className="deskLine">
            <h2>
              Paired devices <em>{state.devices.length}</em>
            </h2>
          </div>
          {!state.devices.length && (
            <div className="deskItem">
              <span className="deskSymbol">
                <Smartphone />
              </span>
              <div>
                <b>{state.saved ? 'Pairings saved' : 'No phones paired'}</b>
                <small>
                  {state.saved ? 'Start sharing to reconnect.' : 'New phones appear here after approval.'}
                </small>
              </div>
            </div>
          )}
          {state.devices.map((d) => (
            <div className="phoneEntry" key={d.key}>
              <div className="deskItem">
                <span className="deskSymbol">
                  <Smartphone />
                </span>
                <div>
                  <b>{d.name}</b>
                  <small title={'Paired ' + date(d.since)}>Last active {date(d.last)}</small>
                </div>
                <button className="stop" disabled={busy} onClick={() => action('revoke', d.key)}>
                  Disconnect
                </button>
              </div>
              {[
                ['uploads', 'Allow uploads and new folders'],
                ['manage', 'Allow rename, move, trash and restore'],
              ].map(([key, text]) => (
                <label key={key} className="uploadPermission deskSwitch">
                  {text}
                  <input
                    type="checkbox"
                    checked={!!d[key]}
                    disabled={busy}
                    onChange={(e) => action(key, { device: d.key, enabled: e.target.checked })}
                  />
                </label>
              ))}
            </div>
          ))}
        </section>
      </div>
      {!!stats?.inbox.length && (
        <section className="deskPanel">
          <h2>
            Inbox <em>{stats.inbox.length}</em>
          </h2>
          {stats.inbox.map((m) => (
            <div className="deskItem" key={m.id}>
              <Inbox />
              <div>
                {m.file.name}
                <small>From {m.from}</small>
              </div>
              <a className="light" download href={'/api/download?path=' + encodeURIComponent(m.file.path)}>
                <Download />
                Save copy
              </a>
              <button
                className="icon"
                aria-label="Dismiss"
                onClick={async () => {
                  try {
                    show(await api('workspace', { op: 'dismiss', id: m.id }))
                  } catch (e) {
                    warn(e.message)
                  }
                }}
              >
                <X />
              </button>
            </div>
          ))}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
      {editor && <FolderEditor state={state} close={() => edit(false)} update={update} />}
    </>
  )
}

export function ConnectionArt({ live }) {
  return (
    <div className={'wire ' + (live ? 'online' : '')} aria-hidden="true">
      <span>
        <Laptop />
      </span>
      <i />
      <b>{live ? <Check /> : <Wifi />}</b>
      <i />
      <span>
        <Smartphone />
      </span>
    </div>
  )
}

export function DesktopTrash() {
  const [items, show] = useState(null)
  const [problem, warn] = useState('')
  const [busy, lock] = useState(false)
  async function load(op, item) {
    if (op === 'purge' && !window.confirm('Permanently delete ' + item.path + '? This cannot be undone.'))
      return
    lock(true)
    warn('')
    try {
      if (item) await api('workspace', { op, id: item.id, rootIndex: item.rootIndex })
      show((await api('workspace', { op: 'trashList' })).items)
    } catch (e) {
      warn(e.message)
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <button
        className="light"
        onClick={() => {
          show([])
          load()
        }}
      >
        <Trash2 />
        Trash
      </button>
      {items && (
        <Popup title="Trash" locked={busy} close={() => show(null)}>
          <p>Items stay on the original drive until you restore or permanently delete them.</p>
          {!busy && !items.length && !problem && <p>Trash is empty.</p>}
          {items.map((item) => (
            <div className="deskItem" key={item.id}>
              <div>{item.path}</div>
              <button disabled={busy} className="light" onClick={() => load('restore', item)}>
                Restore
              </button>
              <button disabled={busy} className="stop" onClick={() => load('purge', item)}>
                Delete forever
              </button>
            </div>
          ))}
          {problem && <p role="alert">{problem}</p>}
        </Popup>
      )}
    </>
  )
}
