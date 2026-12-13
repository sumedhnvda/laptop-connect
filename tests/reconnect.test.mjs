import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, rm, writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { request } from 'node:http'
import { start } from '../server.mjs'
import { samples } from './samples.mjs'

// Stand in for the signed-in private transport while exercising both real HTTP listeners.
const origin = 'https://laptop-connect.demo.ts.net'
test('stable link remembers only the paired phone and honors stop/revoke across service restarts', async (t) => {
  const root = await samples()
  const dir = await mkdtemp(tmpdir() + '/lc-state-')
  const binary = dir + '/connector'
  await writeFile(binary, '#!/bin/sh\necho \'{"origin":"' + origin + '"}\'\nexec sleep 60\n', { mode: 0o700 })
  let server, admin
  t.after(async () => {
    server?.close()
    await rm(dir, { recursive: true })
    await rm(root, { recursive: true })
  })
  async function boot() {
    server?.close()
    server = await start({ roots: [root], privateBinary: binary, stateDir: dir })
    const url = new URL(server.url)
    const headers = { origin: url.origin, 'content-type': 'application/json' }
    const r = await fetch(url.origin + '/api/pair', {
      headers,
      method: 'POST',
      body: JSON.stringify({ token: url.hash.split('=')[1] }),
    })
    headers.cookie = r.headers.get('set-cookie').split(';')[0]
    admin = async (action, key) => {
      const r = await fetch(url.origin + '/api/control', {
        headers,
        method: action ? 'POST' : 'GET',
        body: action ? JSON.stringify({ action, key }) : undefined,
      })
      assert.equal(r.status, 200)
      return r.json()
    }
  }
  async function ready() {
    for (let i = 0; i < 40; i++) {
      const s = await admin()
      if (s.phase === 'on') return s
      await new Promise((done) => setTimeout(done, 25))
    }
    assert.fail('Did not reconnect')
  }
  function phone(cookie = '', link, peer = 'my-phone') {
    return new Promise((resolve, reject) => {
      const r = request(
        server.upstream + '/api/' + (link ? 'pair' : 'list?path=0'),
        {
          agent: false,
          method: link ? 'POST' : 'GET',
          headers: {
            origin,
            'x-lc-device': peer,
            host: new URL(origin).host,
            cookie,
            'content-type': 'application/json',
          },
        },
        (res) => {
          res.resume()
          resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] })
        },
      )
      r.on('error', reject)
      r.end(link ? JSON.stringify({ token: link.split('=')[1] }) : undefined)
    })
  }
  await boot()
  await admin('start', 'private')
  const s = await ready()
  assert.equal(s.address, origin)
  const { cookie } = await phone('', s.link)
  assert.equal((await phone(cookie)).status, 200)
  assert.equal((await phone(cookie, null, 'other-phone')).status, 401)
  assert.ok(!(await readFile(dir + '/phones.json', 'utf8')).includes(cookie.split('=')[1]))
  await boot()
  assert.equal((await admin()).phase, 'off')
  assert.equal((await phone(cookie)).status, 403)
  await admin('start', 'private')
  const paired = await ready()
  assert.equal(paired.link, '')
  assert.equal((await phone(cookie)).status, 200)
  await admin('resume', true)
  await boot()
  assert.equal((await ready()).devices.length, 1)
  assert.equal((await phone(cookie)).status, 200)
  assert.equal((await phone()).status, 401)
  await admin('revoke', paired.devices[0].key)
  assert.equal((await phone(cookie)).status, 401)
  const second = await phone('', (await admin('renew')).link)
  await admin('stop')
  await boot()
  assert.equal((await admin()).saved, false)
  await admin('start', 'private')
  await ready()
  assert.equal((await phone(second.cookie)).status, 401)
  assert.equal((await phone(cookie)).status, 401)
})
