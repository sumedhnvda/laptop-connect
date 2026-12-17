import { OfflineAccess } from './workspace'
import React, { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, ChevronRight, Laptop, LoaderCircle, LockKeyhole, RefreshCw } from 'lucide-react'
import { Brand, Loading, api } from './common'
import { Steps, Illustration } from './connect'

async function native(route, data, timeoutMs = 5000) {
  const r = await fetch('/native/' + route, {
    signal: AbortSignal.timeout(timeoutMs),
    ...(data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {}),
  })
  if (!r.ok) throw Error('Couldn’t reach this device. Please try again.')
  return r.json()
}
const claimId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('')

export function Phone({ Browser, web = false }) {
  const [network, setNetwork] = useState(web ? { phase: 'ready' } : undefined)
  const [session, open] = useState()
  const [pending, setPending] = useState()
  const [problem, warn] = useState('')
  const [busy, setBusy] = useState(false)
  const [finished, finish] = useState(false)
  const last = useRef(localStorage.getItem('lc.laptop'))
  const phase = network?.phase
  const ready = phase === 'ready'
  const choices = network?.laptops || []

  function accept(status, id, showSuccess, known) {
    if (!web) window.LibraryTasks?.select(id, status.grant || '')
    if (!status.authorized) throw Error('Choose your laptop again to reconnect.')
    if (!web) localStorage.setItem('lc.laptop', id)
    if (!web) localStorage.setItem('lc.host.' + id, status.host)
    open({ ...status, device: web ? null : known || network?.laptops?.find((l) => l.id === id) || { id } })
    setPending(null)
    if (showSuccess) finish(true)
  }
  useEffect(() => {
    if (!finished) return
    const timer = setTimeout(() => finish(false), 1050)
    return () => clearTimeout(timer)
  }, [finished])
  useEffect(() => {
    const reset = () => {
      last.current = null
      localStorage.removeItem('lc.laptop')
      open(null)
      warn('This phone was disconnected. Tap the laptop to pair again.')
    }
    window.addEventListener('unpaired', reset)
    return () => window.removeEventListener('unpaired', reset)
  }, [])

  async function run(callback) {
    setBusy(true)
    warn('')
    try {
      await callback()
    } catch (e) {
      warn(
        e.name === 'TimeoutError'
          ? 'The laptop didn’t answer. Make sure it’s awake and sharing, then tap it to retry.'
          : e.message,
      )
    } finally {
      setBusy(false)
    }
  }
  async function select(id, reconnect = false, known) {
    last.current = null
    await run(async () => {
      if (!web) await native('select', { id })
      const state = await api('status', null, AbortSignal.timeout(15000))
      if (state.authorized) return accept(state, id, false, known)
      localStorage.removeItem('lc.laptop')
      if (!web) localStorage.removeItem('lc.host.' + id)
      if (reconnect) return
      const claim = claimId()
      const request = await api('request', { claim, label: window.LaptopTransfers?.model() })
      setPending({ ...request, claim, id })
    })
  }

  useEffect(() => {
    if (web || session || pending || busy) return
    let alive = true,
      timer,
      inFlight = false,
      hadPollError = false
    async function poll(wake = false) {
      if (!alive || inFlight) return
      inFlight = true
      clearTimeout(timer)
      let delay = 1200
      try {
        const value = await native(wake ? 'status?wake=1' : 'status')
        if (!alive) return
        setNetwork(value)
        if (hadPollError) {
          hadPollError = false
          warn('')
        }
        if (value.phase === 'ready' && value.laptops?.some((l) => l.id === last.current)) {
          inFlight = false
          select(
            last.current,
            true,
            value.laptops.find((l) => l.id === last.current),
          )
          return
        }
        delay = value.phase === 'joining' || !value.laptops?.length ? 1000 : 2000
      } catch {
        hadPollError = true
        if (alive) warn('Reconnecting…')
      } finally {
        inFlight = false
        if (alive) timer = setTimeout(() => poll(false), delay)
      }
    }
    const onWake = () => {
      if (!document.hidden) poll(true)
    }
    poll(false)
    window.addEventListener('lc-resume', onWake)
    window.addEventListener('focus', onWake)
    window.addEventListener('online', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      alive = false
      clearTimeout(timer)
      window.removeEventListener('lc-resume', onWake)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('online', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [busy, session, pending])
  useEffect(() => {
    if (!pending) return
    let alive = true,
      timer,
      inFlight = false
    async function wait() {
      if (!alive || inFlight) return
      inFlight = true
      clearTimeout(timer)
      try {
        const result = await api('pair', { claim: pending.claim }, AbortSignal.timeout(8000))
        if (!alive) return
        if (result.waiting) {
          inFlight = false
          timer = setTimeout(wait, 900)
          return
        }
        const state = await api('status', null, AbortSignal.timeout(8000))
        if (alive) accept(state, pending.id, true)
      } catch (e) {
        if (!alive) return
        if (e.name === 'TimeoutError' || e.message === 'Failed to fetch') {
          inFlight = false
          timer = setTimeout(wait, 1200)
          return
        }
        warn(e.message)
        setPending(null)
      } finally {
        inFlight = false
      }
    }
    const onWake = () => {
      if (!document.hidden) {
        if (!web) native('status?wake=1').catch(() => {})
        wait()
      }
    }
    wait()
    window.addEventListener('lc-resume', onWake)
    window.addEventListener('focus', onWake)
    window.addEventListener('online', onWake)
    document.addEventListener('visibilitychange', onWake)
    return () => {
      alive = false
      clearTimeout(timer)
      window.removeEventListener('lc-resume', onWake)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('online', onWake)
      document.removeEventListener('visibilitychange', onWake)
    }
  }, [pending])

  function switchLaptop() {
    last.current = null
    localStorage.removeItem('lc.laptop')
    warn('')
    open(null)
  }
  if (session && !finished)
    return (
      <Browser
        key={session.device?.id}
        status={session}
        changeLaptop={web ? null : switchLaptop}
        choose={async (id, item) => {
          const known = network?.laptops?.find((d) => d.id === id)
          open(null)
          last.current = null
          await run(async () => {
            await native('select', { id })
            const state = await api('status', null, AbortSignal.timeout(15000))
            if (!state.authorized) {
              warn('Select this laptop to pair it.')
              return
            }
            accept({ ...state, firstItem: item }, id, false, known)
          })
        }}
      />
    )
  if (!network && !problem)
    return (
      <>
        <OfflineAccess />
        <Loading />
      </>
    )
  function instructions() {
    if (finished) return ['You’re connected', 'Opening your files…']
    if (pending)
      return ['Check your laptop', 'Check that the codes match, then select Approve phone on your laptop.']
    if (web)
      return [
        'Pair this browser',
        'Request access and approve this phone on your laptop. Keep Foldway open on both devices.',
      ]
    if (ready && choices.length)
      return ['Choose your laptop', 'Select a computer to open its files or send something to it.']
    if (ready)
      return [
        'Looking for your laptop…',
        'Open Foldway on your laptop and select Connect Android. Sign in with the account below.',
      ]
    if (phase === 'joining')
      return network.login
        ? [
            'Sign in on your phone',
            'Use the same account as your laptop. Close the sign-in tab after approval to continue here.',
          ]
        : ['Connecting…', 'We’ll find your laptop automatically once you’re signed in.']
    if (phase === 'error') return ['Let’s try again', 'Check your internet connection and sign in again.']
    return [
      'Your laptop, on your phone',
      'Open Foldway on your laptop and choose Connect Android. We’ll use your personal Tailscale account to find it privately.',
    ]
  }
  const [title, description] = instructions()
  return (
    <main className="phoneSetup">
      <Brand />
      {!web && <OfflineAccess />}
      <div className="art">
        {pending ? (
          <div className="match">
            <span>Pairing code</span>
            <strong>
              {pending.code.slice(0, 3)} {pending.code.slice(3)}
            </strong>
          </div>
        ) : (
          <Illustration />
        )}
      </div>
      <Steps step={finished ? 2 : ready ? 1 : 0} />
      <div aria-live="polite">
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {web && !pending && !finished && (
        <button className="primary" disabled={busy} onClick={() => select('browser')}>
          <Laptop />
          Request access
        </button>
      )}
      {!web && !finished && ready && !pending && (
        <>
          <div className="account">
            <Check size={17} />
            {network.account}
          </div>
          {busy && (
            <div className="account">
              <LoaderCircle size={17} className="spin" />
              Opening your laptop…
            </div>
          )}
          {choices
            .map(({ id, name, online }) => ({
              id,
              name: name
                .replace(/^laptop-connect(?=-|$)/, 'foldway')
                .replace(/^lc-server-/, 'foldway-server-'),
              online,
            }))
            .map(({ id, name, online }) => (
              <button
                key={id}
                className="light laptopChoice"
                aria-label={name}
                disabled={busy}
                onClick={() => select(id)}
              >
                <Laptop />
                <span>
                  <b>{localStorage.getItem('lc.host.' + id) || name}</b>
                  <small>
                    {localStorage.getItem('lc.host.' + id) ? name + ' · ' : ''}
                    {online === false ? 'Offline' : 'Available'}
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
          {!choices.length && (
            <div className="account">
              <LoaderCircle size={17} className="spin" />
              Searching automatically
            </div>
          )}
          <button
            className="help"
            disabled={busy}
            onClick={() =>
              run(async () => {
                last.current = null
                const next = await native('signout', {}, 12000)
                localStorage.removeItem('lc.laptop')
                for (const k of Object.keys(localStorage))
                  if (k.startsWith('lc.host.')) localStorage.removeItem(k)
                setNetwork(next)
              })
            }
          >
            Use a different account
          </button>
        </>
      )}
      {pending && (
        <button
          className="light"
          onClick={() => {
            setPending(null)
            run(() => api('request', { claim: pending.claim, cancel: true }))
          }}
        >
          Cancel pairing
        </button>
      )}
      {phase === 'joining' &&
        (network.login ? (
          <>
            <a className="primary" href={network.login}>
              Sign in to Tailscale
              <ArrowUpRight />
            </a>
            <button
              className="help"
              disabled={busy}
              onClick={() => run(async () => setNetwork(await native('start', { restart: true })))}
            >
              Start over
            </button>
          </>
        ) : (
          <div className="account">
            <LoaderCircle size={17} className="spin" />
            Setting up your connection
          </div>
        ))}
      {!ready && phase !== 'joining' && (
        <button
          className="primary"
          disabled={busy}
          onClick={() => run(async () => setNetwork(await native('start', {})))}
        >
          {phase === 'error' ? (
            <>
              <RefreshCw />
              Try again
            </>
          ) : (
            <>
              <LockKeyhole />
              Connect to laptop
            </>
          )}
        </button>
      )}
    </main>
  )
}
