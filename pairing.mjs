import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'

// Only stable origins can reuse a pairing. Bind each grant to the exact ordered
// list of folders, so changing what is shared always requires a fresh scan.
export function pairedDevices(dir, roots, mode) {
  const file = dir && path.join(dir, 'phones.json')
  const scope = createHash('sha256').update(JSON.stringify({ roots, mode })).digest('hex')
  if (file) mkdirSync(dir, { recursive: true, mode: 0o700 })
  function load() {
    if (!file) return null
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'))
      if (!data || data.scope !== scope || !Array.isArray(data.phones)) return null
      const now = Date.now()
      const phones = data.phones
        .filter(
          (d) =>
            d &&
            typeof d.id === 'string' &&
            d.id.length > 0 &&
            (d.key === undefined || (typeof d.key === 'string' && d.key.length > 0)) &&
            Number.isFinite(d.expires) &&
            d.expires > now,
        )
        .map((d) => ({ ...d, uploads: d.uploads === true, manage: d.manage === true }))
      if (!phones.length) return null
      return { ...data, phones }
    } catch {
      return null
    }
  }
  function forget() {
    if (file) rmSync(file, { force: true })
  }
  function save(origin, devices, resume) {
    if (!file) return
    if (!devices.size) return forget()
    const phones = [...devices].map(([id, { name, key, since, last, expires, uploads, manage }]) => ({
      id,
      name,
      key,
      since,
      last,
      expires,
      uploads: uploads === true,
      manage: manage === true,
    }))
    const next = file + '.' + randomBytes(6).toString('hex') + '.tmp'
    writeFileSync(next, JSON.stringify({ scope, origin, resume, phones }), { mode: 0o600, flag: 'wx' })
    renameSync(next, file)
  }
  return { save, load, forget }
}
