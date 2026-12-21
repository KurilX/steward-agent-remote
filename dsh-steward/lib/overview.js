// dsh-steward / lib/overview.js
// 总览图：先写一份 HTML（一定能开），再尝试用 officeKit 把 DOCX 渲染成 PNG。
// 渲染失败就把失败原因如实带回去降级成 HTML，绝不假装成功。

import { tagged } from './groups.js'
import { timeline } from './board.js'
import { snapshotPoster } from './poster.js'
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
    para('项目思维导图', {bold:true, size:24}),
    ...rows.map(r=>para('总管家 → '+tagged(r.tag,r.display)+' → '+(r.lastLine || '暂无进展').slice(0,90))),
    ...['todo','review'].flatMap(kind=>[para(kind==='todo'?'待办':'待验收',{bold:true,size:24}),
      ...(meta.memos || []).filter(m=>m.kind===kind&&!m.doneAt).map(m=>para('□ '+m.text))]),
    para('工作时间线',{bold:true,size:24}),
    ...timeline(rows,meta.jobs).slice(0,8).map(e=>para(new Date(e.at).toLocaleString('zh-CN')+' · '+e.label+' · '+e.title)),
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

// ───────────────────────── 总览面板页（HTML，三区块） ─────────────────────────
//
// 0.3（PRD FR-12 / OQ-5 / 小决定-2/3）：总览的主形态是独立可路由的 HTML 页面，
// 不是图片。页面由三块组成：任务提纲（全文 + 过长折叠）、执行进度、待拍板事项。
// 同时整个页面也标明视角（owner / viewer 只读），viewer 走 steward 自己的出口拿数据。

const OUTLINE_COLLAPSE_CHARS = 600
const OUTLINE_COLLAPSE_LINES = 8

// 0.3.11：提纲四节（目标 / 已完成 / 正在做 / 阻碍）——每节用不同颜色的标签开头。
const OUTLINE_SECTIONS = [
  { key: 'goal', label: '目标', aliases: ['目标', '目的'] },
  { key: 'done', label: '已完成', aliases: ['已完成', '已做', '已做完', '完成', '完成情况'] },
  { key: 'doing', label: '正在做', aliases: ['正在做', '正在进行', '在做', '进行中', '当前在做'] },
  { key: 'blocked', label: '阻碍', aliases: ['阻碍', '卡点', '阻塞', '卡住', '卡着', '遇到的问题'] },
]

function matchOutlineSection(line) {
  let text = String(line ?? '').trim()
  if (text === '') return null
  text = text.replace(/^(?:(?:#{1,6}\s*)|(?:[-•*]\s+)|(?:\d+[.、)）]\s*))+/, '')
  text = text.replace(/^(?:\*\*|__)\s*/, '')
  let alias = ''
  let content = ''
  const bracket = /^[【\[]\s*([^】\]]+?)\s*[】\]]\s*[:：]?\s*(.*)$/.exec(text)
  if (bracket) {
    alias = bracket[1]
    content = bracket[2]
  } else {
    const plain = /^([^:：\n]{1,10})\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/.exec(text)
    if (plain) {
      alias = plain[1]
      content = plain[2]
    } else {
      const bare = /^([^:：\n]{1,10})\s*(?:\*\*|__)?\s*$/.exec(text)
      if (!bare) return null
      alias = bare[1]
    }
  }
  alias = alias.replace(/[*_`]/g, '').trim()
  const def = OUTLINE_SECTIONS.find((item) => item.aliases.includes(alias))
  if (!def) return null
  content = content.replace(/^(?:\*\*|__)\s*/, '').replace(/\s*(?:\*\*|__)\s*$/, '').trim()
  return { key: def.key, label: def.label, content }
}

/** 把提纲正文拆成四节；没有节标题返回 null（调用方走原样 `<pre>` 兜底）。 */
function parseOutlineSections(text) {
  const raw = String(text ?? '').replace(/\r\n?/g, '\n')
  const sections = []
  const rest = []
  let current = null
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const hit = matchOutlineSection(trimmed)
    if (hit) {
      current = { key: hit.key, label: hit.label, lines: [] }
      if (hit.content !== '') current.lines.push(hit.content)
      sections.push(current)
      continue
    }
    const body = trimmed.replace(/^[-•*]\s+/, '')
    if (current) current.lines.push(body)
    else rest.push(body)
  }
  if (sections.length === 0) return null
  return { sections: sections.map((s) => ({ key: s.key, label: s.label, text: s.lines.join('\n') })), rest }
}

function outlineBodyHtml(outline) {
  const parsed = parseOutlineSections(outline)
  if (!parsed) return `<pre class="outline">${xmlEscape(outline)}</pre>`
  const parts = []
  if (parsed.rest.length > 0) parts.push(`<div class="outline-rest">${xmlEscape(parsed.rest.join('\n'))}</div>`)
  for (const section of parsed.sections) {
    const text = section.text.trim()
    parts.push(`<div class="outline-sec outline-sec-${xmlEscape(section.key)}"><span class="outline-tag outline-tag-${xmlEscape(section.key)}">${xmlEscape(section.label)}</span>${
      text !== '' ? `<pre class="outline">${xmlEscape(text)}</pre>` : '<div class="outline-empty">暂无</div>'
    }</div>`)
  }
  return `<div class="outline-sections">${parts.join('')}</div>`
}
const boardStyle = `
*{box-sizing:border-box}body{background:#eef3f7;color:#1a3145;font:15px/1.65 "Microsoft YaHei UI","Microsoft YaHei",sans-serif}
.wrap{max-width:1200px;padding:22px}.mast{background:radial-gradient(ellipse at 95% 0,#205b62,transparent 62%),#112d41;border-radius:23px;color:white;padding:25px 30px;box-shadow:0 9px 22px #15334d14}
.mast h1{font-size:29px;font-weight:700;letter-spacing:1px}.eyebrow{font:600 12px/1.6 Consolas,monospace;color:#86e0d3;letter-spacing:2px}
.mast .sub{color:#c0d6e1}.stats{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;border-top:1px solid #ffffff30;padding-top:16px;margin-top:18px}
.stats span{color:#c2d9e1;font-size:14px}.stats b{display:block;color:white;font:600 30px/1.15 "Segoe UI",sans-serif}.stats span:nth-child(2) b{color:#74e2c5}.stats span:nth-child(3) b{color:#ffd186}
.grid{gap:16px;margin-top:16px}.card{padding:20px;border:1px solid #dfe8ed;border-radius:18px;box-shadow:0 3px 7px #14304706;overflow-wrap:anywhere}
.card h2{font-size:18px;display:flex;align-items:center;gap:10px;margin-bottom:16px}.card h2:before{content:"";width:5px;height:18px;background:#14897f;border-radius:5px}
.card.amber h2:before{background:#e19c3c}.card.violet h2:before{background:#7761c7}
.tree{display:grid;grid-template-columns:120px minmax(0,1fr);align-items:center}
.root{background:#14364d;color:#fff;text-align:center;border-radius:12px;padding:14px 0;font-weight:bold}
.branches{position:relative;padding-left:25px}.branches:before{content:"";position:absolute;top:50%;left:0;width:26px;border-top:2px solid #b3c6d1}
.branch{position:relative;padding:6px 0 6px 25px;display:grid;grid-template-columns:minmax(130px,25%) minmax(0,1fr);align-items:center;--tone:#26867c;--tint:#edf8f4}
.branch:nth-child(3n+2){--tone:#5066aa;--tint:#eff3ff}.branch:nth-child(3n){--tone:#946321;--tint:#fff6e6}
.branch:before{content:"";position:absolute;left:0;top:0;bottom:0;border-left:2px solid #b3c6d1}
.branch:first-child:before{top:50%}.branch:last-child:before{bottom:50%}
.branch:after{content:"";position:absolute;left:0;top:50%;width:25px;border-top:2px solid #b3c6d1}
.node{padding:10px 13px;background:var(--tint);border-left:4px solid var(--tone);border-radius:10px;color:var(--tone);font-weight:700}
.node small,.memo small{display:block;font-weight:400}.leaf{position:relative;margin-left:18px;padding:8px 12px;border-radius:10px;border:1px solid #dbe7ee;font-size:14px}
.leaf:before{content:"";position:absolute;top:50%;left:-19px;width:18px;border-top:2px solid #c1d2dc}
.leaf b,.memo small{color:var(--tone,#667d8d);font-size:13px}.leaf p{margin:2px 0}
.event{display:grid;grid-template-columns:108px minmax(0,1fr);gap:12px}.event time{font:600 14px/1.8 Consolas,monospace;color:#526c7d}
.event>div{padding:0 0 14px 18px;position:relative;border-left:2px solid #d6e7eb}.event:last-child>div{padding-bottom:0}
.event>div:before{content:"";width:10px;height:10px;border-radius:50%;background:#158779;box-shadow:0 0 0 4px #e0f4f0;position:absolute;top:7px;left:-6px}
.event p{margin:3px 0;font-size:14px;color:#52677b;white-space:pre-line}.event em{font-size:12px;font-style:normal;color:#146959;background:#e2f5ef;border-radius:6px;padding:3px 7px;margin-right:8px}
.memo{padding:9px 0;border-top:1px solid #e5ecf1;display:flex;gap:11px}.memo:before{content:"";margin-top:5px;flex:none;width:13px;height:13px;border:2px solid #83aaa6;border-radius:5px}.amber .memo:before{border-color:#d6a15e}
.role{margin:16px 0}.empty{color:#63788d}.item h3{font-size:15px}.meta{font-size:13px}
@media(max-width:700px){.wrap{padding:10px}.mast,.card{padding:15px}.tree,.branch{display:block}.leaf{margin:6px 0}.leaf:before,.branches:before{display:none}.branches{padding-left:10px}.branch{padding-left:15px}.branch:after{width:15px}.branch:first-child:before{top:0}.stats{gap:4px}.stats span{font-size:12px}.stats b{font-size:24px}.event{grid-template-columns:64px minmax(0,1fr)}.event time{font-size:12px}.mast h1{font-size:23px}}
`

function boardHtml(list, meta, now, title) {
  const esc = xmlEscape
  const short = (value,n=125) => {
    const text = String(value || '').replace(/\s+/g,' ').trim()
    return esc(text.length>n ? text.slice(0,n)+'…' : text)
  }
  const stamp = ms => new Date(ms).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
  const todos = (meta.memos || []).filter(m=>!m.doneAt)
  const todo = todos.filter(m=>m.kind==='todo')
  const review = todos.filter(m=>m.kind==='review')
  const jobs = meta.jobs || []
  const planned = jobs.filter(j=>j.status==='planned')
  const stats = [['常用会话',list.length],['运行中',list.filter(r=>r.running || r.status==='working').length],
    ['待拍板',list.filter(r=>r.status==='needs-you'||r.pendingItems?.length).length],['待办',todo.length],['待验收',review.length]]
  const mast = '<header class="mast"><div class="eyebrow">STEWARD &nbsp; / &nbsp; WORKSPACE</div><h1>'+esc(title)+'</h1><div class="sub">'+
    esc(new Date(now).toLocaleString('zh-CN'))+' 更新'+(meta.summaryTime?'　·　最近汇总 '+esc(stamp(meta.summaryTime)):'')+'</div><div class="stats">'+
    stats.map(([k,v])=>'<span><b>'+v+'</b>'+k+'</span>').join('')+'</div></header>'
  const card = (name,body,cls='')=>'<section class="card '+cls+'"><h2>'+name+'</h2>'+(body||'<div class="empty">暂无记录</div>')+'</section>'
  const tree = list.map((row,i)=>{
    const sections = parseOutlineSections(row.outline)?.sections || []
    const section = k=>sections.find(s=>s.key===k)?.text
    const links = (row.children || []).map(c=>[c.label || c.display || c.sessionId,statusLabel(c.status)].join(' · ')).join('　/　')
    const lines = [['目标',section('goal')],['进展',row.brief?.situation || section('doing') || section('done') || row.lastLine],
      ['阻碍',section('blocked')],['待决',row.pendingSummary?.join('；') || row.brief?.decisions],['子任务',links]]
      .filter(([,v])=>v && !/^(无|暂无|—)[。！]?$/.test(v))
    const group = row.tag !== list[i-1]?.tag && (row.tag || i) ? '<h3>'+esc(row.tag || '未分组')+'</h3>' : ''
    return group+'<div class="branch"><div class="node">'+esc(row.display || row.sessionId)+'<small>'+esc(statusLabel(row.status))+' · '+esc(formatWhen(row.updatedAt,now))+'</small></div><div class="leaf">'+
      (lines.map(([k,v])=>'<p><b>'+k+'　</b>'+short(v,meta.poster?105:340)+'</p>').join('') || short(row.model?.label || '暂无进展记录'))+'</div></div>'
  }).join('')
  function checklist(items) {
    return items.slice(0,meta.poster?6:items.length).map(m=>'<div class="memo"><div><small>'+esc(m.project || m.source)+'</small>'+short(m.text,meta.poster?105:1600)+'</div></div>').join('')+
      (meta.poster && items.length>6 ? '<small>另有 '+(items.length-6)+' 项，详见清单</small>':'')
  }
  const events = timeline(list,jobs).map(e=>e.label==='最近活动' && meta.poster ? {...e,note:''} : e)
  const line = (at,label,name,note)=>'<div class="event"><time>'+esc(stamp(at))+'</time><div><em>'+esc(label)+'</em><strong>'+short(name,120)+'</strong>'+(note?'<p>'+short(note,meta.poster?140:600)+'</p>':'')+'</div></div>'
  const content = card('项目思维导图',tree?'<div class="tree"><div class="root">总管家</div><div class="branches">'+tree+'</div></div>':'','span2')+
    card('待办 · '+todo.length,checklist(todo))+card('待验收 · '+review.length,checklist(review),'amber')+
    card('工作时间线',events.slice(0,meta.poster?7:24).map(e=>line(e.at,e.label,e.title,e.note)).join(''),'span2 violet')+
    (planned.length?card('接下来 · 排班表',planned.slice(0,meta.poster?4:planned.length).map(j=>line(j.at,'计划',j.text)).join(''),'span2'):'')
  return {mast,content}
}

const OVERVIEW_STYLE = `
body{font:15px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:0;color:#1B1F24;background:#F5F6F8}
body.dark{color:#E8EAED;background:#16181C}
.wrap{max-width:1080px;margin:0 auto;padding:24px 16px 40px}
h1{font-size:22px;margin:0 0 4px}
.sub{font-size:13px;color:#6B7280;margin:0 0 4px}
.role{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;border:1px solid #D0D7E2;color:#6B7280;margin-top:6px}
.grid{display:grid;gap:16px;margin-top:20px}
@media (min-width:900px){.grid{grid-template-columns:1fr 1fr}.span2{grid-column:1 / -1}}
.card{background:#fff;border:1px solid #E3E7EE;border-radius:14px;padding:16px;min-width:0}
body.dark .card{background:#1F2228;border-color:#333842}
.card h2{font-size:16px;margin:0 0 12px}
.item{padding:10px 0;border-top:1px solid #EEF1F5;min-width:0}
.item:first-of-type{border-top:0;padding-top:0}
.item h3{font-size:14px;margin:0 0 4px;font-weight:650;overflow-wrap:anywhere}
.meta{font-size:12px;color:#6B7280;line-height:1.5}
.outline{font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0 0;font-family:inherit}
.outline-sections{display:flex;flex-direction:column;gap:10px;margin-top:8px}
.outline-sec{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:10px 12px;border-radius:10px;border:1px solid #E3E7EE;border-left-width:4px;background:#F8FAFC;min-width:0}
body.dark .outline-sec{background:#181B20;border-color:#333842}
.outline-tag{display:inline-flex;align-items:center;padding:2px 10px;border-radius:999px;font-size:12.5px;line-height:1.5;font-weight:700;white-space:nowrap}
.outline-sec .outline{font-size:14px;line-height:1.75;margin:0;width:100%}
.outline-sec-goal{border-left-color:#2E9B57}.outline-tag-goal{background:#E6F6EC;color:#1B7F4B}
.outline-sec-done{border-left-color:#2563EB}.outline-tag-done{background:#E8F0FE;color:#2563EB}
.outline-sec-doing{border-left-color:#B26B00}.outline-tag-doing{background:#FFF4E5;color:#B26B00}
.outline-sec-blocked{border-left-color:#B42318}.outline-tag-blocked{background:#FDECEC;color:#B42318}
body.dark .outline-tag-goal{background:#153826;color:#6FD494}
body.dark .outline-tag-done{background:#18294B;color:#8AB4FF}
body.dark .outline-tag-doing{background:#3A2A12;color:#F0B868}
body.dark .outline-tag-blocked{background:#3E1A1A;color:#FF8F8F}
.outline-rest{font-size:13px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere;color:#6B7280;margin-top:6px}
.outline-empty{font-size:13px;color:#8A94A6}
details{margin-top:6px}
summary{cursor:pointer;font-size:13px;color:#2563EB;min-height:32px;display:flex;align-items:center}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600}
.working{background:#FFF4E5;color:#B26B00}.needs-you{background:#FDECEC;color:#B42318}
.queued{background:#EEF2FF;color:#3B4CCA}.idle{background:#EAF7EE;color:#1B7F4B}.cold{background:#F1F3F5;color:#6B7280}
.progress{width:100%;height:6px;border-radius:3px;background:#EEF1F5;overflow:hidden;margin-top:4px}
.progress>span{display:block;height:100%;background:#4E86C8}
.mono{font-size:12px;color:#6B7280;overflow-wrap:anywhere;word-break:break-all}
.foot{margin-top:24px;font-size:12px;color:#8A94A6}
.empty{font-size:13px;color:#8A94A6;padding:6px 0}
@media (max-width:899px){.wrap{padding:16px 12px 32px}}
`

function statusLabel(status) {
  const labels = { working: '运行中', 'needs-you': '等你拍板', queued: '排队中', idle: '空闲', cold: '已休眠' }
  return labels[status] ?? (status ? String(status) : '未知')
}

function formatWhen(value, now) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—'
  const diff = Math.max(0, (now ?? Date.now()) - value)
  if (diff < 60000) return `${Math.round(diff / 1000)} 秒前`
  if (diff < 3600000) return `${Math.round(diff / 60000)} 分钟前`
  if (diff < 86400000) return `${Math.round(diff / 3600000)} 小时前`
  const d = new Date(value)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function pressureText(pressure) {
  if (!pressure || !pressure.pressureTokens) return '—'
  if (pressure.contextWindow) return `${pressure.pressureTokens} / ${pressure.contextWindow}`
  return String(pressure.pressureTokens)
}

function outlineBlock(row) {
  const outline = typeof row.outline === 'string' && row.outline.trim() !== '' ? row.outline : null
  if (!outline) {
    return `<div class="item"><h3>${xmlEscape(tagged(row.tag,row.display || row.sessionId || ''))}</h3><div class="empty">未写提纲</div></div>`
  }
  const lines = outline.split('\n').length
  const long = outline.length > OUTLINE_COLLAPSE_CHARS || lines > OUTLINE_COLLAPSE_LINES
  const body = outlineBodyHtml(outline)
  // 短提纲直接展示全文；长提纲收进 <details>（默认收起，点「展开」看全文）。两种都带「展开 / 收起」控件，
  // 页面里始终可找到，避免用户以为内容只有首行。
  if (!long) {
    return `<div class="item"><h3>${xmlEscape(tagged(row.tag,row.display || row.sessionId || ''))}</h3>
<details open><summary>展开 / 收起全文</summary>${body}</details></div>`
  }
  return `<div class="item"><h3>${xmlEscape(tagged(row.tag,row.display || row.sessionId || ''))}</h3>
<details><summary>展开全文（${outline.length} 字 / ${lines} 行）</summary>${body}</details></div>`
}

function progressBlock(row, now) {
  const pending = Array.isArray(row.pendingInput) ? row.pendingInput.length : 0
  const queue = typeof row.queueCount === 'number' ? row.queueCount : 0
  const p = row.pressure && typeof row.pressure === 'object' ? row.pressure : null
  const ratio = p && p.pressureTokens && p.contextWindow ? Math.min(100, Math.max(0, Math.round((p.pressureTokens / p.contextWindow) * 100))) : null
  const children = Array.isArray(row.children) ? row.children.length : 0
  return `<div class="item"><h3>${xmlEscape(tagged(row.tag,row.display || row.sessionId || ''))} <span class="badge ${xmlEscape(row.status || 'idle')}">${xmlEscape(statusLabel(row.status))}</span></h3>
<div class="meta">${row.running ? '运行中' : '未在运行'} · 排队 ${queue} · 待输入 ${pending} · 上下文压力 ${xmlEscape(pressureText(p))}${children > 0 ? ` · 子会话 ${children}` : ''} · 最近活动 ${xmlEscape(formatWhen(row.updatedAt, now))}</div>
${ratio !== null ? `<div class="progress"><span style="width:${ratio}%"></span></div>` : ''}
${row.model && row.model.label ? `<div class="mono">${xmlEscape(row.model.label)}</div>` : ''}</div>`
}

function pendingBlock(rows, now) {
  const items = []
  for (const row of rows) {
    const list = Array.isArray(row.pendingItems) && row.pendingItems.length > 0
      ? row.pendingItems
      : (Array.isArray(row.pendingSummary) ? row.pendingSummary.map((text) => ({ kind: 'note', text: String(text) })) : [])
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const kind = item.kind === 'question' ? '提问' : (item.kind === 'action-card' ? '行动卡' : '待处理')
      const state = item.kind === 'question' ? (item.state === 'continued' ? '可答' : (item.state === 'open' ? '模型中' : '')) : ''
      const title = item.title || item.text || item.header || ''
      const waiting = typeof item.at === 'number' && item.at > 0 ? ` · 已等待 ${formatWhen(item.at, now)}` : ''
      items.push(`<div class="item"><h3>${xmlEscape(title)}</h3><div class="meta">${xmlEscape(kind)}${state ? ` · ${state}` : ''} · 会话：${xmlEscape(tagged(row.tag,row.display || row.sessionId || ''))}${waiting}</div></div>`)
    }
  }
  if (items.length === 0) return '<div class="empty">暂无待拍板事项</div>'
  return items.join('\n')
}

/**
 * 总览面板页（独立 HTML）。owner 与 viewer 共用；viewer 只读，页面里只放只读数据。
 * 返回完整 HTML 文档字符串。
 */
export function buildOverviewHtml(rows, meta = {}) {
  const now = typeof meta.now === 'number' ? meta.now : Date.now()
  const list = (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object')
  const viewer = meta.viewer === true || meta.readOnly === true
  const roleText = viewer ? '只读 · 分享连接者（viewer）视角：可查看，不能操作' : '总管家（owner）视角：可操作；只读分享连接者只能查看'
  const outlineHtml = list.length === 0
    ? '<div class="empty">暂无常用会话</div>'
    : list.map(outlineBlock).join('\n')
  const progressHtml = list.length === 0
    ? '<div class="empty">暂无常用会话</div>'
    : list.map((row) => progressBlock(row, now)).join('\n')
  const pendingHtml = pendingBlock(list, now)
  const title = meta.title ?? '总管家总览'
  const board = boardHtml(list,meta,now,title)
  const sections = meta.poster ? '' : `
  <section class="card span2" aria-label="任务提纲"><h2>任务提纲</h2>${outlineHtml}</section>
  <section class="card" aria-label="执行进度"><h2>执行进度</h2>${progressHtml}</section>
  <section class="card" aria-label="待拍板事项"><h2>待拍板</h2>${pendingHtml}</section>`
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${xmlEscape(title)}</title><style>${OVERVIEW_STYLE}${boardStyle}</style></head>
<body><div class="wrap">
${board.mast}
<div class="grid">${board.content}${sections}</div>
${meta.poster ? '<p class="foot">DSH　/　总管家　 · 　近期动态与事项摘录　 · 　完整记录见面板</p>' : '<div class="role">'+xmlEscape(roleText)+'</div>'}
</div></body></html>`
}

// ───────────────────────── HTML 降级（导出行） ─────────────────────────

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

export function overviewOutputDir() {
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
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
  const dir = overviewOutputDir()
  const meta = {
    jobs:options.jobs, memos:options.memos, summaryTime:options.summaryTime,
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
  fs.writeFileSync(htmlFile, buildOverviewHtml(rows, { ...meta, now: Date.now() }), 'utf8')

  if (!wantPng) {
    return { ok: true, path: htmlFile, format: 'html', message: `总览已生成为 HTML：${htmlFile}` }
  }

  const output = path.join(dir, 'overview-'+stamp+'.png')
  let error
  try {
    await snapshotPoster(buildOverviewHtml(rows,{...meta,poster:true}),output)
    return {ok:true,format:'png',path:output,message:'总览图已生成：'+output}
  } catch (err) { error = String(err.message || '').split('\n')[0].slice(0,100) }
  const officeKit = options.ctx?.get?.('officeKit')
  if (!officeKit?.renderImages) {
    return {
      ok: true,
      path: htmlFile,
      format: 'html',
      message: `图片导出不可用（${error}），已生成完整 HTML：${htmlFile}`,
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
