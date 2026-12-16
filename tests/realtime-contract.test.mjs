// 红灯基准：实时通道契约（PRD US-003 / FR-7）。
// 注意：seam 尚未与用户确认（steward Remote stream vs 直订阅宿主 sessionController），
// 本文件只断言「注册给宿主的 Remote 面里存在流式入口」这一抽象契约，不绑定具体实现路径。
// 若最终选择直订阅宿主，本文件需改写。
// 运行：node --test tests/

import test from 'node:test'
import assert from 'node:assert/strict'

import { createRemote } from '../dsh-steward/lib/remote.js'
import { createLedgerStub, createConfirmsStub, createCtxStub } from './helpers.mjs'

test('US-003/FR-7 steward 注册的 Remote 里存在流式入口', () => {
  const ledger = createLedgerStub()
  let captured = null
  const base = createCtxStub({
    typert: {
      register: (registration) => {
        captured = registration
        return () => {}
      },
      local: { list: () => [] },
    },
  })
  const ctx = {
    get: (name) => base.get(name),
    provide: () => () => {},
  }
  const register = createRemote({
    getCtx: () => ctx,
    ledger,
    confirms: createConfirmsStub(),
    getStewardId: () => null,
    logger: { warn: () => {}, error: () => {} },
  })
  register()
  assert.ok(captured, '应調用 typert.register')
  assert.ok(Array.isArray(captured.invocations))
  const streaming = captured.invocations.filter((inv) => {
    const text = JSON.stringify(inv)
    return /"kind":"stream"|"mode":"stream"|observe|follow|subscribe/.test(text)
  })
  assert.ok(streaming.length > 0, '注册的 invocations 里应有流式/订阅入口（当前只有 call）')
  assert.ok(
    streaming.some((inv) => /observe|follow|subscribe|stream/i.test(String(inv.method ?? inv.id ?? ''))),
    '流式入口应有可识别的方法名',
  )
})
