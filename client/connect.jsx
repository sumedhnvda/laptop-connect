import { DeskSettings, ConnectionArt, DesktopTrash, DesktopTour, GuideButton } from './desktop'
import React, { useEffect, useState } from 'react'
import {
  Smartphone,
  Laptop,
  Check,
  Copy,
  QrCode,
  RefreshCw,
  X,
  LoaderCircle,
  ChevronRight,
  Power,
  Info,
  LockKeyhole,
  ArrowUpRight,
} from 'lucide-react'
import { Brand, Loading, api, IconBtn } from './common'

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
            ? 'Open Foldway from your applications menu to manage access.'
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

export function Console() {
  const [state, set] = useState(null),
    [problem, warn] = useState(''),
    [busy, lock] = useState(false),
    [copied, copy] = useState(false)
  const [invite, invitePhone] = useState(false)
  const [selection, choose] = useState(null)
  const [install, showInstall] = useState(false)
  const [uploadGrant, grant] = useState(null)
  const [tour, showTour] = useState(() => {
    if (typeof navigator !== 'undefined' && navigator.webdriver) return false
    try {
      return localStorage.getItem('lc.desktopGuideSeen') !== '1'
    } catch {
      return false
    }
  })
  function closeTour() {
    showTour(false)
    try {
      localStorage.setItem('lc.desktopGuideSeen', '1')
    } catch {}
  }
  async function action(action, key) {
    lock(true)
    try {
      set(await api('control', { action, key, uploads: action === 'allow' && uploadGrant === key }))
      warn('')
    } catch (e) {
      warn(e.message || 'Unable to reach Foldway. Open it again from Applications.')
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
      if (document.hidden) {
        timer = setTimeout(poll, 1000)
        return
      }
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
        if (active) warn('Reopen Foldway to reconnect.')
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
  const { host, roots, phase, qr, expires, link, devices, message } = state
  const running = phase === 'on',
    starting = phase === 'starting'
  const selected = phase === 'off' && !state.saved ? selection || state.mode : state.mode
  const app = selected === 'app',
    browser = selected === 'private'
  const { approval, permission, account, login } = state
  const displayName = state.detail
    ?.replace(/^laptop-connect(?=-|$)/, 'foldway')
    .replace(/^lc-server-/, 'foldway-server-')
  const connected = running && devices.length > 0 && !link && !approval
  const step = connected ? 2 : running ? 1 : 0
  const installing = browser && install && !approval && !connected
  function instructions() {
    if (state.unavailable)
      return [
        'Check shared folders',
        'A selected location is missing. Reconnect it or change your selection in Edit folders.',
      ]
    if (invite && connected && app)
      return [
        'Pair another phone',
        'Open Foldway on another Android phone, sign in with the same account and select ' +
          (displayName || host) +
          '. Compare the codes here.',
      ]
    if (installing)
      return [
        'Get Tailscale on your phone',
        'Scan this code to download Tailscale. Sign in with the same account you use on this laptop.',
      ]
    if (approval)
      return ['Do the codes match?', 'Only approve if you see these six digits in Foldway on your phone.']
    if (connected)
      return [
        devices.length > 1 ? devices.length + ' phones paired' : 'Phone connected',
        'Keep this computer awake and online. You can close this window.',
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
            Open Foldway on your phone, sign in with the same account and tap{' '}
            <b>{displayName || 'foldway'}</b>.
          </>,
        ]
      if (!link) return ['Ready to pair', 'Get a fresh pairing code to continue.']
      return [
        'Scan to connect',
        'Sign in to the Tailscale app on your phone with the same account. Then scan this code with your camera.',
      ]
    }
    if (state.saved) return ['Welcome back', 'Start sharing again to reconnect your paired phone.']
    if (app)
      return [
        'Connect your phone',
        'Review your shared folders below, then connect your Android phone with your personal Tailscale account.',
      ]
    return [
      'iPhone or browser',
      'Use the Tailscale app on your phone and sign in with the same account on both devices. We’ll prepare a private QR code.',
    ]
  }
  const [title, description] = instructions()
  const ttl = Math.max(0, Math.ceil((expires - Date.now()) / 1000))
  return (
    <main className={'console desk ' + (connected ? 'isPaired' : '')}>
      <header>
        <Brand />
        <div className="deskActions">
          <GuideButton onClick={() => showTour(true)} />
          <DesktopTrash key={JSON.stringify(roots)} />
          {phase !== 'off' && (
            <button
              className="light power"
              disabled={busy}
              onClick={() => {
                if (
                  running &&
                  devices.length &&
                  !window.confirm(
                    'Stop sharing and forget all paired phones? You will need to pair them again.',
                  )
                )
                  return
                showInstall(false)
                invitePhone(false)
                action('stop')
              }}
            >
              <Power />
              {running ? 'Stop sharing' : 'Cancel'}
            </button>
          )}
        </div>
      </header>
      <section className="setup">
        <div className="copy">
          <span className={'deviceTag ' + (running ? 'live' : '')}>
            <Laptop size={17} />
            {host}
            <i />
            {running ? 'Sharing' : starting ? 'Connecting' : 'Sharing off'}
          </span>

          <h1 aria-live="polite">{title}</h1>
          <p>{description}</p>
          {account && (
            <div className="account">
              <Check size={16} />
              {account}
            </div>
          )}
          {connected && app && (
            <button className="light" onClick={() => invitePhone(!invite)}>
              <Smartphone />
              {invite ? 'Done' : 'Pair another phone'}
            </button>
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
              <button
                className="primary"
                disabled={busy || state.unavailable}
                onClick={() => action('start', selected)}
              >
                {app ? <Smartphone /> : <QrCode />}
                {app && !state.saved ? 'Connect Android' : 'Start sharing'}
              </button>
              {state.privateAvailable && !state.saved && (
                <div className="alternate">
                  <button onClick={() => choose(app ? 'private' : 'app')}>
                    {app ? 'iPhone or browser' : 'Use Android app'}
                    <ChevronRight size={16} />
                  </button>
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
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  invitePhone(false)
                  action('allow', approval.key)
                }}
              >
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
              {copied ? 'Pairing link copied' : 'Copy browser pairing link'}
            </button>
          )}
          {running && !app && !link && !approval && !installing && (
            <button className="primary" onClick={() => action('renew')}>
              <QrCode />
              Pair a phone
            </button>
          )}
          {running && link && !approval && !installing && (
            <small className="linkHelp">
              This is the same invitation as the QR code. Open it on your own phone to pair once within five
              minutes. Anyone able to use it can access your shared folders.
            </small>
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
            <ConnectionArt live={running} />
          )}
          {!link && !installing && !connected && <Steps step={step} />}
        </div>
      </section>
      <section className="settings">
        {running && (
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
              <label className="deskSwitch">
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
        <DeskSettings
          state={state}
          action={action}
          busy={busy}
          update={(value) => {
            set(value)
            warn('')
            invitePhone(false)
            choose(null)
            showInstall(false)
          }}
        />
        <div className="note">
          <Info size={18} />
          <span>
            {app
              ? 'Only phones you approve can access shared folders. Change permissions for each phone above.'
              : 'Your phone needs the Tailscale app. Keep pairing codes private.'}
          </span>
        </div>
      </section>
      <DesktopTour open={tour} close={closeTour} />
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
