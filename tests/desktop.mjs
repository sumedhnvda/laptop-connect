import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { start } from '../server.mjs'
import { volumes } from '../desktop.mjs'
import { pairedDevices } from '../pairing.mjs'
const tmp = await mkdtemp('/tmp/desk-')
const stateDir = tmp + '/state',
  home = tmp + '/alex',
  dest = home + '/Pictures'
const privateBinary = tmp + '/mock'
const browser = await chromium.launch({ channel: 'chrome' })
let server
const oldHome = process.env.HOME
try {
  await mkdir('.artifacts', { recursive: true })
  await mkdir(dest, { recursive: true })
  await mkdir(home + '/.ssh')
  await writeFile(privateBinary, '#!/bin/sh\necho \'{"app":"ready"}\'\nexec sleep 90\n', { mode: 0o700 })
  process.env.HOME = home
  const device = {
    key: 'phone',
    name: 'Android phone',
    since: Date.now(),
    last: Date.now(),
    expires: Date.now() + 60000,
    uploads: true,
  }
  pairedDevices(stateDir, [home], 'private').save(
    'https://laptop-connect.invalid',
    new Map([['test', device]]),
    true,
  )
  const open = async () => {
    server = await start({ stateDir, privateBinary })
    await p.goto(server.url)
    await p.getByText('Shared folders', { exact: false }).first().waitFor()
  }
  const p = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1060, height: 830 } })
  p.setDefaultTimeout(5000)
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  const state = () => p.evaluate(async () => (await fetch('/api/control')).json())
  await open()
  // Regression check (C10): unauthenticated <Gate> must render cleanly with zero pageerror crashes
  const gatePage = await browser.newPage({ colorScheme: 'dark', viewport: { width: 1060, height: 830 } })
  gatePage.on('pageerror', (err) => errors.push(err.message))
  await gatePage.goto(new URL(server.url).origin + '/')
  await gatePage.getByText('Open on your laptop', { exact: true }).waitFor()
  await gatePage.close()
  await p.getByText('Phone connected').waitFor()
  await p.locator('progress').waitFor()
  assert.equal(await p.getByText('Browse files', { exact: true }).count(), 0)
  await p.screenshot({ path: '.artifacts/dashboard.png', fullPage: true })
  await click('Guide')
  await p.getByText('QUICK TOUR · STEP 1 OF 4').waitFor()
  await p.screenshot({ path: '.artifacts/desktop-guide.png' })
  await click('Next')
  await p.getByText('QUICK TOUR · STEP 2 OF 4').waitFor()
  await click('Back')
  await p.getByText('QUICK TOUR · STEP 1 OF 4').waitFor()
  await click('Next')
  await click('Next')
  await click('Next')
  await p.getByText('QUICK TOUR · STEP 4 OF 4').waitFor()
  await click('Got it')
  await p.getByRole('dialog').waitFor({ state: 'hidden' })
  await click('Edit folders')
  await p.getByRole('dialog').waitFor()
  await p.waitForFunction(() => !document.querySelector('fieldset').disabled)
  await p.screenshot({ path: '.artifacts/edit-folders.png' })
  await click('Cancel')
  assert.equal((await state()).devices.length, 1)
  const edit = async (path) => {
    await p.getByLabel('Folder path').fill(path)
    await click('Add path')
  }
  await click('Add folder or drive')
  await click('Remove ' + home)
  await edit(home + '/.ssh')
  await click('Review changes')
  await click('Save and stop sharing')
  await p.getByRole('alert').waitFor()
  assert.equal((await state()).devices.length, 1)
  await click('Remove ' + home + '/.ssh')
  await edit(dest)
  await click('Review changes')
  await click('Back')
  assert.equal((await state()).phase, 'on')
  await click('Review changes')
  await click('Save and stop sharing')
  await p.getByRole('dialog').waitFor({ state: 'hidden' })
  const s = await state()
  assert.deepEqual(s.roots, [dest])
  assert.equal(s.saved, false)
  assert.equal(s.phase, 'off')
  assert.equal(s.devices.length, 0)
  server.close()
  await open()
  assert.deepEqual((await state()).roots, [dest])
  await p.setViewportSize({ width: 420, height: 800 })
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 420)
  server.close()
  await rm(dest, { recursive: true })
  await open()
  assert.equal((await state()).unavailable, true)
  assert.deepEqual((await state()).roots, [dest])
  assert.equal(await p.getByRole('button', { name: 'Connect Android' }).isDisabled(), true)
  const disk = { name: '/dev/nvme0n2p2', uuid: 'test', type: 'part', fstype: 'ext4' }
  assert.equal(
    volumes([
      disk,
      { ...disk, mountpoint: '/' },
      { ...disk, mountpoint: '/boot' },
      { ...disk, mountpoint: '/run/media/alex/SSD' },
    ]).length,
    2,
  )
  assert.deepEqual(errors, [])
  console.log(
    'Desktop editing, cancel, private folders, confirmation, restart, missing drives and drive filtering passed.',
  )
} finally {
  process.env.HOME = oldHome
  server?.close()
  await browser.close()
  await rm(tmp, { recursive: true, force: true })
}
