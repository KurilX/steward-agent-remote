// 0.3.5 提纲：生成改为真实模型调用（ctx.llm.stream），不再返回本地骨架。
// 覆盖：模型选择（会话投影 → 默认模型 → 模型目录 default）、text-delta 收集、失败可读错误、
// route 的 outline.draft 与工具 steward_outline generate 共用这条链。

import test from 'node:test'
import assert from 'node:assert/strict'

import { summarizeOutlineWithModel, generateOutline, resolveOutlineModel } from '../dsh-steward/lib/outline.js'
import { createOps } from '../dsh-steward/lib/route.js'
import { createLedgerStub, createConfirmsStub } from './helpers.mjs'

const SESSION = 'sess-outline'

const DETAIL = {
  sessionId: SESSION,
  text: '👤 把登录页改完\n🐳 登录页已改完，单测通过，等发布。',
  turns: [1, 2],
  totalTurns: 2,
  transcript: [
    { turn: 1, blocks: [{ kind: 'user', text: '把登录页改完' }] },
    { turn: 2, blocks: [{ kind: 'assistant', text: '登录页已改完，单测通过，等发布。' }] },
  ],
}

function makeCtx({ chunks, throws, selection, defaultModel, catalog } = {}) {
  const calls = []
  return {
    calls,
    get(name) {
      if (name === 'sessionController') {
        return {
          projections: async () => ({ values: { modelSelection: selection ?? { next: { provider: 'deepseek', model: 'chat-model' } } } }),
        }
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => defaultModel ?? null }
      if (name === 'modelController') return { catalog: async () => catalog ?? { default: null, groups: [] } }
      if (name === 'sessionQuery') {
        return { observeSession: async () => ({ events: [], dispose() {} }) }
      }
      return undefined
    },
    llm: {
      stream: async function* (options) {
        calls.push(options)
        if (throws) throw new Error(throws)
        for (const chunk of chunks ?? []) yield chunk
      },
    },
  }
}

test('0.3.5 提纲：真实调用模型并收集 text-delta', async () => {
  const ctx = makeCtx({
    chunks: [
      { type: 'text-delta', index: 0, text: '目标：改完登录页\n' },
      { type: 'text-delta', index: 0, text: '已做：单测通过\n在做：等发布' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  const result = await summarizeOutlineWithModel(ctx, SESSION, { detail: DETAIL, attention: [] })
  assert.equal(result.provider, 'deepseek')
  assert.equal(result.model, 'chat-model')
  assert.equal(result.outline, '目标：改完登录页\n已做：单测通过\n在做：等发布')
  assert.equal(ctx.calls.length, 1, '应调用一次 ctx.llm.stream')
  const options = ctx.calls[0]
  assert.equal(options.provider, 'deepseek')
  assert.equal(options.model, 'chat-model')
  assert.equal(Array.isArray(options.messages), true)
  assert.equal(options.messages[0].role, 'user')
  const prompt = options.messages[0].content[0].text
  assert.ok(prompt.includes('把登录页改完'), '素材应包含会话原文')
  assert.ok(options.system.includes('提纲'), '应有系统提示')
  assert.ok(options.signal && typeof options.signal.aborted === 'boolean', '应带超时用的 AbortSignal')
})

test('0.3.5 提纲：模型选择优先会话投影，其次默认模型，再到模型目录', async () => {
  const withSession = makeCtx({ selection: { next: { provider: 'p1', model: 'm1' } } })
  assert.deepEqual(await resolveOutlineModel(withSession, SESSION), { provider: 'p1', model: 'm1' })

  const withDefault = makeCtx({ selection: { next: null }, defaultModel: { provider: 'p2', model: 'm2' } })
  assert.deepEqual(await resolveOutlineModel(withDefault, SESSION), { provider: 'p2', model: 'm2' })

  const withCatalog = makeCtx({ selection: { next: null }, catalog: { default: { provider: 'p3', model: 'm3' }, groups: [] } })
  assert.deepEqual(await resolveOutlineModel(withCatalog, SESSION), { provider: 'p3', model: 'm3' })

  const none = makeCtx({ selection: { next: null } })
  await assert.rejects(() => resolveOutlineModel(none, SESSION), /没有可用的模型/)
})

test('0.3.5 提纲：模型报错 / 空输出 / 没有模型服务都给出可读错误', async () => {
  const failing = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '上游 500' } } }] })
  await assert.rejects(() => summarizeOutlineWithModel(failing, SESSION, { detail: DETAIL }), /模型调用失败：上游 500/)

  const empty = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'stop' } }] })
  await assert.rejects(() => summarizeOutlineWithModel(empty, SESSION, { detail: DETAIL }), /没有返回可用的提纲内容/)

  const thrown = makeCtx({ throws: 'socket closed' })
  await assert.rejects(() => summarizeOutlineWithModel(thrown, SESSION, { detail: DETAIL }), /模型调用失败：socket closed/)

  const noLlm = { get: () => undefined }
  await assert.rejects(() => summarizeOutlineWithModel(noLlm, SESSION, { detail: DETAIL }), /没有提供模型服务/)

  const truncated = makeCtx({ chunks: [{ type: 'text-delta', index: 0, text: '一半' }, { type: 'finish', reason: { kind: 'max-tokens' } }] })
  await assert.rejects(() => summarizeOutlineWithModel(truncated, SESSION, { detail: DETAIL }), /被截断/)
})

test('0.3.5 提纲：generateOutline 读取会话与待处理迹象后生成，带上覆盖轮次', async () => {
  const ctx = makeCtx({
    chunks: [
      { type: 'text-delta', index: 0, text: '目标：改完登录页\n已做：单测通过' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  const result = await generateOutline(ctx, SESSION, { detail: DETAIL, attention: [{ kind: 'question', text: '要不要发布？' }] })
  assert.equal(result.outline, '目标：改完登录页\n已做：单测通过')
  assert.equal(result.turnsCovered, 2)
  assert.equal(result.provider, 'deepseek')
  assert.ok(ctx.calls[0].messages[0].content[0].text.includes('要不要发布？'), '待处理迹象也应进素材')
})

test('0.3.5 提纲：route outline.draft 走真实模型，失败返回可读错误', async () => {
  const ledger = createLedgerStub({ settings: { stewardId: SESSION }, watch: { login: { sessionId: 'login' } } })
  const events = [
    { type: 'turn/start', data: { turn: 1 }, time: 1, seq: 1 },
    { type: 'user/message', data: { content: [{ type: 'text', text: '把登录页改完' }] }, time: 2, seq: 2 },
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '登录页已改完，单测通过，等发布。' }] } }, time: 3, seq: 3 },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, time: 4, seq: 4 },
  ]
  const ctx = makeCtx({
    chunks: [
      { type: 'text-delta', index: 0, text: '目标：改完登录页\n卡点：等发布' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  })
  ctx.get = ((original) => (name) => {
    if (name === 'sessionQuery') return { observeSession: async () => ({ events: events.slice(), dispose() {} }), readTitleSnapshot: async () => ({ title: { title: '登录页' } }) }
    if (name === 'sessionController') return { projections: async () => ({ values: { modelSelection: { next: { provider: 'deepseek', model: 'chat-model' } } } }), state: async () => null, list: async () => ({ items: [] }), prompt: async () => ({ accepted: true }) }
    return original(name)
  })(ctx.get)
  const ops = createOps({ getCtx: () => ctx, ledger, confirms: createConfirmsStub(), getStewardId: () => SESSION })
  const res = await ops.handle('outline.draft', { sessionId: SESSION })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.value.outline, '目标：改完登录页\n卡点：等发布')
  assert.equal(res.value.model, 'deepseek/chat-model'.split('/')[1])
  assert.equal(ctx.calls.length, 1, '应真的调了模型')

  const failingCtx = makeCtx({ chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: '上游超时' } } }] })
  const failingOps = createOps({ getCtx: () => failingCtx, ledger, confirms: createConfirmsStub(), getStewardId: () => SESSION })
  const failed = await failingOps.handle('outline.draft', { sessionId: SESSION })
  assert.equal(failed.ok, false)
  assert.ok(failed.error.message.includes('生成提纲失败') && failed.error.message.includes('上游超时'), '错误要可读')
})
