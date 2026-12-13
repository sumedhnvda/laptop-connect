import { chromium } from 'playwright'
import { start } from '../server.mjs'
import { samples } from './samples.mjs'
import { rm, mkdir, mkdtemp } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const root = await samples()
await mkdir('.artifacts', { recursive: true })
if (process.env.OFFICE)
  execFileSync('python3', [
    '-c',
    `from docx import Document
from openpyxl import Workbook
import sys
d=Document()
d.add_paragraph("Phone document test")
d.save(sys.argv[1]+"/Report.docx")
w=Workbook()
w.active["A1"]="Phone workbook"
w.save(sys.argv[1]+"/Budget.xlsx")`,
    root + '/Documents',
  ])
const dir = await mkdtemp('/tmp/lc-browser-')
const server = await start({ roots: [root], stateDir: dir })
const b = await chromium.launch({ channel: 'chrome' })
const desktop = await b.newPage({ viewport: { width: 1100, height: 855 } })
const mobile = await b.newPage({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1,
})
const errors = []
for (const p of [desktop, mobile]) {
  p.setDefaultTimeout(16000)
  p.on('pageerror', (error) => errors.push(error.message))
  p.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 110))
  })
}
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
const shot = async (p, name) => {
  await p.evaluate(() => document.fonts.ready)
  await p.screenshot({ path: '.artifacts/' + name + '.png' })
}
try {
  await desktop.goto(server.url)
  await desktop.getByText('Connect Android', { exact: true }).waitFor()
  await shot(desktop, 'desktop')
  await click(desktop, 'iPhone or browser')
  await desktop.getByText('Start sharing').waitFor()
  await shot(desktop, 'private')
  await click(desktop, 'Quick link')
  if (process.env.REMOTE) {
    await click(desktop, 'Start sharing')
    await desktop.getByText('Scan to connect').waitFor({ timeout: 72000 })
    const { link } = await desktop.evaluate(async () => await (await fetch('/api/control')).json())
    await mobile.goto(link)
  } else {
    await mobile.goto(server.url)
    await click(mobile, 'Browse files')
  }
  await mobile.getByText('Quick access').waitFor()
  await shot(mobile, 'home')
  await mobile.locator('.shortcut').filter({ hasText: 'Documents' }).click()
  await mobile.getByText('Outline.md', { exact: true }).waitFor()
  await shot(mobile, 'documents')
  const files = [
    ['Outline.md', 'Document title'],
    ['Reader.pdf', 'canvas'],
    ['Expenses.csv', 'Apple'],
    ['Code.js', 'const'],
    ['Photo.png', 'img'],
    ['Archive.zip', 'Preview unavailable for this format'],
  ]
  if (process.env.OFFICE)
    files.push(['Report.docx', 'Phone document test'], ['Budget.xlsx', 'Phone workbook'])
  for (const [file, expected] of files) {
    await mobile.getByText(file, { exact: true }).click()
    const view = mobile.locator('.viewer')
    if (expected === 'canvas' || expected === 'img')
      await view.locator(expected === 'img' ? '.photo img' : expected).waitFor()
    else await view.getByText(expected, { exact: true }).waitFor()
    if (expected === 'canvas') {
      await mobile.waitForFunction(() => document.querySelector('canvas')?.width > 320)
      await shot(mobile, 'pdf')
    }
    console.log('Opened', file)
    await click(mobile, 'Back to files')
  }
  await click(mobile, 'Options for Outline.md')
  await click(mobile, 'Add to starred')
  await click(mobile, 'Starred')
  await mobile.getByText('Outline.md', { exact: true }).click()
  const download = mobile.waitForEvent('download')
  await mobile.getByLabel('Download original').click()
  assert.equal((await download).suggestedFilename(), 'Outline.md')
  await mobile.goBack()
  await click(mobile, 'Browse')
  await mobile.getByRole('textbox').fill('outline')
  await mobile.getByText('Outline.md', { exact: true }).waitFor()
  await click(mobile, 'Grid view')
  await mobile.locator('.grid .entry').waitFor()
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390)
  if (process.env.REMOTE) {
    await click(desktop, 'Disconnect')
    await mobile.reload()
    await mobile.getByText('Connect your phone').waitFor()
    console.log('Remote pairing and revocation passed')
  }
  assert.deepEqual(errors, [])
  console.log('Browser checks passed')
} catch (err) {
  console.log((await mobile.locator('body').innerText()).slice(0, 450), errors)
  await shot(mobile, 'error')
  throw err
} finally {
  await b.close()
  server.close()
  await rm(root, { recursive: true })
  await rm(dir, { recursive: true })
}
