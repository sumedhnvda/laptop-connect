import React, { useEffect, useState } from 'react'
import {
  Smartphone,
  Laptop,
  Plus,
  Check,
  Copy,
  QrCode,
  RefreshCw,
  X,
  LoaderCircle,
  ChevronRight,
  FolderOpen,
  Power,
  Info,
  LockKeyhole,
  Globe,
  ArrowUpRight,
} from 'lucide-react'
import { Brand, Loading, api, IconBtn, date } from './common'

export function Gate({ admin, error, pair }) {
  const [link, setLink] = useState('')
  return (
    <main className="solo">
      <div className="login">
        <Brand />
        <div className="bigicon">{admin ? <Laptop /> : <QrCode />}</div>
        <h1>{admin ? 'Open on your laptop' : 'Connect your phone'}</h1>
        <p>
          {admin
            ? 'Open Laptop Connect from your applications menu to manage access.'
            : 'Choose iPhone or browser on your laptop, then scan the pairing code with your camera.'}
        </p>
        {error && <p role="alert">{error}</p>}
        {!admin && (
          <details>
            <summary>Use a one-time link instead</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                pair(link)
              }}
            >
              <input
                value={link}
                placeholder="One-time link"
                aria-label="One-time link"
                onChange={(e) => setLink(e.target.value)}
                required
                type="url"
                autoComplete="off"
              />
              <button className="primary">Connect</button>
            </form>
          </details>
        )}
      </div>
    </main>
  )
}
export function Illustration() {
  return (
    <svg className="devices" viewBox="0 0 420 250" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="metal" x2="0.4" y2="1">
          <stop stopColor="#587770" />
          <stop offset="1" stopColor="#163933" />
        </linearGradient>
        <linearGradient id="paper" x2=".5" y2="1">
          <stop stopColor="#77d8aa" />
          <stop offset="1" stopColor="#14a47c" />
        </linearGradient>
      </defs>
      <ellipse cx="202" cy="213" rx="169" ry="8" fill="#a1c9b9" opacity=".4" />
      <rect
        x="57"
        y="51"
        width="239"
        height="153"
        rx="12"
        fill="url(#metal)"
        stroke="#1a3933"
        strokeWidth="2"
      />
      <rect x="65" y="59" width="223" height="138" rx="6" fill="#fafffd" />
      <path d="M38 201h277v4q-4 8-15 8H53q-11 0-15-8z" fill="#7e9d96" />
      <path d="M38 201h277v3H38zM150 204h51l-4 4h-43z" fill="#cce0d9" />
      <rect x="77" y="73" width="49" height="110" rx="4" fill="#e6f2ed" />
      {[0, 1, 2, 3].map((i) => (
        <path
          key={i}
          d={'M86 ' + (90 + i * 15) + 'h27'}
          stroke={i ? '#c3dbd3' : '#63b699'}
          strokeWidth="5"
          strokeLinecap="round"
        />
      ))}
      <path d="M154 152V98q0-6 7-6h18l10 10h37q6 0 6 6v44" fill="#087359" />
      <path d="M161 111h66v35h-66z" fill="#f8fffa" />
      <path d="M163 118h70q7 0 5 6l-6 29q-1 5-7 5h-66q-6 0-5-6l4-28q1-6 5-6" fill="url(#paper)" />
      <path
        d="M212 85q63-106 131-15"
        stroke="#299b7f"
        strokeWidth="2.5"
        strokeDasharray="5 7"
        strokeLinecap="round"
      />
      <path
        d="m331 67 13 5 2-14"
        stroke="#299b7f"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect
        x="282"
        y="79"
        width="79"
        height="140"
        rx="15"
        fill="url(#metal)"
        stroke="#133932"
        strokeWidth="2"
      />
      <rect x="287" y="84" width="69" height="129" rx="11" fill="white" />
      <path d="M310 88h22" stroke="#193e36" strokeWidth="5" strokeLinecap="round" />
      <rect x="294" y="103" width="54" height="32" rx="5" fill="#e3f3eb" />
      <path
        d="m310 119 8 7 14-15"
        stroke="#0d966c"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {['#86b6fc', '#f09a86', '#70c6a5'].map((c, i) => (
        <g key={c} transform={'translate(295 ' + (145 + i * 18) + ')'}>
          <rect width="11" height="11" rx="3" fill={c} />
          <path d="M19 5h29" stroke="#ccdcd7" strokeWidth="5" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  )
}

export function Console({ browse }) {
  const [state, set] = useState(null),
    [problem, warn] = useState(''),
    [busy, lock] = useState(false),
    [copied, copy] = useState(false)
  const [selection, choose] = useState(null)
  const [install, showInstall] = useState(false)
  const [uploadGrant, grant] = useState(null)
  async function action(action, key) {
    lock(true)
    try {
      set(await api('control', { action, key, uploads: action === 'allow' && uploadGrant === key }))
      warn('')
    } catch (e) {
      warn(e.message || 'Unable to reach Laptop Connect. Open it again from Applications.')
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    if (busy) return
    let active = true
    let timer
    let inFlight = false
    let hadPollError = false
    async function poll() {
      if (!active || inFlight) return
      inFlight = true
      clearTimeout(timer)
      try {
        const value = await api('control', null, AbortSignal.timeout(8000))
        if (active) {
          set(value)
          if (hadPollError) {
            hadPollError = false
            warn('')
          }
        }
      } catch {
        hadPollError = true
        if (active) warn('Reopen Laptop Connect to reconnect.')
      } finally {
        inFlight = false
        if (active) timer = setTimeout(poll, 1000)
      }
    }
    const wake = () => {
      if (!document.hidden) poll()
    }
    poll()
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [busy])
  if (!state) return problem ? <Gate admin error={problem} /> : <Loading />
  const { host, roots, phase, qr, expires, link, devices, message, fixed } = state
  const running = phase === 'on',
    starting = phase === 'starting'
  const selected = phase === 'off' && !state.saved ? selection || state.mode : state.mode
  const app = selected === 'app',
    browser = selected === 'private',
    persistent = app || browser
  const { approval, permission, account, login } = state
  const connected = running && devices.length > 0 && !link && !approval
  const step = connected ? 2 : running ? 1 : 0
  const installing = browser && install && !approval && !connected
  function instructions() {
    if (installing)
      return [
        'Get Tailscale on your phone',
        'Scan this code to download Tailscale. Sign in with the same account you use on this laptop.',
      ]
    if (approval)
      return [
        'Do the codes match?',
        'Only approve if you see these six digits in Laptop Connect on your phone.',
      ]
    if (connected)
      return [
        devices.length > 1 ? devices.length + ' phones paired' : 'Phone connected',
        'Open Laptop Connect on your phone to browse your files. Keep this laptop awake and online.',
      ]
    if (starting) {
      if (permission)
        return [
          'Allow browser access',
          permission.endsWith('/admin/dns')
            ? 'Turn on MagicDNS and HTTPS certificates in Tailscale. This window will update automatically.'
            : 'Approve private HTTPS access in Tailscale. This window will update automatically.',
        ]
      if (login)
        return [
          'Sign in on this laptop',
          'Sign in with the personal account you’ll use on your phone. Setup continues here automatically.',
        ]
      return ['Getting ready…', 'Keep this window open while we connect.']
    }
    if (running) {
      if (app)
        return [
          'Open the Android app',
          <>
            Open Laptop Connect on your phone, sign in with the same account and tap{' '}
            <b>{state.detail || 'laptop-connect'}</b>.
          </>,
        ]
      if (!link) return ['Ready to pair', 'Get a fresh pairing code to continue.']
      return [
        'Scan to connect',
        browser
          ? 'Sign in to the Tailscale app on your phone with the same account. Then scan this code with your camera.'
          : 'Use your phone camera to scan the code and open the link.',
      ]
    }
    if (state.saved) return ['Welcome back', 'Start sharing again to reconnect your paired phone.']
    if (app)
      return [
        'Connect your phone',
        'Browse files, photos and videos on Android, even away from home. We’ll guide you through a private sign-in.',
      ]
    if (browser)
      return [
        'iPhone or browser',
        'Use the Tailscale app on your phone and sign in with the same account on both devices. We’ll prepare a private QR code.',
      ]
    if (fixed) return ['Connect your phone', 'Connect with your configured address.']
    return [
      'Quick link',
      'Temporary Cloudflare access for testing. Choose Android or browser for videos and large downloads.',
    ]
  }
  const [title, description] = instructions()
  const ttl = Math.max(0, Math.ceil((expires - Date.now()) / 1000))
  return (
    <main className="console">
      <header>
        <Brand />
        <button className="light" onClick={browse}>
          <FolderOpen />
          Browse files
          <ChevronRight size={16} />
        </button>
      </header>
      <section className="setup">
        <div className="copy">
          <span className={'deviceTag ' + (running ? 'live' : '')}>
            <Laptop size={17} />
            {host}
            <i />
            {running ? 'Sharing' : starting ? 'Connecting' : 'Private'}
          </span>

          <h1 aria-live="polite">{title}</h1>
          <p>{description}</p>
          {account && (
            <div className="account">
              <Check size={16} />
              {account}
            </div>
          )}
          {browser && !approval && !connected && !starting && (
            <div className="alternate installHelp">
              <button
                onClick={() => {
                  showInstall(!install)
                  if (install && running && !link) action('renew')
                }}
              >
                <Smartphone size={17} />
                {installing ? 'I have Tailscale' : 'Get Tailscale on my phone'}
                <ChevronRight size={16} />
              </button>
            </div>
          )}
          {!installing && (login || permission) && (
            <a className="primary" href={permission || login} target="_blank" rel="noreferrer">
              {permission ? 'Allow browser access' : 'Sign in to Tailscale'}
              <ArrowUpRight />
            </a>
          )}
          {!installing && !running && !starting && (
            <>
              <button className="primary" disabled={busy} onClick={() => action('start', selected)}>
                {app ? <Smartphone /> : <QrCode />}
                {app && !state.saved ? 'Connect Android' : 'Start sharing'}
              </button>
              {state.privateAvailable && !fixed && !state.saved && (
                <div className="alternate">
                  <button onClick={() => choose(app ? 'private' : 'app')}>
                    {app ? 'iPhone or browser' : 'Use Android app'}
                    <ChevronRight size={16} />
                  </button>
                  {browser && (
                    <button onClick={() => choose('quick')}>
                      <Globe size={15} />
                      Quick link
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {approval && !approval.approved && (
            <label className="uploadPermission">
              <input
                type="checkbox"
                checked={uploadGrant === approval.key}
                onChange={(e) => grant(e.target.checked ? approval.key : null)}
              />
              Allow uploads and new folders
            </label>
          )}
          {approval && !approval.approved && (
            <div className="decision">
              <button className="primary" disabled={busy} onClick={() => action('allow', approval.key)}>
                <Check />
                Approve phone
              </button>
              <button className="light" disabled={busy} onClick={() => action('deny', approval.key)}>
                Decline
              </button>
            </div>
          )}
          {approval?.approved && (
            <div className="account">
              <LoaderCircle size={16} className="spin" />
              Finishing pairing…
            </div>
          )}
          {running && app && !approval && !connected && (
            <div className="account">
              <LoaderCircle className="spin" size={16} />
              Waiting for your phone…
            </div>
          )}
          {state.saved && (
            <button className="stop" disabled={busy} onClick={() => action('forget')}>
              Forget phones
            </button>
          )}
          {running && link && !approval && !installing && (
            <button
              className="light"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link)
                  copy(true)
                  setTimeout(() => copy(false), 2000)
                } catch {
                  warn('Use the QR code to connect.')
                }
              }}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? 'Copied' : 'Copy one-time link'}
            </button>
          )}
          {running && !app && !link && !approval && !installing && (
            <button className="primary" onClick={() => action('renew')}>
              <QrCode />
              Pair a phone
            </button>
          )}
          {phase !== 'off' && (
            <button
              className="stop"
              disabled={busy}
              onClick={() => {
                showInstall(false)
                action('stop')
              }}
            >
              <Power />
              {running ? 'Stop sharing' : 'Cancel'}
            </button>
          )}
          {(message || problem) && <p role="alert">{message || problem}</p>}
        </div>
        <div className="art">
          {installing ? (
            <div className="qr">
              <img src="/tailscale.png" alt="Download Tailscale" />
              <span>Download only · No files shared by this code</span>
            </div>
          ) : approval ? (
            <div className="match">
              <Smartphone />
              <span>{approval.label || 'Check both screens'}</span>
              <strong>
                {approval.code.slice(0, 3)} {approval.code.slice(3)}
              </strong>
              <small>
                Expires in {Math.max(0, Math.ceil((approval.expires - Date.now()) / 1000))} seconds
              </small>
            </div>
          ) : link ? (
            <div className="qr">
              <img src={qr} alt="One-time pairing code" />
              <span>
                Single use · {Math.floor(ttl / 60)}:{String(ttl % 60).padStart(2, '0')} left
              </span>
              <div>
                <IconBtn label="New code" onClick={() => action('renew')}>
                  <RefreshCw size={17} />
                </IconBtn>
                <IconBtn label="Cancel code" onClick={() => action('cancel')}>
                  <X size={19} />
                </IconBtn>
              </div>
            </div>
          ) : (
            <Illustration />
          )}
          {persistent && !link && !installing && <Steps step={step} />}
        </div>
      </section>
      <section className="settings">
        {running && (persistent || fixed) && (
          <div className="setting connection">
            <span className="tile">
              <LockKeyhole />
            </span>
            <div>
              <b>{app ? 'Private Android connection' : state.address}</b>
              <small>
                {state.stable
                  ? 'Phones stay paired for up to 30 days. Stop sharing forgets all phones.'
                  : 'Additional drives selected. Pairing lasts for this session.'}
              </small>
            </div>
            {devices.length > 0 && state.stable && (
              <label>
                <input
                  type="checkbox"
                  checked={state.resume}
                  disabled={busy}
                  onChange={(e) => action('resume', e.target.checked)}
                />
                Resume sharing at login
              </label>
            )}
          </div>
        )}
        <div className="folders-head">
          <h2>Shared folders</h2>
          {phase === 'off' && (
            <button className="light" disabled={busy} onClick={() => action('add')}>
              <Plus />
              Add folder
            </button>
          )}
        </div>
        {roots.map((root, i) => (
          <div className="setting" key={root}>
            <span className="tile">
              <FolderOpen />
            </span>
            <div>
              <b>{root}</b>
              <small>Key stores and private app folders excluded</small>
            </div>
            {i >= state.defaultCount && phase === 'off' && (
              <button className="stop" disabled={busy} onClick={() => action('remove', i)}>
                Remove
              </button>
            )}
          </div>
        ))}
        <h2>
          Paired devices <em>{devices.length}</em>
        </h2>
        {!devices.length && (
          <div className="setting">
            <span className="tile">
              <Smartphone />
            </span>
            <div>
              <b>No phones paired</b>
              <small>Devices will appear here when they connect.</small>
            </div>
          </div>
        )}
        {devices.map((d) => (
          <div className="setting" key={d.key}>
            <span className="tile">
              <Smartphone />
            </span>
            <div>
              <b>{d.name}</b>
              <small>
                Paired {date(d.since)} · Last active {date(d.last)}
              </small>
            </div>
            {persistent && (
              <label className="uploadPermission">
                <input
                  type="checkbox"
                  checked={d.uploads}
                  disabled={busy}
                  onChange={(e) => action('uploads', { device: d.key, enabled: e.target.checked })}
                />
                Allow uploads and new folders
              </label>
            )}
            {persistent && (
              <label className="uploadPermission">
                <input
                  type="checkbox"
                  checked={!!d.manage}
                  disabled={busy}
                  onChange={(e) => action('manage', { device: d.key, enabled: e.target.checked })}
                />
                Allow rename, move, trash and restore
              </label>
            )}
            <button className="stop" onClick={() => action('revoke', d.key)}>
              Disconnect
            </button>
          </div>
        ))}
        <div className="note">
          <Info size={18} />
          <span>
            {app
              ? 'Each device uses your own Tailscale account. Only phones you approve can open these folders.'
              : browser
                ? 'Your phone needs the Tailscale app. Keep pairing codes private.'
                : fixed
                  ? 'Keep your pairing code private.'
                  : 'Cloudflare handles traffic for temporary links. Keep the pairing code private.'}
          </span>
        </div>
      </section>
    </main>
  )
}
export function Steps({ step }) {
  return (
    <ol className="steps" aria-label="Pairing progress">
      {['Sign in', 'Pair phone', 'Ready'].map((title, i) => (
        <li key={title} aria-current={i === step ? 'step' : undefined} className={i <= step ? 'active' : ''}>
          <i>{i < step || step === 2 ? <Check size={14} /> : i + 1}</i>
          {title}
        </li>
      ))}
    </ol>
  )
}
