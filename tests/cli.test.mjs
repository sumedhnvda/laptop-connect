import test from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
test('headless CLI requires selected roots, checks approval, persists grants and revokes one device', async (t) => {
  const dir = await fs.mkdtemp('/tmp/lc-cli-')
  const env = { ...process.env, HOME: dir }
  const cwd = dir + '/app'
  await fs.mkdir(cwd + '/bin', { recursive: true })
  await fs.mkdir(dir + '/media')
  await fs.symlink(path.resolve('node_modules'), cwd + '/node_modules')
  await fs.symlink(path.resolve('dist'), cwd + '/dist')
  for (const f of ['cli.mjs', 'server.mjs', 'desktop.mjs', 'pairing.mjs', 'files.mjs', 'drive.mjs', 'media.mjs'])
    await fs.copyFile(f, cwd + '/' + f)
  await fs.writeFile(
    cwd + '/bin/private-connect',
    `#!/bin/sh
echo "$1" > "$HOME/upstream"
echo '{"app":"ready"}'
exec sleep 60
`,
    { mode: 0o700 },
  )
  const cli = async (...args) =>
    (await promisify(execFile)(process.execPath, ['cli.mjs', ...args], { cwd, env })).stdout
  let proc
  async function end() {
    if (proc?.exitCode === null) {
      const closed = once(proc, 'exit')
      proc.kill()
      await closed
    }
  }
  t.after(async () => {
    await end()
    await fs.rm(dir, { force: true, recursive: true })
  })
  async function serve() {
    proc = spawn(process.execPath, ['cli.mjs', 'serve', '--name', 'Media', '--folder', dir + '/media'], {
      cwd,
      env,
    })
    for (let i = 0; i < 35; i++) {
      const current = await cli('status').catch(() => '')
      if (current.includes('Media · on')) return current
      await sleep(100)
    }
    throw Error('Headless server did not start.')
  }
  await assert.rejects(cli('serve'), /Choose at least one/)
  await serve()
  const origin = 'https://laptop-connect.invalid'
  const upstream = 'http://' + (await fs.readFile(dir + '/upstream', 'utf8')).trim()
  const headers = {
    host: 'laptop-connect.invalid',
    origin,
    'x-lc-device': 'simulated',
    'content-type': 'application/json',
  }
  const { request } = await import('node:http')
  async function post(route, data) {
    return new Promise((res, rej) => {
      const req = request(upstream + '/api/' + route, { headers, method: 'POST' }, (r) => {
        let raw = ''
        r.on('data', (d) => (raw += d))
        r.on('end', () =>
          res({
            status: r.statusCode,
            data: JSON.parse(raw),
            cookie: r.headers['set-cookie']?.[0].split(';')[0],
          }),
        )
      })
      req.on('error', rej)
      req.end(JSON.stringify(data))
    })
  }
  const claim = 'c'.repeat(48)
  const { data } = await post('request', { claim, label: 'Test phone' })
  assert.match(data.code, /^\d{6}$/)
  await assert.rejects(cli('approve', '000000'), /No pending/)
  await cli('approve', data.code, '--uploads')
  const pair = await post('pair', { claim })
  assert.equal(pair.status, 200)
  headers.cookie = pair.cookie
  assert.equal((await post('workspace', { op: 'status' })).data.uploads, true)
  const status = await cli('status')
  const key = status.match(/([A-Za-z0-9_-]+)  Test phone/)[1]
  await fs.writeFile(dir + '/media/Guide.txt', 'sent')
  await assert.rejects(cli('send', key, dir + '/media/Guide.txt'))
  await assert.rejects(cli('inbox'))
  assert.equal('inbox' in (await post('workspace', { op: 'status' })).data, false)
  await cli('manage', key, 'on')
  assert.equal((await post('workspace', { op: 'trash', path: '0/Guide.txt' })).status, 200)
  const entry = (await cli('trash')).split(' ')[0]
  await cli('restore', entry)
  assert.equal(await fs.readFile(dir + '/media/Guide.txt', 'utf8'), 'sent')
  headers['x-lc-pair'] = 'stale'
  assert.equal((await post('workspace', { op: 'status' })).status, 409)
  delete headers['x-lc-pair']
  await cli('uploads', key, 'off')
  assert.equal((await post('workspace', { op: 'status' })).data.manage, true)
  await end()
  assert.match(await serve(), /uploads off +management on/)
  await cli('revoke', key)
  assert.doesNotMatch(await cli('status'), /Test phone/)
})
