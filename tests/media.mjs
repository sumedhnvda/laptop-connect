import { chromium } from 'playwright'
import { start } from '../server.mjs'
import { samples } from './samples.mjs'
import { rm, mkdir, copyFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
const root = await samples()
await mkdir('.artifacts', { recursive: true })
const clip = root + '/Videos/Film'
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=480x270:rate=24',
  '-f',
  'lavfi',
  '-i',
  'sine=frequency=150:sample_rate=48000',
  '-t',
  '18',
  '-threads',
  '2',
  '-c:v',
  'libx264',
  '-c:a',
  'aac',
  clip + '.mkv',
])
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-i',
  clip + '.mkv',
  '-c',
  'copy',
  '-movflags',
  '+faststart',
  clip + '.mp4',
])
await copyFile(root + '/Documents/Photo.png', root + '/Pictures/Other.png')
const server = await start({ roots: [root] })
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const errors = []
p.on('pageerror', (error) => errors.push(error.message))
p.on('response', (r) => {
  if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname)
})
p.on('console', (m) => {
  if (m.type() === 'error') console.log(m.text().slice(0, 120))
})
const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
p.setDefaultTimeout(15000)
try {
  await p.goto(server.url)
  await click('Browse files')
  await click('Media')
  await p.waitForFunction(
    () =>
      document.querySelectorAll('.mediaGrid .glyph img').length === 4 &&
      [...document.querySelectorAll('.mediaGrid .glyph img')].every((i) => i.naturalWidth),
  )
  await p.screenshot({ path: '.artifacts/media.png' })
  await click('Photos')
  await p.waitForFunction(() => document.querySelectorAll('.mediaGrid .entry').length === 2)
  await p.getByText('Photo.png', { exact: true }).click()
  await p.locator('.gallery .photo img').waitFor()
  await p.keyboard.press('ArrowLeft')
  await p.locator('.viewer header').getByText('Other.png').waitFor()
  await click('Back to files')
  await click('Videos')
  for (const file of ['Film.mp4', 'Film.mkv']) {
    await p.getByText(file, { exact: true }).click()
    await p.waitForFunction(() => document.querySelector('video')?.readyState >= 1)
    await p.evaluate(async () => {
      const v = document.querySelector('video')
      v.muted = true
      await v.play()
      v.currentTime = 10
    })
    await p.waitForFunction(() => document.querySelector('video').currentTime > 12.1)
    await p.screenshot({ path: '.artifacts/player.png' })
    await click('Back to files')
    await p.getByText(file, { exact: true }).click()
    await p.waitForFunction(() => document.querySelector('video')?.currentTime >= 11)
    await click('Back to files')
    console.log('Thumbnails, playback, seek, resume passed', file)
  }
  assert.deepEqual(errors, [])
} catch (err) {
  console.log(
    errors,
    await p
      .locator('body')
      .innerText()
      .then((t) => t.slice(-300)),
  )
  await p.screenshot({ path: '.artifacts/media-fail.png' })
  throw err
} finally {
  await b.close()
  server.close()
  await rm(root, { recursive: true })
}
