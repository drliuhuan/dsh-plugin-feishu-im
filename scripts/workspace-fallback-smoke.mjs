import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInbound } from '../lib/inbound.js'
import { createSessions } from '../lib/sessions.js'

const cwd = mkdtempSync(join(tmpdir(), 'fsim-workspace-'))
const originalFetch = globalThis.fetch
const messages = []
let failWarning = false
// No requests leave this process: capture the actual Feishu text payloads.
globalThis.fetch = async (url, options) => {
  if (String(url).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'test', expire: 7200 })
  const body = JSON.parse(options.body || '{}')
  if (body.msg_type === 'text') {
    const text = JSON.parse(body.content).text
    if (failWarning && text.startsWith('⚠️')) throw new Error('notification unavailable')
    messages.push(text)
  }
  return Response.json({ code: 0, data: { message_id: 'om_reply', reaction_id: 'reaction' } })
}
try {
  for (const command of ['/new', 'hello']) {
    for (const scenario of ['throws', 'missing', 'unattached', 'unknown', 'success', 'warning-fails']) {
      messages.length = 0
      failWarning = scenario === 'warning-fails'
      let state = { appId: 'cli_workspace_test', appSecret: 'test', domain: 'feishu', allowedOpenIds: ['ou_test'], allowCommands: true, sessionCwd: cwd, workspaceTitle: '飞书IM', chatSessions: {} }
      const readState = async () => state
      const writeState = async (next) => (state = next)
      const requests = []
      let prompts = 0
      const workspace = { id: 'ws_test', path: cwd, title: '飞书IM', sessionIds: [], attachSession: async () => {} }
      if (scenario === 'unknown') delete workspace.sessionIds
      const controller = {
        list: async () => ({ items: [] }),
        create: async (request) => {
          requests.push(request)
          if (scenario === 'success') workspace.sessionIds.push('session-test')
          return { sessionId: 'session-test' }
        },
        prompt: async () => { prompts++ },
      }
      const ctx = { get: (name) => {
        if (name === 'sessionController') return controller
        if (name === 'workspaceRegistry' && scenario !== 'missing') return { create: async () => {
          if (scenario === 'throws') throw new Error('registry failed')
          return workspace
        } }
      } }
      const sessions = createSessions({ ctx, readState, writeState, trace: () => {} })
      const inbound = createInbound({ ctx, sessions, readState, writeState, trace: () => {}, log: () => {} })
      await inbound.handle({ sender: { sender_type: 'user', sender_id: { open_id: 'ou_test' } }, message: {
        message_id: `om_${scenario}_${command}`, chat_id: 'oc_test', chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text: command }),
      } })
      assert.equal(requests.length, 1, scenario)
      assert.equal(state.chatSessions.oc_test, 'session-test', 'created session remains bound')
      assert.equal(prompts, command === '/new' ? 0 : 1, 'first-message flow continues')
      assert.deepEqual(requests[0], ['throws', 'missing'].includes(scenario) ? { cwd } : { workspaceId: 'ws_test' })
      const warnings = messages.filter((text) => text.startsWith('⚠️'))
      assert.equal(warnings.length, ['success', 'warning-fails'].includes(scenario) ? 0 : 1, scenario)
      if (warnings.length) assert.match(warnings[0], /飞书IM/)
      if (scenario === 'throws' || scenario === 'missing') assert.match(warnings[0], /未分组/)
      if (scenario === 'unattached') assert.match(warnings[0], /未加入目标工作区/)
      if (scenario === 'unknown') assert.match(warnings[0], /无法确认/)
    }
  }
} finally {
  globalThis.fetch = originalFetch
}
console.log('workspace fallback smoke: all cases passed')
