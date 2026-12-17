import { browserConnector, waitForLink, origin as browserOrigin } from './private-browser.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFile, rm, symlink, mkdir } from 'node:fs/promises'
import { request } from 'node:http'
import { samples } from './samples.mjs'
import { start } from '../server.mjs'
import { library } from '../files.mjs'

test('Browsing, filename search, and private locations', async (t) => {
  const root = await samples()
  t.after(() => rm(root, { recursive: true }))
  await writeFile(root + '/.env', 'example')
  await writeFile(root + '/.readme', 'example')
  await mkdir(root + '/.ssh')
  await symlink(root + '/Documents', root + '/shortcut')
  const l = await library([root])
  const list = (key, hidden = false, query = '') => l.list(key, hidden, query, new AbortController().signal)
  assert.equal((await list('0')).results.length, 9)
  assert.equal((await list('0', true)).results.length, 10)
  for (const key of [
    '0/..',
    '0/.ssh',
    '0/.env',
    '0/shortcut/Reader.pdf',
    '0//Documents',
    '1',
    '0/Documents/../../x',
  ]) {
    await assert.rejects(l.info(key), { status: 403 })
  }
  assert.deepEqual(
    (await list('0', true, 'outline')).results.map((i) => i.path),
    ['0/Documents/Outline.md'],
  )
})
test('One-time phone pairing, file contents, range responses and revocation', async (t) => {
  const root = await samples()
  const origin = browserOrigin
  const server = await start({ roots: [root], ...(await browserConnector(root + '/.local/mock')) })
  t.after(async () => {
    server.close()
    await rm(root, { recursive: true })
  })
  const url = new URL(server.url)
  function call(action, body, headers = {}, admin = false) {
    const here = admin ? url.origin : origin
    return new Promise((resolve, reject) => {
      const req = request(
        (admin ? url.origin : server.upstream) + '/api/' + action,
        {
          agent: false,
          method: body ? 'POST' : 'GET',
          headers: {
            host: new URL(here).host,
            origin: here,
            ...(!admin ? { 'x-lc-device': 'phone' } : {}),
            'content-type': 'application/json',
            ...headers,
          },
        },
        (res) => {
          const data = []
          res.on('data', (d) => data.push(d))
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              cookie: res.headers['set-cookie']?.[0]?.split(';')[0],
              data: Buffer.concat(data).toString(),
            }),
          )
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
  assert.equal((await call('status')).status, 403)
  const admin = await call('pair', { token: url.hash.split('=')[1] }, {}, true)
  const control = async (body) =>
    JSON.parse((await call('control', body, { cookie: admin.cookie }, true)).data)
  for (const key of ['quick', 'fixed']) {
    assert.match((await control({ action: 'start', key })).error, /Choose Android/)
    assert.equal((await control()).phase, 'off')
  }
  await control({ action: 'start', key: 'private' })
  const info = await waitForLink(control)
  assert.equal((await call('status', null, { 'x-lc-device': '' })).status, 403)
  const token = info.link.split('#pair=')[1]
  assert.equal((await call('list?path=0')).status, 401)
  assert.equal((await call('pair', { token }, { origin: 'https://other.example' })).status, 403)
  const pair = await call('pair', { token })
  assert.equal(pair.status, 200)
  assert.match(pair.headers['set-cookie'][0], /HttpOnly.*Secure/)
  assert.equal((await call('pair', { token })).status, 403)
  const headers = { cookie: pair.cookie }
  assert.equal((await call('control', null, headers)).status, 404)
  assert.equal((await call('list?path=0', null, { ...headers, 'x-lc-device': 'other-phone' })).status, 401)
  const file = 'file?path=0%2FDocuments%2FOutline.md'
  assert.equal((await call(file, null, headers)).status, 200)
  const range = await call(file, null, { ...headers, range: 'bytes=2-9' })
  assert.equal(range.status, 206)
  assert.equal(range.data, 'Document')
  assert.equal((await call(file, null, { ...headers, range: 'bytes=999-' })).status, 416)
  assert.equal(
    (await call('thumb?path=0/Documents/Photo.png', null, headers)).headers['content-type'],
    'image/webp',
  )
  const [phone] = (await control()).devices
  await control({ action: 'revoke', key: phone.key })
  assert.equal((await call(file, null, headers)).status, 401)
  await control({ action: 'stop' })
  assert.equal((await call('status')).status, 403)
})
