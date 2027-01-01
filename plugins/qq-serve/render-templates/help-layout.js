const themes = {
  space: ['#0b1426', '#14233b', '#e9f0ff', '#a0b0cf', '#9cc4ff', '#293b58', 18],
  pixel: ['#222c32', '#303e3e', '#f6efd9', '#bbc7b8', '#f1d496', '#4b5d50', 0],
  cream: ['#fcf3e8', '#fffaf3', '#4a3930', '#80695b', '#96563b', '#e3d2bd', 24],
}
const xml = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c],
  )
const wrap = (v, max) => {
  const out = []
  let line = '',
    size = 0
  for (const c of String(v)) {
    const n = /[^\x00-\xff]/.test(c) ? 2 : 1
    if (size + n > max) {
      out.push(line)
      line = ''
      size = 0
    }
    line += c
    size += n
  }
  if (line) out.push(line)
  return out
}
const tips = new Map([
  ['服务器', ''],
  ['服务器状态 服名', ''],
  ['在线', ''],
  ['进度 [服务器名]', 'Boss 击杀与事件'],
  ['账号', ''],
  ['注册 角色名', ''],
  ['绑定 角色名', '按提示在游戏内验证'],
  ['我的信息', '已绑定角色'],
  ['取消绑定', '取消待验证的请求'],
  ['账户服务说明', ''],
  ['改密码 新密码', ''],
  ['投票', ''],
  ['参与投票 选项', '编号或名称。多轮时用「投票 轮次名 选项」'],
  ['投票提案 内容', '多轮时用「投票提案 轮次名 内容」'],
  ['菜单', ''],
  ['帮助', ''],
  ['状态', '机器人状态'],
  ['测试', '检查机器人连接'],
])
function hint(item, section, scene) {
  let value = item.desc === '扩展插件提供' ? '' : item.desc || ''
  if (section !== '扩展指令') {
    value = tips.get(item.cmd) ?? value
    if (item.cmd === '在线抽奖')
      value = (value.includes('仅群主或管理员') ? '仅群主或管理员可发起，' : '') + '从已响应服随机抽取一名在线玩家'
  }
  if (scene === 'group' && item.channel?.includes('私聊')) return value ? value + ' · 仅私聊' : '仅私聊'
  return value
}
export function renderHelpPages(document, theme = 'pixel') {
  const [paper, panel, ink, muted, accent, , radius] = themes[theme] || themes.pixel
  const text = (x, y, value, size, color, weight = 400, anchor = 'start') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}">${xml(value)}</text>`
  const scene = document.scene === 'group' ? (document.mode === 'onebot' ? '群聊' : '群聊中请 @机器人') : '私聊'
  const pages = [[]]
  let y = 115
  for (const section of document.sections)
    for (const item of section.items) {
      const commands = wrap(item.cmd, 58),
        value = hint(item, section.title, document.scene)
      const stack = Array.from(item.cmd).length * 23 + Array.from(value).length * 18 > 690
      const lines = wrap(value, stack ? 72 : 54)
      const height =
        52 + Math.max(0, commands.length - 1) * 30 + (stack ? lines.length : Math.max(0, lines.length - 1)) * 25
      let rows = pages.at(-1)
      if (rows.length && y + height + 65 > 1440) {
        rows = []
        pages.push(rows)
        y = 115
      }
      if (rows.at(-1)?.section !== section) {
        if (rows.length) y += 23
        rows.push({ body: text(40, y + 16, section.title, 22, accent, 600) })
        y += 33
      }
      let b = `<rect x="40" y="${y}" width="740" height="${height}" rx="${radius / 2}" fill="${panel}"/>`
      commands.forEach((s, i) => {
        b += text(58, y + 35 + i * 30, s, 23, ink, 700)
      })
      lines.forEach((s, i) => {
        b += text(
          stack ? 58 : 760,
          y + 34 + (stack ? commands.length * 30 : 0) + i * 25,
          s,
          18,
          item.channel === '仅私聊' ? accent : muted,
          500,
          stack ? 'start' : 'end',
        )
      })
      y += height + 5
      rows.push({ section, body: b, bottom: y })
    }
  return pages.map((rows, i) => {
    const h = (rows.at(-1)?.bottom || 115) + 29
    const meta = scene + (pages.length > 1 ? ` · ${i + 1}/${pages.length}` : '')
    return `<svg xmlns="http://www.w3.org/2000/svg" width="820" height="${h}" viewBox="0 0 820 ${h}"><rect width="820" height="${h}" fill="${paper}"/><g font-family="Microsoft YaHei, Noto Sans CJK SC, sans-serif">${text(40, 71, '指令帮助', 36, ink, 700)}${text(780, 70, meta, 21, muted, 500, 'end')}${rows.map((row) => row.body).join('')}</g></svg>`
  })
}
