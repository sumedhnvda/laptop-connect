import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { Readable } from 'node:stream'
import { library } from '../files.mjs'
import { pairedDevices } from '../pairing.mjs'

async function fixture(t) {
  const root = await fs.mkdtemp('/tmp/lc-upload-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return { root, lib: await library([root]) }
}
const yes = () => true
const file = (s) => Readable.from([Buffer.from(s)])
test('uploads stay inside visible writable folders and never follow links', async (t) => {
  const { root, lib } = await fixture(t)
  await fs.mkdir(root + '/.private')
  await fs.symlink('/tmp', root + '/Link')
  for (const dest of ['0/Link', '0/.private', '0/..', '0/.ssh', '7']) {
    await assert.rejects(lib.add(dest, 'new', null, yes))
  }
  for (const name of [
    '.config',
    '.',
    '..',
    'sub/file',
    'a\\b',
    'abc\0def',
    '.hidden',
    'credentials.json',
    'bad.key',
    '',
  ]) {
    await assert.rejects(lib.add('0', name, file('abc'), yes))
  }
  const dir = await lib.add('0', '旅 Photos', null, yes)
  await assert.rejects(lib.add('0', '旅 Photos', null, yes), { status: 409 })
  const result = await lib.add(dir.path, 'Empty.png', file(''), yes)
  assert.equal(result.size, 0)
  assert.equal((await fs.stat(root + '/旅 Photos/Empty.png')).mode & 0o777, 0o600)
})
test('concurrent duplicates keep every copy and leave the original intact', async (t) => {
  const { root, lib } = await fixture(t)
  await fs.writeFile(root + '/file.txt', 'original')
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) => lib.add('0', 'file.txt', file(String(i)), yes)),
  )
  assert.equal(new Set(results.map((r) => r.name)).size, 12)
  for (const [i, r] of results.entries())
    assert.equal(await fs.readFile(root + '/' + r.name, 'utf8'), String(i))
  assert.equal(await fs.readFile(root + '/file.txt', 'utf8'), 'original')
  assert.equal((await fs.readdir(root)).length, 13)
})
test('partial files stay hidden and are removed on cancellation or permission loss', async (t) => {
  const { root, lib } = await fixture(t)
  for (const cancel of [true, false]) {
    let allowed = true
    async function* stream() {
      yield Buffer.alloc(65536)
      assert.equal((await lib.list('0', true, '')).results.length, 0)
      if (cancel) throw Error('cancelled')
      allowed = false
      yield Buffer.alloc(65536)
    }
    await assert.rejects(lib.add('0', 'Movie.mp4', stream(), () => allowed))
    assert.deepEqual(await fs.readdir(root), [])
  }
})
test('upload grants persist per phone and are bound to the original library', async (t) => {
  const { root } = await fixture(t)
  const devices = new Map([
    ['a', { uploads: true, expires: Date.now() + 60000 }],
    ['b', { expires: Date.now() + 60000 }],
  ])
  pairedDevices(root, ['A'], 'private').save('https://example.invalid', devices, false)
  assert.deepEqual(
    pairedDevices(root, ['A'], 'private')
      .load()
      .phones.map((d) => d.uploads),
    [true, false],
  )
  assert.equal(pairedDevices(root, ['B'], 'private').load(), null)
})
