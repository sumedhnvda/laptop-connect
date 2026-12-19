import React, { useState, useEffect, useRef } from 'react'
import {
  Upload,
  FolderPlus,
  ChevronRight,
  Folder,
  Laptop,
  X,
  ArrowUp,
  ArrowLeft,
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

export function UploadFlow({ showButton, start, places, host, device, changeLaptop, permission, onSaved }) {
  const dialog = useRef(),
    picker = useRef(),
    job = useRef()
  const trail = useRef([])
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
  const [destination, chooseDestination] = useState(false)
  const [folderOnly, createOnly] = useState(false)
  const count = items.length + (items.length === 1 ? ' file' : ' files')
  const target = device?.id
  const parts = path.split('/')
  const label = [places[parts[0]]?.name, ...parts.slice(1)].join(' / ')
  function open(hasFiles = false) {
    trail.current = []
    chooseDestination(hasFiles)
    createOnly(false)
    rename('')
    setFolders(null)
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
      if (!visible) open(true)
      else if (!job.current) {
        chooseDestination(true)
        createOnly(false)
        create(false)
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
    if (!visible || !permission || !destination) return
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
  }, [visible, path, permission, destination])
  function navigate(dest, remember = true) {
    if (remember && dest !== path) {
      if (trail.current.at(-1) === dest) trail.current.pop()
      else trail.current.push(path)
    }
    warn('')
    create(false)
    rename('')
    if (dest !== path) setFolders(null)
    setPath(dest)
  }
  function editFiles() {
    chooseDestination(false)
    create(false)
    rename('')
    createOnly(false)
    warn('')
  }
  function back() {
    if (working) return
    if (creating && !folderOnly) {
      create(false)
      rename('')
      warn('')
    } else if (destination && permission && !done.length) {
      if (trail.current.length && !folderOnly) navigate(trail.current.pop(), false)
      else editFiles()
    } else dismiss()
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
      if (folderOnly) show(false)
      onSaved(dir.path, folderOnly)
    } catch (e) {
      warn(e.message)
    } finally {
      setWorking(false)
    }
  }
  async function send() {
    if (working || !items.length || !destination || !folders || !permission) return
    if (window.LibraryTasks && bridge && target) {
      for (const item of items) {
        if (!bridge.enqueue(item.id, target, path)) {
          setItems(nativeItems())
          if (!nativeItems().length) chooseDestination(false)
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
      {showButton && (
        <button
          className="primary uploadOpen"
          onClick={() => {
            open()
            if (permission && bridge) bridge.choose()
          }}
        >
          <Upload size={17} />
          Upload
        </button>
      )}
      {visible && (
        <dialog
          aria-label="Upload to laptop"
          className="transfer"
          ref={dialog}
          onCancel={(e) => {
            e.preventDefault()
            back()
          }}
          onClick={(e) => {
            if (e.target === dialog.current && !items.length) dismiss()
          }}
        >
          <header>
            {destination && !working && permission && !done.length && (
              <IconBtn label="Back" onClick={back}>
                <ArrowLeft size={20} />
              </IconBtn>
            )}
            <h2>
              {done.length
                ? 'Upload complete'
                : progress
                  ? 'Uploading'
                  : !permission
                    ? 'Uploads are off'
                    : destination
                      ? 'Choose a folder'
                      : items.length
                        ? 'Selected files'
                        : 'Upload files'}
            </h2>
            {!working && (
              <IconBtn label="Close" onClick={dismiss}>
                <X size={20} />
              </IconBtn>
            )}
          </header>
          <div className="transferBody">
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
            ) : !permission && !progress ? (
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
                {!destination ? (
                  <>
                    <input
                      hidden
                      ref={picker}
                      aria-label="Select files"
                      type="file"
                      multiple
                      onChange={(e) => {
                        const files = Array.from(e.target.files)
                        if (!files.length) return
                        setItems((current) => current.concat(files))
                        chooseDestination(true)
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
                    {!items.length && (
                      <p className="wsSubEmpty">
                        No files selected yet. Pick files first, then choose a folder on {host}.
                      </p>
                    )}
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
                    {items.length ? (
                      <button className="primary sendFiles" onClick={() => chooseDestination(true)}>
                        Choose destination <ChevronRight size={18} />
                      </button>
                    ) : (
                      <button
                        className="addMore"
                        onClick={() => {
                          createOnly(true)
                          chooseDestination(true)
                          create(true)
                        }}
                      >
                        <FolderPlus size={18} />
                        New folder
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {!folderOnly && (
                      <button className="uploadSummary" onClick={editFiles} disabled={working || creating}>
                        <File size={18} />
                        <b>{items.length === 1 ? items[0].name : count + ' selected'}</b>
                        <span>Edit</span>
                      </button>
                    )}
                    <div className="folderTitle">
                      <button
                        className="uploadHost"
                        disabled={!changeLaptop || working}
                        onClick={changeLaptop}
                      >
                        <Laptop size={18} />
                        <b>{host}</b>
                        {changeLaptop && <span>Switch</span>}
                      </button>
                      <button
                        disabled={working}
                        onClick={() => {
                          if (creating && folderOnly) return back()
                          create(!creating)
                          warn('')
                          rename('')
                        }}
                      >
                        {creating ? (
                          'Cancel'
                        ) : (
                          <>
                            <FolderPlus size={17} />
                            New folder
                          </>
                        )}
                      </button>
                    </div>
                    <div className="folderPath">
                      {!creating && path !== '0' && (
                        <IconBtn
                          label="Parent folder"
                          disabled={working}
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
                        {!folders?.length && (
                          <small>
                            {folders
                              ? 'No subfolders here — you can upload directly into this folder.'
                              : 'Loading folders…'}
                          </small>
                        )}
                      </div>
                    )}
                    {!creating && !folderOnly && (
                      <button
                        className="primary sendFiles"
                        disabled={!items.length || !folders || working}
                        onClick={send}
                      >
                        <Upload size={17} />
                        Upload {count} here
                      </button>
                    )}
                  </>
                )}
                {error && <p role="alert">{error}</p>}
              </>
            )}
          </div>
        </dialog>
      )}
    </>
  )
}
