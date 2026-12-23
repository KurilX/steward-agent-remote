// 仓库根目录可直接作为 DSH bundle 安装：根清单指向 dsh-steward/ 内的实现与资源。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))

test('仓库根目录 package.json 是完整的 DSH bundle 清单', () => {
  const pkg = readJson('package.json')
  const sub = readJson('dsh-steward/package.json')

  assert.equal(pkg.name, sub.name)
  assert.equal(pkg.version, sub.version)
  // The first numbered changelog heading must ship with the same version as both manifests.
  const changelog = fs.readFileSync(path.join(root, 'dsh-steward/CHANGELOG.md'), 'utf8')
  const versioned = /^## (\d+\.\d+\.\d+)(?=\s|$)/m.exec(changelog)
  assert.equal(versioned?.[1], pkg.version, '最新版本说明应和根包、子包的版本一致')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines?.dsh, sub.engines?.dsh)
  assert.equal(pkg.dsh?.bundle?.patch, './dsh-steward/cordis.patch.yml')
  assert.deepEqual(pkg.dsh?.client, sub.dsh?.client)

  const checkExport = (key, expected) => {
    const value = pkg.exports?.[key]
    assert.equal(value, expected)
    const literal = value.replace('*', 'zh')
    assert.ok(fs.existsSync(path.resolve(root, literal)), `${key} 指向的文件应存在`)
  }
  checkExport('.', './dsh-steward/index.js')
  checkExport('./client', './dsh-steward/client.js')
  checkExport('./icon', './dsh-steward/icon.svg')
  checkExport('./locale/*.json', './locale/*.json')

  assert.ok(fs.existsSync(path.resolve(root, pkg.dsh.bundle.patch)))
  for (const file of ['dsh-steward/index.js', 'dsh-steward/client.js', 'dsh-steward/cordis.patch.yml', 'dsh-steward/lib', 'dsh-steward/locale/zh.json', 'dsh-steward/locale/en.json', 'dsh-steward/docs/DETAIL.md', 'dsh-steward/icon.svg']) {
    assert.ok(fs.existsSync(path.resolve(root, file)), `根包文件应存在: ${file}`)
  }
  assert.ok(pkg.files.includes('dsh-steward/index.js'))
  assert.ok(pkg.files.includes('dsh-steward/package.json'))
  assert.ok(pkg.files.includes('dsh-steward/cordis.patch.yml'))
  assert.ok(pkg.files.includes('dsh-steward/lib'))
  assert.ok(pkg.files.includes('dsh-steward/docs'))
  assert.ok(pkg.files.includes('locale/*.json'))

  const and = pkg.files.some((item) => item.startsWith('dsh-steward/')) && pkg.files.some((item) => item.startsWith('locale/'))
  assert.ok(and, '根包 files 应同时包含 dsh-steward 实现与根 locale')

  for (const language of ['zh', 'en']) {
    const meta = readJson(`locale/${language}.json`).meta
    assert.equal(meta.detail, 'dsh-steward/docs/DETAIL.md')
    assert.ok(fs.existsSync(path.resolve(root, meta.detail)), `${language} locale 的 detail 文档应存在`)
  }
  const client = fs.readFileSync(path.join(root, pkg.exports['./client']), 'utf8')
  assert.ok(client.includes(`id: '${pkg.name}'`), 'client.js 注册的模块 id 应与根包名一致')
})
