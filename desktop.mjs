// Desktop-only folder selection. These operations are never routed to the phone.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs/promises'
import { constants, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { fail, library } from './files.mjs'

const run = promisify(execFile)
const mountPath = (p) =>
  typeof p === 'string' && ['/mnt/', '/media/', '/run/media/'].some((prefix) => p.startsWith(prefix))
export const personal = (p, home = homedir()) => p === home || p.startsWith(home + '/')
export async function checkFolders(paths, home = homedir()) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 32)
    fail(400, 'Choose between 1 and 32 folders.')
  for (const p of paths) {
    if (typeof p !== 'string' || (!personal(p, home) && !mountPath(p)) || /[\r\n\0]/.test(p))
      fail(400, 'Choose a folder in your home directory or on a mounted drive.')
    try {
      if ((await fs.realpath(p)) !== p) throw Error()
      await fs.access(p, constants.R_OK | constants.X_OK)
    } catch {
      fail(400, 'A folder is unavailable. Check the path, drive and read permissions.')
    }
    if (paths.filter((other) => other === p || p.startsWith(other + '/')).length !== 1)
      fail(400, 'These folders overlap. Remove the parent folder to share just a subfolder.')
  }
  const result = await library(paths).catch(() =>
    fail(400, 'Choose a readable folder outside protected locations.'),
  )
  const identities = await Promise.all(paths.map((p) => fs.stat(p, { bigint: true })))
  result.stillAvailable = async () => {
    const current = await Promise.all(
      paths.map(async (p, i) => {
        const stat = await fs.lstat(p, { bigint: true }).catch(() => null)
        return stat?.isDirectory() && stat.dev === identities[i].dev && stat.ino === identities[i].ino
      }),
    )
    return current.every(Boolean)
  }
  result.places[0].name = paths[0] === home ? 'Home' : path.basename(paths[0])
  return result
}
export function saveSelection(file, folders) {
  if (!file) return
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(folders), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, file)
}
export async function chooseFolder() {
  const script = fileURLToPath(new URL('choose-folder.py', import.meta.url))
  const home = homedir()
  const pickers = [
    { cmd: 'python3', args: ['-I', script], cancelCodes: [] },
    { cmd: 'zenity', args: ['--file-selection', '--directory', '--title=Choose a folder for Foldway'], cancelCodes: [1] },
    { cmd: 'kdialog', args: ['--getexistingdirectory', home, '--title', 'Choose a folder for Foldway'], cancelCodes: [1] },
    { cmd: 'yad', args: ['--file', '--directory', '--title=Choose a folder for Foldway'], cancelCodes: [1, 252] },
  ]
  for (const p of pickers) {
    try {
      const { stdout } = await run(p.cmd, p.args, { timeout: 120000 })
      return stdout.trim()
    } catch (e) {
      if (p.cancelCodes.includes(e.code)) return ''
      // Try next available Linux desktop folder picker.
    }
  }
  fail(400, 'The folder picker could not open. Enter a folder path instead.')
}
export function volumes(devices) {
  return devices
    .filter(
      (d) =>
        ['disk', 'part', 'crypt', 'lvm'].includes(d.type) &&
        /^\/dev\/[\w./+-]+$/.test(d.name) &&
        /^(ext[234]|btrfs|exfat|ntfs3?|vfat|xfs|f2fs)$/.test(d.fstype) &&
        (mountPath(d.mountpoint) || (!d.mountpoint && d.uuid && !/^(EFI|BOOT|SYSTEM)$/i.test(d.label || ''))),
    )
    .map((d) => ({
      id: d.name,
      name: d.label || path.basename(d.name),
      size: d.size,
      mount: d.mountpoint || '',
    }))
}
export async function drives() {
  try {
    const { stdout } = await run(
      'lsblk',
      ['-bJlp', '-o', 'NAME,TYPE,FSTYPE,SIZE,MOUNTPOINT,LABEL,UUID'],
      { timeout: 6000 },
    )
    return volumes(JSON.parse(stdout).blockdevices)
  } catch {
    fail(400, 'Could not list drives. You can still select a mounted folder.')
  }
}
export async function mountDrive(id) {
  const disk = (await drives()).find((d) => d.id === id)
  if (!disk) fail(400, 'Drive unavailable. Refresh the list.')
  if (!disk.mount) {
    try {
      await run('udisksctl', ['mount', '--block-device', disk.id], { timeout: 90000 })
    } catch {
      fail(400, 'Linux could not mount the drive. Unlock it in Files, then refresh this list.')
    }
  }
  return drives()
}
