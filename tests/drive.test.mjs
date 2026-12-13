import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { Readable } from 'node:stream'
import { library } from '../files.mjs'
import { staging, manage, duplicates, trashList } from '../drive.mjs'
const yes = () => true
async function sample(t) {
  const dir = await fs.mkdtemp('/tmp/lc-drive-')
  const root = dir + '/Home'
  await fs.mkdir(root)
  const lib = await library([root])
  const parts = staging(dir)
  t.after(async () => {
    parts.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  return { lib, root, parts }
}
test('resumable uploads isolate owners and resume at the confirmed offset after losing a response', async (t) => {
  const { lib, parts, root } = await sample(t)
  const part = (offset, text, owner = 'one', sync = '0', check = yes) =>
    parts.part(
      lib,
      owner,
      '0',
      new URLSearchParams({ id: 'transfer-unique', name: 'Data.txt', offset, size: 6, sync }),
      Readable.from([Buffer.from(text)]),
      check,
    )
  assert.deepEqual(await part(0, 'abc'), { offset: 3 })
  assert.deepEqual(await part(0, 'abc'), { offset: 3 })
  assert.deepEqual(await part(3, 'def', 'two'), { offset: 0 })
  assert.deepEqual(await fs.readdir(root), [])
  await assert.rejects(
    part(3, 'def', 'one', '0', () => false),
    { status: 403 },
  )
  const done = await part(3, 'def')
  assert.equal(done.size, 6)
  assert.deepEqual(await part(3, 'def'), done)
  assert.equal((await part(0, 'abcdef', 'two', '1')).duplicate, true)
  assert.deepEqual(await fs.readdir(root), ['Data.txt'])
  assert.equal(await fs.readFile(root + '/Data.txt', 'utf8'), 'abcdef')
})
test('rename, folder copy, move, trash, restore, collisions and desktop-only purge', async (t) => {
  const { lib, root } = await sample(t)
  const run = (op, path, extra = {}, admin = false) => manage(lib, { op, path, ...extra }, yes, admin)
  await fs.mkdir(root + '/Pics')
  await fs.mkdir(root + '/Other')
  await fs.writeFile(root + '/Pics/a', 'aa')
  await fs.writeFile(root + '/Pics/b', 'bb')
  await assert.rejects(run('rename', '0/Pics/a', { name: 'b' }), { status: 409 })
  await run('rename', '0/Pics/a', { name: 'cat' })
  await run('copy', '0/Pics', { dest: '0/Other' })
  assert.equal(await fs.readFile(root + '/Other/Pics/cat', 'utf8'), 'aa')
  await run('move', '0/Pics/cat', { dest: '0/Other' })
  await run('trash', '0/Other')
  assert.deepEqual(
    (await lib.list('0', true, '')).results.map((f) => f.name),
    ['Pics'],
  )
  const entry = (await trashList(lib)).items[0]
  await run('restore', null, entry)
  assert.equal(await fs.readFile(root + '/Other/cat', 'utf8'), 'aa')
  await run('trash', '0/Other')
  const next = (await trashList(lib)).items[0]
  await assert.rejects(run('purge', null, next), { status: 403 })
  await run('purge', null, next, true)
  assert.deepEqual((await trashList(lib)).items, [])
})
test('protected folders stay put and duplicate detection compares bytes', async (t) => {
  const { lib, root } = await sample(t)
  await fs.mkdir(root + '/Work')
  await fs.mkdir(root + '/Work/.git')
  for (const [k, v] of [
    ['a', 'XYZ'],
    ['b', 'XYA'],
    ['c', 'XYZ'],
  ])
    await fs.writeFile(root + '/' + k, v)
  await fs.symlink(root + '/a', root + '/link')
  for (const key of ['0/Work', '0/link', '0', '0/Work/.git', '0/.lc-trash']) {
    await assert.rejects(manage(lib, { op: 'trash', path: key }, yes))
  }
  await assert.rejects(manage(lib, { op: 'rename', path: '0/a', name: '../bad' }, yes))
  await assert.rejects(manage(lib, { op: 'trash', path: '0/a' }, () => false))
  const { groups } = await duplicates(lib, '0', yes)
  assert.deepEqual(
    groups.map((g) => g.map((x) => x.name).sort()),
    [['a', 'c']],
  )
})
