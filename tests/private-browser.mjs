// Stand in for the signed-in browser connector, keeping the real pairing and peer checks.
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

export const origin = 'https://fixture.example.ts.net'
export async function browserConnector(stateDir) {
  await mkdir(stateDir, { recursive: true })
  const privateBinary = stateDir + '/fake-browser'
  await writeFile(
    privateBinary,
    `#!/bin/sh
test "$3" = private || exit 1
echo '{"origin":"${origin}"}'
exec sleep 60
`,
    { mode: 0o700 },
  )
  return { privateBinary, stateDir }
}
export async function waitForLink(read) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const status = await read()
    if (status.phase === 'on' && status.link) return status
    if (status.phase === 'off') throw Error(status.message || 'Browser did not start')
    await delay(25)
  }
  throw Error('Browser pairing invitation timed out')
}
