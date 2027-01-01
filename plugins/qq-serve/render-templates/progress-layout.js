import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const assetDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'progress')
const bossIcons = {
  '史莱姆王': 'King_Slime.png', '克苏鲁之眼': 'Eye_of_Cthulhu.png', '世界吞噬者': 'Eater_of_Worlds.png',
  '克苏鲁之脑': 'Brain_of_Cthulhu.png', '蜂后': 'QueenBee.png', '巨鹿': 'Deerclops.png', '骷髅王': 'Skeletron.png',
  '血肉墙': 'Wall_of_Flesh.png', '史莱姆皇后': 'Queen_Slime.png', '毁灭者': 'The_Destroyer.png',
  '机械骷髅王': 'Skeletron_Prime.png', '双子魔眼': 'The_Twins.png', '世纪之花': 'Plantera.png', '石巨人': 'Golem.png',
  '猪龙鱼公爵': 'Duke_Fishron.png', '光之女皇': 'Empress_of_Light.png', '拜月教教徒': 'Lunatic_Cultist.png', '月亮领主': 'Moon_Lord.png',
}
const eventIcons = {
  '哥布林入侵': 'Goblin.png', '哥布林军队': 'Goblin.png', '海盗入侵': 'Flying_Dutchman.png', '日食': 'eclipse.png',
  '火星人入侵': 'Martian_Saucer.png', '冰雪女王': 'Ice_Queen.png', '南瓜王': 'Pumpking.png',
}
const palettes = {
  space: { bg: '#0b1426', panel: '#14233b', ink: '#e9f0ff', muted: '#a0b0cf', accent: '#9cc4ff', good: '#9cddbf', no: '#e59a96', rule: '#293b58' },
  pixel: { bg: '#222c32', panel: '#303e3e', ink: '#f6efd9', muted: '#bbc7b8', accent: '#f1d496', good: '#c0dca2', no: '#e8a09a', rule: '#4b5d50' },
  cream: { bg: '#fcf3e8', panel: '#fffaf3', ink: '#4a3930', muted: '#80695b', accent: '#96563b', good: '#476747', no: '#b94e45', rule: '#e3d2bd' },
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])
const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null
const percent = (value, count, total) => {
  const explicit = finite(value)
  if (explicit !== null) return Math.max(0, Math.min(100, explicit))
  return total > 0 ? Math.max(0, Math.min(100, count / total * 100)) : 0
}
const countText = value => value === null ? '—' : Number.isInteger(value) ? String(value) : value.toFixed(1)
const imageData = filename => {
  if (!filename) return ''
  const file = path.join(assetDir, filename)
  if (!fs.existsSync(file)) return ''
  return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64')
}

function tile(row, type, p, x, y, width = 138) {
  const name = String(row.Name || '未知项目').slice(0, 30)
  const done = row.Downed === true
  const image = imageData((type === 'boss' ? bossIcons : eventIcons)[name])
  const count = finite(row.KillCount)
  const countLabel = type === 'boss' && count !== null ? '<text x="' + (x + width / 2) + '" y="' + (y + 119) + '" fill="' + p.muted + '" font-size="13" text-anchor="middle">' + count + ' 击杀</text>' : ''
  const badge = '<circle cx="' + (x + width - 16) + '" cy="' + (y + 17) + '" r="12" fill="' + (done ? p.good : p.no) + '"/><text x="' + (x + width - 16) + '" y="' + (y + 22) + '" fill="' + p.bg + '" font-size="16" font-weight="700" text-anchor="middle">' + (done ? '✓' : '✗') + '</text>'
  const art = image ? '<image href="' + image + '" x="' + (x + (width - 68) / 2) + '" y="' + (y + 13) + '" width="68" height="68" preserveAspectRatio="xMidYMid meet"/>' : '<rect x="' + (x + (width - 54) / 2) + '" y="' + (y + 17) + '" width="54" height="54" fill="' + p.rule + '"/><text x="' + (x + width / 2) + '" y="' + (y + 54) + '" fill="' + p.muted + '" font-size="24" text-anchor="middle">?</text>'
  return '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="142" rx="5" fill="' + p.panel + '" stroke="' + p.rule + '"/>' + badge + art + '<text x="' + (x + width / 2) + '" y="' + (y + 99) + '" fill="' + p.ink + '" font-size="15" text-anchor="middle">' + esc(name) + '</text>' + countLabel
}

function section(title, rows, type, summary, ratio, p, startY) {
  const cols = 6, width = 138, gap = 7, step = 151, perPage = 18
  const groups = []
  for (let i = 0; i < rows.length; i += perPage) groups.push(rows.slice(i, i + perPage))
  if (!groups.length) groups.push([])
  return groups.map(items => {
    const y0 = startY
    let body = '<text x="48" y="' + y0 + '" fill="' + p.ink + '" font-size="25" font-weight="700">' + title + '</text><text x="912" y="' + y0 + '" fill="' + p.accent + '" font-size="21" text-anchor="end">' + esc(summary) + '</text><rect x="48" y="' + (y0 + 14) + '" width="864" height="9" rx="4" fill="' + p.rule + '"/><rect x="48" y="' + (y0 + 14) + '" width="' + Math.round(864 * ratio / 100) + '" height="9" rx="4" fill="' + p.good + '"/>'
    items.forEach((row, index) => {
      const col = index % cols, line = Math.floor(index / cols)
      body += tile(row, type, p, 48 + col * (width + gap), y0 + 34 + line * step, width)
    })
    const height = y0 + 34 + Math.max(1, Math.ceil(items.length / cols)) * step + 16
    return '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="' + height + '" viewBox="0 0 960 ' + height + '" role="img"><title>' + title + '</title><g font-family="Microsoft YaHei,Noto Sans CJK SC,WenQuanYi Zen Hei,sans-serif"><rect width="960" height="' + height + '" fill="' + p.bg + '"/>' + body + '</g></svg>'
  })
}

export function renderProgressPages(data, serverName, theme = 'pixel') {
  const p = palettes[theme] || palettes.pixel
  const bosses = Array.isArray(data.Bosses) ? data.Bosses.filter(row => row && typeof row.Name === 'string') : []
  const events = Array.isArray(data.Events) ? data.Events.filter(row => row && typeof row.Name === 'string') : []
  const bossDone = bosses.filter(row => row.Downed === true).length
  const eventDone = events.filter(row => row.Downed === true).length
  const bossCount = finite(data.DownedBossCount) ?? bossDone
  const bossTotal = finite(data.TotalBossCount) ?? bosses.length
  const eventCount = finite(data.DownedEventCount) ?? eventDone
  const eventTotal = finite(data.TotalEventCount) ?? events.length
  const title = String(serverName || '未命名服务器').slice(0, 100)
  const bossPages = section('Boss 击杀进度', bosses, 'boss', countText(bossCount) + ' / ' + countText(bossTotal), percent(data.DownedBossPercent, bossCount, bossTotal), p, 112)
  const eventPages = section('事件进度', events, 'event', countText(eventCount) + ' / ' + countText(eventTotal), percent(data.DownedEventPercent, eventCount, eventTotal), p, 112)
  const first = bossPages[0].replace('<title>Boss 击杀进度</title>', '<title>' + esc(title) + ' · Boss 击杀进度</title>').replace('fill="' + p.bg + '"/>', 'fill="' + p.bg + '"/><text x="48" y="54" fill="' + p.ink + '" font-size="27" font-weight="700">世界进度：' + esc(title) + '</text>')
  return [first, ...bossPages.slice(1), ...eventPages]
}
