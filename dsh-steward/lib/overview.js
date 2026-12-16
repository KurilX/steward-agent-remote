// dsh-steward / lib/overview.js
// 总览图：先写一份 HTML（一定能开），再尝试用 officeKit 把 DOCX 渲染成 PNG。
// 渲染失败就把失败原因如实带回去降级成 HTML，绝不假装成功。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'

// ───────────────────────── 一个最小 ZIP 写入器（stored，不压缩） ─────────────────────────

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c
  }
  return table
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function buildZip(entries) {
  const chunks = []
  const central = []
  let offset = 0
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBytes, data)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(0, 12)
    cd.writeUInt16LE(0, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(nameBytes.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt16LE(0, 34)
    cd.writeUInt16LE(0, 36)
    cd.writeUInt32LE(0, 38)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, centralBuf, end])
}

// ───────────────────────── DOCX（一张表格） ─────────────────────────

const xmlEscape = (text) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

function para(text, { bold = false, size = 18, color = '333333', spacing = 0 } = {}) {
  const props = [
    `<w:spacing w:after="${spacing}" w:line="240" w:lineRule="auto"/>`,
    bold ? '<w:b/>' : '',
    `<w:color w:val="${color}"/>`,
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`,
  ]
    .filter(Boolean)
    .join('')
  const runs = `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`
  return `<w:p><w:pPr>${props}</w:pPr>${runs}</w:p>`
}

function cell(content, { width = 2000, background = null, border = 'D0D7E2' } = {}) {
  const shading = background ? `<w:shd w:val="clear" w:color="auto" w:fill="${background}"/>` : ''
  return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shading}<w:tcBorders>${['top', 'left', 'bottom', 'right']
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${border}"/>`)
    .join('')}</w:tcBorders><w:vAlign w:val="center"/></w:tcPr>${content}</w:tc>`
}

const STATUS_STYLE = {
  working: { label: '进行中', fill: 'FFF4E5', color: 'B26B00' },
  'needs-you': { label: '等你拍板', fill: 'FDECEC', color: 'B42318' },
  queued: { label: '排队中', fill: 'EEF2FF', color: '3B4CCA' },
  idle: { label: '空闲', fill: 'EAF7EE', color: '1B7F4B' },
  cold: { label: '已休眠', fill: 'F1F3F5', color: '6B7280' },
}

export function buildOverviewDocx(rows, meta = {}) {
  const header = ['会话', '状态', '模型', '最近动向']
  const tableRows = []
  tableRows.push(
    `<w:tr><w:trPr><w:tblHeader/></w:trPr>${header
      .map((title, index) => cell(para(title, { bold: true, size: 17, color: 'FFFFFF' }), { width: [2600, 1200, 1900, 3600][index], background: '4E86C8' }))
      .join('')}</w:tr>`,
  )
  for (const row of rows) {
    const style = STATUS_STYLE[row.status] ?? STATUS_STYLE.idle
    tableRows.push(
      `<w:tr>${cell(para(row.display, { size: 17, bold: true }), { width: 2600 })}${
        // 状态
        cell(para(style.label, { size: 16, color: style.color, bold: true }), { width: 1200, background: style.fill })
      }${cell(para(row.model?.label ?? '—', { size: 15, color: '555555' }), { width: 1900 })}${cell(
        para(row.lastLine ?? '', { size: 15, color: '555555' }),
        { width: 3600 },
      )}</w:tr>`,
    )
  }

  const body = [
    para(meta.title ?? '总管家总览', { bold: true, size: 28, color: '1B1F24', spacing: 120 }),
    para(meta.subtitle ?? '', { size: 16, color: '6B7280', spacing: 200 }),
    `<w:tbl><w:tblPr><w:tblW w:w="9300" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${[
      2600, 1200, 1900, 3600,
    ]
      .map((width) => `<w:gridCol w:w="${width}"/>`)
      .join('')}</w:tblGrid>${tableRows.join('')}</w:tbl>`,
    para('', { spacing: 120 }),
    para(meta.footer ?? '', { size: 14, color: '8A94A6' }),
  ].join('')

  return buildZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: 'word/document.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="700" w:right="700" w:bottom="700" w:left="700" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    },
  ])
}

// ───────────────────────── HTML 降级 ─────────────────────────

function buildHtml(rows, meta = {}) {
  const style = `body{font:15px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:24px;color:#1B1F24;background:#fff}
h1{font-size:20px;margin:0 0 4px}h2{font-size:13px;color:#6B7280;font-weight:400;margin:0 0 18px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #D0D7E2;padding:8px 10px;text-align:left;vertical-align:top}
th{background:#4E86C8;color:#fff;font-size:13px}td.n{font-weight:600}
.badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600}
.working{background:#FFF4E5;color:#B26B00}.needs-you{background:#FDECEC;color:#B42318}
.queued{background:#EEF2FF;color:#3B4CCA}.idle{background:#EAF7EE;color:#1B7F4B}.cold{background:#F1F3F5;color:#6B7280}
.f{margin-top:14px;font-size:12px;color:#8A94A6}`
  const body = rows
    .map((row) => {
      const label = STATUS_STYLE[row.status]?.label ?? row.status
      return `<tr><td class="n">${xmlEscape(row.display)}<br><span style="font-weight:400;font-size:12px;color:#8A94A6">${xmlEscape(
        row.sessionId,
      )}</span></td><td><span class="badge ${row.status}">${xmlEscape(label)}</span></td><td>${xmlEscape(
        row.model?.label ?? '—',
      )}</td><td>${xmlEscape(row.lastLine ?? '')}</td></tr>`
    })
    .join('')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xmlEscape(
    meta.title ?? '总管家总览',
  )}</title><style>${style}</style></head><body><h1>${xmlEscape(meta.title ?? '总管家总览')}</h1><h2>${xmlEscape(
    meta.subtitle ?? '',
  )}</h2><table><thead><tr><th>会话</th><th>状态</th><th>模型</th><th>最近动向</th></tr></thead><tbody>${body}</tbody></table><p class="f">${xmlEscape(
    meta.footer ?? '',
  )}</p></body></html>`
}

function outputDir() {
  const base = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh')
  const dir = path.join(base, 'state', 'dsh-steward', 'overview')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 画总览。返回 { ok, path, format, message }
 * @param {object[]} rows
 * @param {{format?: 'png'|'html', ctx?: any}} options
 */
export async function renderOverview(rows, options = {}) {
  const wantPng = options.format !== 'html'
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dir = outputDir()
  const meta = {
    title: '总管家总览',
    subtitle: `${new Date().toLocaleString('zh-CN')} · 共 ${rows.length} 个常用会话`,
    footer: '由 dsh-steward 生成。状态口径：working=在跑 / needs-you=等人拍板 / queued=排队 / idle=空闲 / cold=休眠。',
  }
  for (const row of rows) {
    // 调用方不保证带 pendingInput（面板路由和工具两条路都会调这里），缺了就按空数组算，
    // 否则一行数据不全会让整张总览图渲染失败。
    const pending = Array.isArray(row.pendingInput) ? row.pendingInput : []
    row.lastLine = row.lastLine ?? (pending.length > 0 ? `待处理：${pending.join('、')}` : row.model?.label ?? '')
  }

  const htmlFile = path.join(dir, `overview-${stamp}.html`)
  fs.writeFileSync(htmlFile, buildHtml(rows, meta), 'utf8')

  if (!wantPng) {
    return { ok: true, path: htmlFile, format: 'html', message: `总览已生成为 HTML：${htmlFile}` }
  }

  const officeKit = options.ctx?.get?.('officeKit')
  if (!officeKit?.renderImages) {
    return {
      ok: true,
      path: htmlFile,
      format: 'html',
      message: `这个 profile 没有 officeKit，PNG 生成不了，已降级成 HTML：${htmlFile}`,
    }
  }

  const docxFile = path.join(dir, `overview-${stamp}.docx`)
  try {
    fs.writeFileSync(docxFile, buildOverviewDocx(rows, meta))
    const result = await officeKit.renderImages({
      extension: 'docx',
      source: {
        key: `steward-overview-${stamp}`,
        version: stamp,
        read: async () => ({ bytes: new Uint8Array(fs.readFileSync(docxFile)), version: stamp }),
      },
      dpi: 140,
      maxImages: 4,
      maxPixels: 16_000_000,
      maxDimension: 4000,
      maxBytes: 20_000_000,
    })
    const first = result?.images?.[0]
    if (!first?.png) throw new Error('渲染结果里没有图片')
    const pngFile = path.join(dir, `overview-${stamp}.png`)
    fs.writeFileSync(pngFile, Buffer.from(first.png))
    const missing = Array.isArray(result?.missingFonts) ? result.missingFonts : []
    return {
      ok: true,
      path: pngFile,
      format: 'png',
      message: [
        `总览图已生成：${pngFile}（${first.width}×${first.height}）`,
        missing.length > 0 ? `注意：缺字体 ${missing.join('、')}，中文可能没渲染全，HTML 版在 ${htmlFile}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  } catch (err) {
    return {
      ok: true,
      path: htmlFile,
      format: 'html',
      message: `PNG 渲染失败（${err?.message ?? String(err)}），已降级成 HTML：${htmlFile}`,
    }
  }
}
