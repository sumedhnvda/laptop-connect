#!/usr/bin/env node
import { homedir } from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { start } from './server.mjs'
import { library } from './files.mjs'

const usage = `Laptop Connect · Linux server
  laptop-connect-cli serve --folder DIR [--folder DIR...] [--name NAME] [--browser]
  laptop-connect-cli enable --folder DIR [--folder DIR...] [--name NAME] [--browser]
  laptop-connect-cli disable
  laptop-connect-cli login
  laptop-connect-cli status
  laptop-connect-cli approve CODE [--uploads]
  laptop-connect-cli deny CODE
  laptop-connect-cli uploads DEVICE on|off
  laptop-connect-cli manage DEVICE on|off
  laptop-connect-cli revoke DEVICE
  laptop-connect-cli inbox
  laptop-connect-cli send DEVICE FILE
  laptop-connect-cli trash
  laptop-connect-cli restore ENTRY
  laptop-connect-cli purge ENTRY --permanent
  laptop-connect-cli start
  laptop-connect-cli stop

Serve runs in the foreground. Enable installs a systemd user service.
Open the login link privately. Select the server on the phone, compare
the six digits and approve the matching request. New phones are read-only.
Status lists device IDs. Stop sharing revokes all pairings and requires
--forget-all. Use Ctrl+C or disable to shut down and retain pairings.
Add --desktop to work with the existing desktop service instead.`
const dir = path.join(homedir(), '.local/state/laptop-connect-cli')
const args = process.argv.slice(2)
function option(flag) {
  const i = args.indexOf(flag)
  if (i === -1) return false
  args.splice(i, 1)
  return true
}
const desktop = option('--desktop')
const cmd = args.shift() || 'help'
const runFile = desktop
  ? path.join(process.env.XDG_RUNTIME_DIR || '/run/user/' + process.getuid(), 'laptop-connect/launch')
  : path.join(dir, 'launch')
const configFile = path.join(dir, 'config.json')
const clean = (s) => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
const requireThat = (ok, msg) => {
  if (!ok) throw Error(msg || 'Invalid arguments. Run laptop-connect-cli help.')
}
const unit = 'laptop-connect-cli.service'
const unitDir = path.join(homedir(), '.config/systemd/user')
function system(...args) {
  execFileSync('systemctl', ['--user', ...args], { stdio: 'inherit' })
}
async function conf() {
  const roots = []
  const mode = option('--browser') ? 'private' : 'app'
  let name = ''
  while (args.length) {
    const flag = args.shift(),
      v = args.shift()
    requireThat(v && !v.startsWith('--'))
    if (flag === '--folder') roots.push(path.resolve(v))
    else if (flag === '--name') {
      requireThat(
        /^[\w][\w .-]{0,44}$/.test(v),
        'Use a short server name with letters, digits, spaces, dashes or dots.',
      )
      name = v
    } else requireThat(false)
  }
  requireThat(roots.length, 'Choose at least one folder with --folder DIR. No files were shared.')
  return { roots: (await library(roots)).roots, mode, name }
}
async function controlClient(url) {
  const u = new URL(url)
  requireThat(
    u.hostname === '127.0.0.1' && u.protocol === 'http:' && u.hash.startsWith('#owner='),
    'Invalid local control address.',
  )
  const headers = { origin: u.origin, 'content-type': 'application/json' }
  const send = async (route, data) => {
    const response = await fetch(u.origin + '/api/' + route, {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
    })
    const result = await response.json()
    requireThat(response.ok, result.error || 'Local control unavailable.')
    if (route === 'pair') headers.cookie = response.headers.get('set-cookie').split(';')[0]
    return result
  }
  await send('pair', { token: u.hash.slice(7) })
  const call = (action, key, uploads) => send('control', action ? { action, key, uploads } : null)
  call.workspace = (data) => send('workspace', data)
  return call
}
async function connect() {
  try {
    return await controlClient(await fs.readFile(runFile, 'utf8'))
  } catch {
    throw Error('No running service found. Use serve or enable first.')
  }
}
function status(s) {
  console.log([clean(s.host), s.phase, s.mode === 'app' ? 'Android' : 'Browser'].join(' · '))
  if (s.message) console.log(clean(s.message))
  if (s.login || s.permission) console.log('Run laptop-connect-cli login in a private terminal.')
  for (const root of s.roots) console.log('Sharing  ' + clean(root))
  if (s.detail) console.log('Network name  ' + clean(s.detail))
  for (const d of s.devices)
    console.log(
      [
        d.key,
        clean(d.name),
        d.uploads ? 'uploads on' : 'uploads off',
        d.manage ? 'management on' : 'management off',
      ].join('  '),
    )
  if (s.approval && !s.approval.approved)
    console.log(
      'Compare with ' +
        clean(s.approval.label || 'your phone') +
        '  ' +
        s.approval.code +
        '\nIf it matches, run laptop-connect-cli approve ' +
        s.approval.code,
    )
}
async function serve(config) {
  const lock = dir + '/pid'
  try {
    await fs.writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    const pid = Number(await fs.readFile(lock, 'utf8'))
    let stale = false
    try {
      process.kill(pid, 0)
    } catch (error) {
      stale = error.code === 'ESRCH'
    }
    requireThat(stale, 'A server is already running. Use laptop-connect-cli status.')
    await fs.unlink(lock)
    await fs.writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  }
  let server,
    closing = false,
    previous = ''
  async function stop() {
    if (closing) return
    closing = true
    server?.close()
    await fs.rm(runFile, { force: true })
    await fs.rm(lock, { force: true })
  }
  try {
    server = await start({ roots: config.roots, stateDir: dir, serverName: config.name })
    const control = await controlClient(server.url)
    let state = await control('start', config.mode)
    await fs.writeFile(runFile, server.url, { mode: 0o600 })
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    console.log('Server started. Use laptop-connect-cli status in another terminal.')
    while (!closing) {
      const current = JSON.stringify([
        state.phase,
        state.approval?.key,
        state.approval?.approved,
        state.devices.length,
        state.login,
        state.permission,
        state.message,
        state.address,
      ])
      if (current !== previous) {
        previous = current
        if (process.stdout.isTTY) {
          status(state)
          if (state.login || state.permission) console.log(state.login || state.permission)
          if (state.address) console.log(state.address)
        } else console.log('Private connection ' + state.phase + '. Use laptop-connect-cli login or status.')
      }
      await sleep(1200)
      if (!closing) state = await control()
    }
  } finally {
    await stop()
  }
}
async function main() {
  if (['help', '-h', '--help'].includes(cmd)) return console.log(usage)
  process.umask(0o077)
  if (['serve', 'daemon', 'enable', 'disable'].includes(cmd)) {
    requireThat(!desktop)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const st = await fs.lstat(dir)
    requireThat(
      st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o077),
      'The server state directory must be private.',
    )
    if (cmd === 'disable') {
      requireThat(!args.length)
      system('disable', '--now', unit)
      return
    }
    if (cmd === 'daemon') return serve(JSON.parse(await fs.readFile(configFile, 'utf8')))
    const config = await conf()
    if (cmd === 'serve') return serve(config)
    const quote = (s) =>
      '"' +
      s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$$$') +
      '"'
    await fs.mkdir(unitDir, { recursive: true })
    await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 })
    await fs.writeFile(
      path.join(unitDir, unit),
      [
        '[Unit]',
        'Description=Laptop Connect private server',
        '[Service]',
        'ExecStart=' + quote(process.execPath) + ' ' + quote(fileURLToPath(import.meta.url)) + ' daemon',
        'NoNewPrivileges=true',
        'UMask=0077',
        'Restart=on-failure',
        'RestartSec=5',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    )
    system('daemon-reload')
    system('enable', unit)
    system('restart', unit)
    return console.log('Enabled for your user. Run laptop-connect-cli login to sign in.')
  }
  const control = await connect()
  let state = await control()
  if (cmd === 'inbox') {
    requireThat(!args.length)
    const { inbox } = await control.workspace({ op: 'status' })
    if (!inbox.length) console.log('Inbox is empty.')
    for (const item of inbox) console.log(clean(item.from) + '  ' + clean(item.file.path))
    return
  }
  if (cmd === 'send') {
    requireThat(args.length === 2)
    const absolute = path.resolve(args[1])
    const index = state.roots.findIndex((r) => absolute.startsWith(r + '/'))
    requireThat(index !== -1, 'Choose a shared file.')
    await control.workspace({
      op: 'send',
      to: args[0],
      path: index + absolute.slice(state.roots[index].length),
    })
    return console.log('File available in the device inbox while sharing stays on, for up to 24 hours.')
  }
  if (['trash', 'restore', 'purge'].includes(cmd)) {
    const { items } = await control.workspace({ op: 'trashList' })
    if (cmd === 'trash') {
      requireThat(!args.length)
      if (!items.length) console.log('Trash is empty.')
      for (const item of items) console.log(item.id + '  ' + clean(item.path))
      return
    }
    const item = items.find((i) => i.id === args[0])
    requireThat(
      item && (cmd === 'restore' ? args.length === 1 : args.length === 2 && args[1] === '--permanent'),
      'Select an entry from trash. Purge requires --permanent.',
    )
    await control.workspace({ op: cmd, id: item.id, rootIndex: item.rootIndex })
    return console.log(cmd === 'restore' ? 'Restored.' : 'Permanently removed.')
  }
  if (cmd === 'login') {
    requireThat(!args.length)
    for (let i = 0; i < 40 && state.phase === 'starting' && !state.login && !state.permission; i++) {
      await sleep(500)
      state = await control()
    }
    status(state)
    if (state.login || state.permission) console.log(state.login || state.permission)
    if (state.address) console.log('Open on your phone  ' + state.address)
    return
  }
  if (cmd === 'approve' || cmd === 'deny') {
    const uploads = cmd === 'approve' && option('--uploads')
    requireThat(
      args.length === 1 && state.approval && !state.approval.approved && state.approval.code === args[0],
      'No pending request matches that code.',
    )
    state = await control(cmd === 'approve' ? 'allow' : 'deny', state.approval.key, uploads)
    console.log(cmd === 'approve' ? 'Approved. Complete pairing on the phone.' : 'Declined.')
  } else if (['uploads', 'manage', 'revoke'].includes(cmd)) {
    requireThat(
      state.devices.some((d) => d.key === args[0]),
      'Choose a device ID from status.',
    )
    if (cmd === 'revoke') {
      requireThat(args.length === 1)
      state = await control('revoke', args[0])
    } else {
      requireThat(args.length === 2 && ['on', 'off'].includes(args[1]))
      state = await control(cmd, { device: args[0], enabled: args[1] === 'on' })
    }
  } else if (cmd === 'start') {
    requireThat(!args.length)
    state = await control('start', state.mode)
  } else if (cmd === 'stop') {
    requireThat(
      args.length === 1 && args[0] === '--forget-all',
      'Stopping sharing revokes all phones. Use stop --forget-all to confirm.',
    )
    state = await control('stop')
  } else requireThat(cmd === 'status' && !args.length)
  status(state)
}
main().catch((e) => {
  console.error(clean(e.message))
  process.exitCode = 1
})
