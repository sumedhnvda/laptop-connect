import React, { useState, useEffect, useRef } from 'react'
import {
  Upload,
  FolderPlus,
  ChevronRight,
  Folder,
  Laptop,
  X,
  ArrowUp,
  Check,
  File,
  Plus,
  CloudUpload,
} from 'lucide-react'
import { api, bytes, IconBtn } from './common'

const bridge = window.LaptopTransfers
const folderSort = new Intl.Collator(undefined, { numeric: true })
function nativeItems() {
  return bridge ? JSON.parse(bridge.items()) : []
}
function upload(item, target, path, progress, signal) {
  return new Promise((resolve, reject) => {
    if (item.id) {
      const moved = (e) => {
        if (e.detail.id === item.id) progress(e.detail.sent)
      }
      const sent = (e) => {
        if (e.detail.id !== item.id) return
        window.removeEventListener('lc-progress', moved)
        window.removeEventListener('lc-sent', sent)
        signal.removeEventListener('abort', abort)
        if (e.detail.error) reject(Error(e.detail.error))
        else resolve(e.detail)
      }
      const abort = () => bridge.cancel()
      signal.addEventListener('abort', abort)
      window.addEventListener('lc-progress', moved)
      window.addEventListener('lc-sent', sent)
      if (!bridge.send(item.id, target, path))
        sent({ detail: { id: item.id, error: 'Select the file again.' } })
      return
    }
    const req = new XMLHttpRequest()
    req.open('POST', '/api/upload?' + new URLSearchParams({ path, name: item.name }))
    req.setRequestHeader('Content-Type', 'application/octet-stream')
    if (target) req.setRequestHeader('X-LC-Target', target)
    req.responseType = 'json'
    req.upload.onprogress = (e) => progress(e.loaded)
    req.onload = () =>
      req.status === 200 && req.response?.name
        ? resolve(req.response)
        : reject(Error(req.response?.error || 'Couldn’t upload this file.'))
    req.onabort = () => reject(Error('Upload cancelled.'))
    req.onerror = () => reject(Error('Connection interrupted. Check the laptop and retry.'))
    const abort = () => req.abort()
    signal.addEventListener('abort', abort)
    req.onloadend = () => signal.removeEventListener('abort', abort)
    req.send(item)
  })
}

export function Transfers({ start, places, host, device, changeLaptop, permission, onSaved }) {
  const dialog = useRef(),
    picker = useRef(),
    job = useRef()
  const [items, setItems] = useState(nativeItems)
  const [path, setPath] = useState(start)
  const [folders, setFolders] = useState(null)
  const [creating, create] = useState(false),
    [name, rename] = useState('')
  const [error, warn] = useState(''),
    [working, setWorking] = useState(false)
  const [progress, report] = useState(null),
    [done, finish] = useState([])
  const [visible, show] = useState(false)
  const target = device?.id
  const parts = path.split('/')
  const label = [places[parts[0]]?.name, ...parts.slice(1)].join(' / ')
  const open = () => {
    setPath(start)
    show(true)
    finish([])
    warn('')
    create(false)
  }
  useEffect(() => {
    function receive() {
      const next = nativeItems()
      if (!next.length) return
      setItems(next)
      if (!visible) open()
      else if (!job.current) {
        warn('')
        finish([])
      }
    }
    if (bridge) {
      receive()
      window.addEventListener('lc-incoming', receive)
      return () => window.removeEventListener('lc-incoming', receive)
    }
  }, [visible, start])
  useEffect(() => () => job.current?.abort(), [])
  useEffect(() => {
    if (!visible) return
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [visible])
  useEffect(() => {
    if (!visible || !permission) return
    const ac = new AbortController()
    setFolders(null)
    api('list?' + new URLSearchParams({ path }), null, ac.signal)
      .then(({ results }) => {
        if (!ac.signal.aborted)
          setFolders([
            ...(path === '0' ? places.slice(1) : []),
            ...results.filter((f) => f.dir).sort((a, b) => folderSort.compare(a.name, b.name)),
          ])
      })
      .catch((e) => {
        if (!ac.signal.aborted && e.name !== 'AbortError') warn(e.message)
      })
    return () => ac.abort()
  }, [visible, path, permission])
  function navigate(dest) {
    warn('')
    create(false)
    rename('')
    setPath(dest)
  }
  function dismiss() {
    if (working) return
    for (const item of items) if (item.id) bridge.remove(item.id)
    setItems([])
    show(false)
    rename('')
    finish([])
  }
  async function mkdir(e) {
    e.preventDefault()
    if (working || !name.trim()) return
    setWorking(true)
    warn('')
    try {
      const dir = await api(
        'mkdir?' + new URLSearchParams({ path }),
        { name: name.trim() },
        undefined,
        target ? { 'X-LC-Target': target } : {},
      )
      navigate(dir.path)
      onSaved(dir.path, items.length === 0)
    } catch (e) {
      warn(e.message)
    } finally {
      setWorking(false)
    }
  }
  async function send() {
    if (working || !items.length) return
    if (window.LibraryTasks && bridge && target) {
      for (const item of items) {
        if (!bridge.enqueue(item.id, target, path)) {
          setItems(nativeItems())
          warn('Could not queue this file. Select it again.')
          return
        }
      }
      setItems([])
      show(false)
      finish([])
      window.dispatchEvent(new Event('lc-queued'))
      return
    }
    const task = new AbortController()
    job.current = task
    setWorking(true)
    warn('')
    const saved = []
    try {
      for (const item of items) {
        if (task.signal.aborted) break
        const update = (sent) =>
          report({ sent, size: item.size, name: item.name, index: saved.length + 1, total: items.length })
        update(0)
        const result = await upload(item, target, path, update, task.signal)
        saved.push(result.name)
        setItems((current) => current.filter((x) => (item.id ? x.id !== item.id : x !== item)))
      }
      if (saved.length === items.length && !nativeItems().length) finish(saved)
    } catch (e) {
      warn((saved.length ? saved.length + ' saved. ' : '') + e.message)
    } finally {
      if (saved.length) onSaved(path, false)
      job.current = null
      report(null)
      setWorking(false)
    }
  }
  return (
    <>
      <button className="primary uploadOpen" onClick={open}>
        <Upload size={17} />
        Upload
      </button>
      {visible && (
        <dialog
          aria-label="Upload to laptop"
          className="transfer"
          ref={dialog}
          onCancel={(e) => {
            e.preventDefault()
            dismiss()
          }}
          onClick={(e) => {
            if (e.target === dialog.current) dismiss()
          }}
        >
          <header>
            <h2>{done.length ? 'Upload complete' : 'Upload to laptop'}</h2>
            {!working && (
              <IconBtn label="Close" onClick={dismiss}>
                <X size={20} />
              </IconBtn>
            )}
          </header>
          <div className="transferBody">
            <button
              className="destination"
              disabled={!changeLaptop || working || !!done.length}
              onClick={changeLaptop}
            >
              <Laptop size={22} />
              <div>
                <b>{host}</b>
                <small>{device?.name || 'This computer'}</small>
              </div>
              {changeLaptop && !done.length && <span>Switch</span>}
            </button>
            {done.length ? (
              <div className="sentFiles" role="status">
                <Check size={36} />
                <b>{done.length === 1 ? done[0] : done.length + ' files'} saved</b>
                <small>{label}</small>
                <button
                  className="primary"
                  onClick={() => {
                    dismiss()
                    onSaved(path, true)
                  }}
                >
                  Open folder
                </button>
              </div>
            ) : !permission ? (
              <p>
                On the laptop, turn on <b>Allow uploads and new folders</b> for this phone under Paired
                devices. This screen will update automatically.
              </p>
            ) : progress ? (
              <div className="sentFiles" role="status">
                <CloudUpload size={30} />
                <b>{progress.name}</b>
                <progress
                  max={progress.size > 0 ? progress.size : 1}
                  value={progress.size > 0 ? progress.sent : undefined}
                />
                <small>
                  File {progress.index} of {progress.total} · {bytes(progress.sent)}
                  {progress.size > 0 ? ' of ' + bytes(progress.size) : ''}
                </small>
                <small>Saving to {label}</small>
                <button className="stop" onClick={() => job.current?.abort()}>
                  Cancel upload
                </button>
              </div>
            ) : (
              <>
                <input
                  hidden
                  ref={picker}
                  aria-label="Select files"
                  type="file"
                  multiple
                  onChange={(e) => {
                    const files = Array.from(e.target.files)
                    setItems((current) => current.concat(files))
                    e.target.value = ''
                    warn('')
                  }}
                />
                <button
                  className={items.length ? 'addMore' : 'pickFiles'}
                  disabled={working}
                  onClick={() => (bridge ? bridge.choose() : picker.current.click())}
                >
                  {items.length ? <Plus size={17} /> : <CloudUpload size={24} />}
                  {items.length ? 'Add more files' : 'Choose files'}
                </button>
                {!!items.length && (
                  <div className="picked">
                    {items.map((item, i) => (
                      <div key={item.id || i}>
                        <File size={16} />
                        <b>{item.name}</b>
                        <small>{item.size >= 0 ? bytes(item.size) : ''}</small>
                        <IconBtn
                          label={'Remove ' + item.name}
                          onClick={() => {
                            if (item.id) bridge.remove(item.id)
                            setItems(items.filter((_, j) => j !== i))
                          }}
                        >
                          <X size={15} />
                        </IconBtn>
                      </div>
                    ))}
                  </div>
                )}
                <div className="folderTitle">
                  <b>Save to</b>
                  <button
                    disabled={working}
                    onClick={() => {
                      create(!creating)
                      warn('')
                    }}
                  >
                    <FolderPlus size={17} />
                    New folder
                  </button>
                </div>
                <div className="folderPath">
                  {path !== '0' && (
                    <IconBtn
                      label="Parent folder"
                      onClick={() => navigate(parts.length > 1 ? parts.slice(0, -1).join('/') : '0')}
                    >
                      <ArrowUp size={18} />
                    </IconBtn>
                  )}
                  <b>{label}</b>
                </div>
                {creating ? (
                  <form onSubmit={mkdir}>
                    <input
                      autoFocus
                      aria-label="Folder name"
                      placeholder="Folder name"
                      disabled={working}
                      value={name}
                      onChange={(e) => rename(e.target.value)}
                    />
                    <button className="primary" disabled={working || !name.trim()}>
                      Create
                    </button>
                  </form>
                ) : (
                  <div className="destFolders" key={path}>
                    {folders?.map((f) => (
                      <button key={f.path} onClick={() => navigate(f.path)}>
                        <Folder size={19} />
                        <span>{f.name}</span>
                        <ChevronRight size={17} />
                      </button>
                    ))}
                    {!folders?.length && <small>{folders ? 'No subfolders' : 'Loading folders…'}</small>}
                  </div>
                )}
                {error && <p role="alert">{error}</p>}
                {!creating && (
                  <button
                    className="primary sendFiles"
                    disabled={!items.length || !folders || working}
                    onClick={send}
                  >
                    <Upload size={17} />
                    {items.length
                      ? 'Upload ' + items.length + (items.length === 1 ? ' file' : ' files')
                      : 'Upload here'}
                  </button>
                )}
                {!creating && (
                  <small className="copyHint">A duplicate gets a new name. Both copies are kept.</small>
                )}
              </>
            )}
          </div>
        </dialog>
      )}
    </>
  )
}
