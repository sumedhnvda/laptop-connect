import { chromium } from 'playwright'
import { start } from '../server.mjs'
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const dir = await mkdtemp('/tmp/laptop-connect-many-')
const tools = process.cwd() + '/.artifacts/toolchain'
const env = {
  ...process.env,
  PATH: tools + '/go/bin:' + process.env.PATH,
  GOPATH: tools + '/modules',
  GOCACHE: tools + '/cache',
  CGO_ENABLED: '0',
}
const machines = [],
  children = [],
  phones = []
const browser = await chromium.launch({ channel: 'chrome' })
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const wait = (page, label) => page.getByText(label, { exact: true }).first().waitFor()
const switcher = async (p) => {
  await click(p, 'Device settings')
  await click(p, 'Switch laptop')
  await wait(p, 'Choose your laptop')
}
const errors = []
try {
  execFileSync('go', ['test', '-trimpath', '-c', '-o', dir + '/phone', './phone'], { cwd: 'connector', env })
  await writeFile(
    dir + '/network',
    `#!/bin/sh
echo '{"account":"owner@example.com"}'
echo '{"app":"ready"}'
exec sleep 180
`,
    { mode: 0o700 },
  )
  for (let n = 0; n < 2; n++) {
    const root = dir + '/files' + n
    await mkdir(root)
    await writeFile(root + '/Computer' + n + '.txt', 'test')
    const service = await start({
      roots: [root],
      stateDir: dir + '/state' + n,
      privateBinary: dir + '/network',
    })
    const desktop = await browser.newPage()
    desktop.setDefaultTimeout(12000)
    machines.push({ root, service, desktop })
    await desktop.goto(service.url)
    await click(desktop, 'Connect Android')
    await wait(desktop, 'Open the Android app')
  }
  for (let n = 0; n < 2; n++) {
    const bridge = spawn(dir + '/phone', ['-test.run', 'TestPhoneHarness'], {
      cwd: 'connector/phone',
      env: {
        ...env,
        LC_TEST_PHONE: 'device' + n,
        LC_TEST_LAPTOP: new URL(machines[0].service.upstream).host,
        LC_TEST_SECOND: new URL(machines[1].service.upstream).host,
      },
    })
    children.push(bridge)
    const [line] = await once(createInterface({ input: bridge.stdout }), 'line')
    const url = line.slice(3)
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent: 'Android LaptopConnectAndroid/1',
    })
    phones.push(phone)
    phone.on('pageerror', (e) => errors.push(e.message))
    phone.setDefaultTimeout(12000)
    await phone
      .context()
      .addCookies([{ name: 'lc_android', value: 'test', url, httpOnly: true, sameSite: 'Strict' }])
    await phone.goto(url)
    for (let m = 0; m < 2; m++) {
      if (m) await switcher(phone)
      await click(phone, m ? 'laptop-connect-1' : 'laptop-connect')
      const { desktop } = machines[m]
      await wait(desktop, 'Do the codes match?')
      assert.equal(
        await desktop.locator('.match strong').innerText(),
        await phone.locator('.match strong').innerText(),
      )
      await desktop.locator('.copy .uploadPermission input').check()
      await click(desktop, 'Approve phone')
      await wait(phone, 'Computer' + m + '.txt')
      const response = await phone.evaluate(
        async ({ m, n }) => {
          const send = async (target) =>
            fetch('/api/upload?path=0&name=Phone' + n + '.txt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream', 'X-LC-Target': target },
              body: 'from ' + n + ' to ' + m,
            })
          return [
            (await send(m ? 'laptop' : 'laptop2')).status,
            (await send(m ? 'laptop2' : 'laptop')).status,
          ]
        },
        { m, n },
      )
      assert.deepEqual(response, [409, 200])
      assert.equal(await readFile(machines[m].root + '/Phone' + n + '.txt', 'utf8'), 'from ' + n + ' to ' + m)
    }
    await switcher(phone)
    await phone.screenshot({ path: '.artifacts/computers.png' })
    await click(phone, 'laptop-connect')
    await wait(phone, 'Computer0.txt')
    assert.equal(await phone.getByText('Computer1.txt').count(), 0)
  }
  const desk = machines[0].desktop
  const workspace = (p, data, target = 'laptop') =>
    p.evaluate(
      async ({ data, target }) => {
        const res = await fetch('/api/workspace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-LC-Peer': target, 'X-LC-Target': target },
          body: JSON.stringify(data),
        })
        return { status: res.status, value: await res.json() }
      },
      { data, target },
    )
  const peers = (await workspace(phones[0], { op: 'status' })).value.peers
  const to = peers.find((x) => x.key !== 'desktop').key
  assert.equal((await workspace(phones[0], { op: 'send', to, text: 'not a file' })).status, 400)
  assert.equal((await workspace(phones[0], { op: 'send', to, path: '0/Computer0.txt' })).status, 200)
  const second = (await workspace(phones[1], { op: 'status' })).value
  assert.equal(second.inbox.length, 1)
  assert.equal(second.inbox[0].file.name, 'Computer0.txt')
  assert.equal((await workspace(phones[1], { op: 'status' }, 'laptop2')).value.inbox.length, 0)
  assert.equal((await workspace(phones[1], { op: 'dismiss', id: second.inbox[0].id })).value.inbox.length, 0)
  assert.equal(
    (await workspace(phones[0], { op: 'rename', path: '0/Computer0.txt', name: 'Unapproved.txt' })).status,
    403,
  )
  await click(phones[0], 'Devices')
  await click(phones[0], 'Search all laptops')
  await phones[0].getByPlaceholder('File or folder name').fill('Computer')
  await phones[0].locator('.workspace button.primary').click()
  await phones[0].locator('.workspace').getByText('Computer1.txt', { exact: true }).waitFor()
  assert.equal(await phones[0].locator('.workspace .wsRow').count(), 2)
  await phones[0].locator('.workspace').getByText('Computer1.txt', { exact: true }).click()
  await phones[0].locator('.overlay').waitFor()
  await phones[0].reload()
  await wait(phones[0], 'Computer1.txt')
  await switcher(phones[0])
  await click(phones[0], 'laptop-connect')
  await wait(phones[0], 'Computer0.txt')
  await desk.getByLabel('Allow rename, move, trash and restore').first().click()
  await desk.locator('.uploadPermission input:checked').nth(2).waitFor()
  const edit = await workspace(phones[0], { op: 'rename', path: '0/Phone0.txt', name: 'Renamed.txt' })
  assert.equal(edit.status, 200)
  assert.equal(await readFile(machines[0].root + '/Renamed.txt', 'utf8'), 'from 0 to 0')
  assert.equal((await workspace(phones[1], { op: 'trash', path: '0/Renamed.txt' })).status, 403)
  await desk.getByRole('button', { name: 'Disconnect', exact: true }).first().click()
  await phones[0].reload()
  await wait(phones[0], 'Choose your laptop')
  await click(phones[0], 'laptop-connect-1')
  await wait(phones[0], 'Computer1.txt')
  await phones[1].reload()
  await wait(phones[1], 'Computer0.txt')
  assert.deepEqual(errors, [])
  console.log(
    'Two phones × two laptops passed. All four pairings, destination checks, transfers, switching and independent revocation verified.',
  )
} finally {
  await browser.close()
  for (const p of children) p.stdin.end()
  for (const { service } of machines) service.close()
  await rm(dir, { recursive: true, force: true })
}
