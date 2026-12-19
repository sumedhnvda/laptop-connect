import { chromium } from 'playwright'
import { start } from '../server.mjs'
import { samples } from './samples.mjs'
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import assert from 'node:assert/strict'
const root = await samples()
const dir = await mkdtemp('/tmp/lc-setup-')
const tools = process.cwd() + '/.artifacts/toolchain'
await mkdir('.artifacts', { recursive: true })
const env = {
  ...process.env,
  PATH: tools + '/go/bin:' + process.env.PATH,
  GOPATH: tools + '/modules',
  GOCACHE: tools + '/cache',
  CGO_ENABLED: '0',
}
let server, browser, bridge
try {
  execFileSync('go', ['test', '-trimpath', '-c', '-o', dir + '/bridge', './phone'], { cwd: 'connector', env })
  await writeFile(
    dir + '/network',
    `#!/bin/sh
echo '{"login":"https://login.tailscale.com/a/test"}'
sleep 2
echo '{"account":"demo@example.com"}'
if [ "$3" = "private" ]; then
  echo '{"permission":"https://login.tailscale.com/admin/dns"}'
  sleep 2
  echo '{"origin":"https://laptop-connect.test.ts.net"}'
else
  echo '{"app":"ready"}'
fi
exec sleep 60
`,
    { mode: 0o700 },
  )
  server = await start({ roots: [root], stateDir: dir, privateBinary: dir + '/network' })
  bridge = spawn(dir + '/bridge', ['-test.run', 'TestPhoneHarness'], {
    cwd: 'connector/phone',
    env: { ...env, LC_TEST_LAPTOP: new URL(server.upstream).host },
  })
  const [line] = await once(createInterface({ input: bridge.stdout }), 'line')
  assert.match(line, /^UI http:\/\/127.0.0.1:/)
  const url = line.slice(3)
  browser = await chromium.launch({ channel: 'chrome' })
  const desktop = await browser.newPage({ viewport: { width: 1100, height: 855 } })
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Android LaptopConnectAndroid/1',
  })
  const errors = []
  for (const page of [phone, desktop]) {
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(12000)
  }
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
  const wait = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
  const shot = (page, name) => page.screenshot({ path: '.artifacts/' + name + '.png' })
  await desktop.goto(server.url)
  await click(desktop, 'Connect Android')
  await wait(desktop, 'Sign in to Tailscale')
  await wait(desktop, 'Open the Android app')
  await phone
    .context()
    .addCookies([{ name: 'lc_android', value: 'test', url, httpOnly: true, sameSite: 'Strict' }])
  await phone.goto(url)
  await wait(phone, 'Choose your laptop')
  await shot(phone, 'choose')
  async function request() {
    await click(phone, 'foldway')
    await wait(phone, 'Check your laptop')
    await wait(desktop, 'Do the codes match?')
    const code = await phone.locator('.match strong').innerText()
    assert.match(code, /^\d{3} \d{3}$/)
    assert.equal(await desktop.locator('.match strong').innerText(), code)
  }
  await request()
  await click(phone, 'Cancel pairing')
  await wait(desktop, 'Open the Android app')
  await request()
  await click(desktop, 'Decline')
  await wait(phone, 'Request declined or expired. Please try again.')
  await request()
  await shot(desktop, 'approve')
  await shot(phone, 'match')
  await click(desktop, 'Approve phone')
  await wait(desktop, 'Phone connected')
  await wait(phone, 'Quick access')
  await click(phone, 'Upload')
  await phone.getByText('for this phone under Paired devices.', { exact: false }).waitFor()
  await click(phone, 'Close')
  await desktop.getByLabel('Allow uploads and new folders').click()
  await desktop.locator('.uploadPermission input:checked').waitFor()
  await phone.reload()
  await wait(phone, 'Quick access')
  await shot(phone, 'upload-home')
  await click(phone, 'Upload')
  const dialog = phone.getByRole('dialog', { name: 'Upload to laptop' })
  assert.equal(await dialog.locator('.destFolders').count(), 0)
  await wait(phone, 'Choose files')
  await phone.getByLabel('Select files').setInputFiles([
    { name: 'Trip.txt', mimeType: 'text/plain', buffer: Buffer.from('first') },
    { name: 'Trip.txt', mimeType: 'text/plain', buffer: Buffer.from('second') },
  ])
  await wait(phone, 'Choose a folder')
  await dialog.getByRole('button', { name: 'Documents', exact: true }).click()
  await click(phone, 'New folder')
  await phone.getByLabel('Folder name').fill('Summer 2026')
  await click(phone, 'Create')
  await wait(phone, 'Home / Documents / Summer 2026')
  await dialog.getByRole('button', {name:'Back', exact:true}).click()
  await dialog.getByText('Home / Documents', {exact:true}).waitFor()
  await phone.keyboard.press('Escape')
  await dialog.getByText('Home', {exact:true}).waitFor()
  await dialog.getByRole('button', {name:'Documents', exact:true}).click()
  await dialog.getByRole('button', {name:'Summer 2026', exact:true}).click()
  await dialog.getByText('Edit').click()
  assert.equal(await dialog.getByText('Trip.txt').count(), 2)
  await click(phone, 'Choose destination')
  await dialog.getByText('Home / Documents / Summer 2026').waitFor()
  await shot(phone, 'upload-destination')
  await click(phone, 'Upload 2 files here')
  await wait(phone, 'Upload complete')
  assert.equal(await readFile(root + '/Documents/Summer 2026/Trip.txt', 'utf8'), 'first')
  assert.equal(await readFile(root + '/Documents/Summer 2026/Trip (1).txt', 'utf8'), 'second')
  await click(phone, 'Open folder')
  await wait(phone, 'Trip (1).txt')
  await click(phone, 'Devices')
  await click(phone, 'Switch laptop')
  await wait(phone, 'Choose your laptop')
  await click(phone, 'foldway')
  await wait(phone, 'Quick access')
  await phone.reload()
  await wait(phone, 'Quick access')
  await phone.locator('.shortcut').filter({ hasText: 'Documents' }).click()
  await wait(phone, 'Outline.md')
  await click(desktop, 'Disconnect')
  await phone.reload()
  await wait(phone, 'Choose your laptop')
  await click(desktop, 'Stop sharing')
  await click(desktop, 'iPhone or browser')
  await click(desktop, 'Get Tailscale on my phone')
  await desktop.getByAltText('Download Tailscale').waitFor()
  await click(desktop, 'I have Tailscale')
  await click(desktop, 'Start sharing')
  await wait(desktop, 'Allow browser access')
  await wait(desktop, 'Scan to connect')
  const pwa = await browser.newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  })
  pwa.setDefaultTimeout(12000)
  pwa.on('pageerror', (e) => errors.push(e.message))
  const origin = 'https://laptop-connect.test.ts.net'
  await pwa.route(origin + '/**', async (route) => {
    const req = route.request()
    const u = new URL(req.url())
    const headers = await req.allHeaders()
    const response = await new Promise((resolve, reject) => {
      const upstream = httpRequest(
        server.upstream + u.pathname + u.search,
        {
          method: req.method(),
          headers: { ...headers, host: u.host, 'x-lc-device': 'test-iphone', 'accept-encoding': 'identity' },
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)])),
              body: Buffer.concat(chunks),
            }),
          )
        },
      )
      upstream.on('error', reject)
      upstream.end(req.postDataBuffer())
    })
    await route.fulfill(response)
  })
  await pwa.goto(origin)
  await click(pwa, 'Request access')
  await wait(desktop, 'Do the codes match?')
  assert.equal(
    await desktop.locator('.match strong').innerText(),
    await pwa.locator('.match strong').innerText(),
  )
  await click(desktop, 'Approve phone')
  await wait(pwa, 'Quick access')
  await wait(desktop, 'Phone connected')
  assert.deepEqual(errors, [])
  console.log(
    'Guided setup, matching codes, cancel, decline, pairing, reconnect, revocation and browser permission passed.',
  )
} finally {
  await browser?.close()
  bridge?.stdin.end()
  server?.close()
  await rm(dir, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
}
