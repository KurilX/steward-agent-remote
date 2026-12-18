// 测试用最小台账：与 dsh-steward/lib/ledger.js 的对外形状一致（snapshot / mutate / audit / dir）。
// 只做内存存储，不落盘。

import os from 'node:os'
import path from 'node:path'

export function createLedgerStub(initial = {}) {
  const state = {
    version: 1,
    settings: {
      stewardId: null,
      confirmPolicy: { ask: 'once', answer: 'once', decide: 'once', model: 'twice', share: 'twice', adopt: 'twice' },
      imageBackend: 'auto',
      maxWatch: 40,
      autoDigest: { enabled: true },
      outlineAuto: { enabled: false },
      ...(initial.settings ?? {}),
    },
    watch: { ...(initial.watch ?? {}) },
    suggest: { ...(initial.suggest ?? {}) },
    digest: { ...(initial.digest ?? {}) },
    outline: { ...(initial.outline ?? {}) },
    audit: [...(initial.audit ?? [])],
  }

  return {
    dir: path.join(os.tmpdir(), 'dsh-steward-test-ledger'),
    snapshot: () => state,
    mutate: async (fn) => {
      const result = await fn(state)
      return result
    },
    audit: async (entry) => {
      const record = { at: new Date().toISOString(), stewardId: state.settings.stewardId ?? null, ...entry }
      state.audit.push(record)
      return record
    },
    state,
  }
}

export function createConfirmsStub(allowed = ['adopt', 'share', 'model', 'watch']) {
  return {
    issue: () => 'stub-token',
    consume: (token, kind) => ({ ok: allowed.includes(kind) }),
    size: () => 0,
  }
}

export function createCtxStub(services = {}) {
  return {
    get(name) {
      return services[name]
    },
  }
}
