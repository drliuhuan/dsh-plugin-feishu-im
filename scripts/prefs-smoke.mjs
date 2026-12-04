import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { expandHome, isWorkspacePath, validateSessionCwd } from '../lib/sessions.js'

const testHome = mkdtempSync(join(tmpdir(), 'fsim-prefs-'))
process.env.DSH_HOME = testHome
const oldHome = process.env.HOME
const oldProfile = process.env.USERPROFILE
try {
  delete process.env.HOME
  process.env.USERPROFILE = tmpdir()
  assert.equal(expandHome('~/project'), resolve(tmpdir(), 'project'))
  assert.equal(expandHome('~\\project'), resolve(tmpdir(), 'project'))
  assert.equal(validateSessionCwd('~/project'), '~/project')
  delete process.env.USERPROFILE
  assert.equal(expandHome('~/project'), resolve(homedir(), 'project'))
} finally {
  if (oldHome === undefined) delete process.env.HOME
  else process.env.HOME = oldHome
  if (oldProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = oldProfile
}
for (const path of ['C:\\work\\x', 'D:/work/x', '\\\\server\\share\\project']) {
  assert.equal(isWorkspacePath(path, 'win32'), true, path)
  if (process.platform === 'win32') assert.equal(validateSessionCwd(path), path)
}
for (const path of ['/Documents/x', '\\work', 'C:work', '\\\\server', 'relative']) {
  assert.equal(isWorkspacePath(path, 'win32'), false, path)
}
for (const path of ['', 'relative', '~foo', 'C:work']) assert.throws(() => validateSessionCwd(path))
assert.equal(isWorkspacePath('/home/me', 'linux'), true)

// Exercise the registered HTTP route, including durable state and error replies.
const { apply } = await import('../index.js')
const { readState } = await import('../lib/state.js')
const routes = new Map()
const dispose = []
const effect = (fn) => { const cleanup = fn(); if (typeof cleanup === 'function') dispose.push(cleanup) }
apply({
  get: () => undefined,
  on: () => {},
  logger: { warn: () => {} },
  effect,
  inject: (names, fn) => {
    if (names.includes('connection')) fn({ effect, connection: { fetch: { register: (route) => { routes.set(route.path, route.fetch) } } } })
  },
})
const prefs = async (patch) => routes.get('/api/feishu-im/prefs')(new Request('http://localhost/api/feishu-im/prefs', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch),
}))
try {
  for (const mode of ['readonly', 'workspace', 'auto', 'full']) {
    const response = await prefs({ defaultPermission: mode, sessionCwd: '~/project' })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).state.defaultPermission, mode)
    assert.equal((await readState()).defaultPermission, mode)
  }
  for (const mode of ['invalid', '__proto__', 'constructor', 'toString', null, 123]) {
    assert.equal((await prefs({ defaultPermission: mode })).status, 400)
    assert.equal((await readState()).defaultPermission, 'full')
  }
  // Also retain PR #3's regression: unrelated saves must preserve the choice.
  assert.equal((await prefs({ notify: { turnEnd: false } })).status, 200)
  assert.equal((await readState()).notify.turnEnd, false)
  assert.equal((await readState()).defaultPermission, 'full')
  for (const path of ['', 'relative', '~foo', 'C:work']) {
    assert.equal((await prefs({ sessionCwd: path })).status, 400)
  }
  if (process.platform === 'win32') {
    assert.equal((await prefs({ sessionCwd: 'C:\\work\\x' })).status, 200)
    for (const path of ['/Documents/x', '\\\\server', '\\work']) {
      assert.equal((await prefs({ sessionCwd: path })).status, 400)
    }
  }
} finally {
  for (const cleanup of dispose.reverse()) cleanup()
  // Let activation callbacks settle before removing their throwaway state.
  await new Promise((done) => setTimeout(done, 20))
  await rm(testHome, { recursive: true, force: true })
}
console.log('prefs smoke: all cases passed')
