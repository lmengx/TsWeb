/* TSWeb 玩家管理客户端 —— 纯逻辑层（无 DOM、无网络）
 *
 * 为什么单独一个模块：玩家详情页有两块"算错了也看不出来"的逻辑——
 *   1. 已知 IP 的展示形态（首个 IP + `+N` 计数 + 折叠面板）
 *   2. 角色数据导入/导出的解析与 ops 构造（JSON Patch）
 * 它们原先混在 players.js 的 IIFE 里，只能靠真实浏览器点出来才能验证。
 * 抽到这里后可以直接 `import` 进来跑断言（见 test/players-io.test.mjs）。
 *
 * 现役引用方是 Vue 前端：ui/PlayerTools.vue 与 ui/original/utils/player-api.js
 * 都从这里 import（老原生客户端 players.js 已随 client/ 清理移除，本文件是 client/ 下仅存的
 * 两个仍被编译期依赖的模块之一，另一个是 permissions.js）。
 *
 * 约定：禁止 emoji；中文注释；引用位置写 `文件:行号`。
 */

export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  })
}

/** 时间格式化（秒级时间戳 / ISO / `yyyy-MM-dd HH:mm:ss` 都吃） */
export function fmtTime(s) {
  if (!s) return '-'
  if (/^\d+$/.test(s)) {
    var n = parseInt(s, 10)
    if (n <= 0) return '-'
    var d = new Date(n * 1000)
    return isNaN(d.getTime()) ? s : d.toLocaleString()
  }
  var iso = String(s).replace(' ', 'T')
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(iso)) iso += 'Z'
  var d2 = new Date(iso)
  return isNaN(d2.getTime()) ? s : d2.toLocaleString('zh-CN')
}

/**
 * 已知 IP 解析。数据库里的原始形态是 JSON 数组字符串（TShock 写入时
 * `JsonConvert.SerializeObject` 带缩进，形如 `"[\r\n  \"1.2.3.4\"\r\n]"`），
 * DLL 的 `PlayerDocument.SplitKnownIps` 会解析成数组；但字段一旦以**字符串**到达
 * （旧 DLL / 其它端点 / 将来改名），直接 `.join(', ')` 会抛 TypeError，
 * 而这行在详情页的字符串拼接里，会把**整页后续渲染全中断**。三种形态都兜住。
 */
export function knownIps(v) {
  if (!v) return []
  if (Array.isArray(v)) return v.filter(Boolean).map(String)
  var raw = String(v).trim()
  if (!raw) return []
  // 先按 JSON 数组试（DB 里的原始形态）
  if (raw.charAt(0) === '[') {
    try {
      var parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String)
    } catch (e) { /* 落到下面的分隔符拆分 */ }
  }
  // 兜底：逗号（中英文）/ 分号（中英文）/ 制表符 / 换行 / 空白 分隔。
  // 顺带剥掉残留的 JSON 结构字符（方括号、引号）——万一形如 "[1.1.1.1, 2.2.2.2" 这种
  // 被截断的坏 JSON，不能把 '[' 或引号带进 IP 里显示。
  return raw
    .replace(/[[\]"']/g, ' ')
    .split(/[,，;；\t\n\s]+/)
    .filter(Boolean)
}

/** 不向归属地服务发送非公网地址。旧游戏端无法单独排除这些地址时也禁止整单提交。 */
export function isLocalIp(ip) {
  const s = String(ip ?? '').trim()
  if (s.includes(':')) {
    if (!/^[a-f0-9:.]+$/i.test(s)) return true
    let v6
    try { v6 = new URL('http://[' + s + ']/').hostname.slice(1, -1) } catch { return true }
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(v6)
    if (mapped) {
      const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16)
      return isLocalIp([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'))
    }
    const [first, second] = v6.split(':')
    const prefix = parseInt(second || '0', 16)
    return !/^[23][0-9a-f]{3}$/.test(first) || first === '2002' ||
      (first === '2001' && (prefix < 0x200 || prefix === 0xdb8)) ||
      (first === '3fff' && prefix < 0x1000)
  }
  const bytes = s.split('.').map(Number)
  if (bytes.length !== 4 || bytes.join('.') !== s || bytes.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = bytes
  return [0, 10, 127].includes(a) || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
}

/** 体积格式化 */
export function fmtSize(n) {
  var b = Number(n) || 0
  if (b < 1024) return b + ' B'
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB'
  return (b / 1024 / 1024).toFixed(2) + ' MB'
}

/** 宽容取数：从左到右第一个能解析成整数的值（旧/新字段名混用的兼容层） */
export function num() {
  for (var i = 0; i < arguments.length; i++) {
    var v = arguments[i]
    if (v == null || v === '') continue
    var n = parseInt(v, 10)
    if (!isNaN(n)) return n
  }
  return null
}

/**
 * 归属地文案：把宿主 /api/base/ip-lookup 的回包转成一行显示文本。
 *
 * addr 里通常重复包含省/市（例如 pro=北京 city=北京 addr=北京市朝阳区…），
 * 去掉已显示的部分只留街道级信息 —— 旧版 `formatIpLocation` 就是这么做的
 * （UserDetailView.vue:401-416），否则会出现"北京 北京 北京市朝阳区"这种重复。
 */
export function ipLocationText(d) {
  if (!d) return '未知'
  var parts = []
  if (d.pro) parts.push(d.pro)
  // 省份与城市同名时只显示一次（旧版 `formatIpLocation` 的 `loc.city !== loc.pro` 判断）
  if (d.city && d.city !== d.pro) parts.push(d.city)
  if (d.addr) {
    var residual = String(d.addr).replace(d.pro, '').replace(d.city || '', '').trim()
    if (residual) parts.push(residual)
  }
  return parts.join(' ') || '未知'
}

/**
 * 「已知 IP」摘要行 + 折叠面板的 HTML（旧版形态，UserDetailView.vue:2408-2445）。
 *
 * 形态要点：
 *   - 摘要行只显示 ipList[0]。TShock 的 KnownIps 是登录时**追加**写入
 *     （TShockAPI/TShock.cs:549-573，超 100 条 RemoveAt(0)），所以 0 号是最早注册的 IP。
 *     这是旧版既有形态，本次修复只还原"怎么显示"，不改"显示哪一个"。
 *   - 后面跟 `+N` 计数与箭头；点开才列出全部 IP，逐个可查归属地。
 *   - 无 IP 时退化成不可点的「无」（旧版同样显示 无）。
 */
export function ipSummaryHtml(ips) {
  var list = ips || []
  if (!list.length) return '<span class="tswp-ip-summary empty">无</span>'
  var rest = list.length - 1
  var chev = '<svg class="tswp-ip-chev" id="tswp-ip-chev" width="11" height="11" viewBox="0 0 24 24" fill="none"'
    + ' stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">'
    + '<polyline points="6 9 12 15 18 9"/></svg>'
  var html = '<div class="tswp-ip-wrap" id="tswp-ip-wrap">'
    + '<span class="tswp-ip-summary" id="tswp-ip-summary" title="点击查看全部 ' + list.length + ' 个 IP">'
    + '<span class="tswp-ip-primary">' + escapeHtml(list[0]) + '</span>'
    + '<span class="tswp-ip-loc" id="tswp-ip-summary-loc"></span>'
    + (rest > 0 ? '<span class="tswp-ip-count">+' + rest + '</span>' + chev : '')
    + '</span>'
  if (rest > 0) {
    html += '<div class="tswp-ip-popover hidden" id="tswp-ip-popover">'
      + '<div class="tswp-ip-pop-head"><span>所有已知 IP</span><span class="muted">' + list.length + ' 个</span></div>'
      + '<div class="tswp-ip-pop-list" id="tswp-ip-pop-list">'
      + list.map(function (ip) {
        return '<div class="tswp-ip-row" data-ip-row="' + escapeHtml(ip) + '">'
          + '<span class="tswp-ip-dot"></span>'
          + '<span class="tswp-ip-addr">' + escapeHtml(ip) + '</span>'
          + '<span class="tswp-ip-rowloc" data-ip-loc="1"></span>'
          + '<button class="tswp-ip-query" data-ip-query="' + escapeHtml(ip) + '">查询</button>'
          + '</div>'
      }).join('')
      + '</div></div>'
      + '<div class="tswp-ip-backdrop hidden" id="tswp-ip-backdrop"></div>'
  }
  return html + '</div>'
}

/**
 * 文档里有没有 SSC 角色数据（决定详情页渲染可编辑表格，还是只渲染一则提示）。
 *
 * 服务端在无角色时回 `{ account, exists:false }`，不带 stats/inventory。
 * 这里对 `exists` 缺省也做兼容：老 DLL 不返回该字段，此时"没有 stats"即视为无角色，
 * 免得下游 `doc.stats[key]` 抛异常把整页渲染打断。
 *
 * 旧版参照：无角色时详情页的账号信息、已知 IP、全部管理操作照常显示，
 * 只有「角色属性」「背包」两区各自提示（UserDetailView.vue:2713 的 statsError / :2803 的 invseeError）。
 */
export function docHasCharacter(doc) {
  if (!doc) return false
  if (doc.exists === false) return false
  return !!doc.stats
}

/**
 * 当前详情文档 → 导出数据（旧版 buildExportData 的同形实现，UserDetailView.vue:1790-1810）。
 *
 * 与旧版逐字段对齐的只有 `exportedAt` / `stats` / 每格的 `slot`+`netId`（小写 d）+`stack`+`prefix`。
 * 另外两处是**有意新增**，不是"逐字段一致"：
 *   - 每格多写一个 `netID`：本版文档用的就是 `netID`。两个都写，旧页面导出的文件能导进来、
 *     本页导出的文件也能喂回旧页面（旧页面按 `netId` 读）。
 *   - 每格多写一个 `favorited`：本版角色文档带这件物品的收藏标记，旧版格式没有这个键（导入时
 *     旧文件缺该键就保留当前值，见 buildImportOps）。旧版每次导入都会重写整行 Inventory 字符串，
 *     收藏位实际按新值落库，所以带上它比丢掉它更接近"原样搬走一个角色"。
 * 空格子不导出（旧版同样只导 netId > 0）。
 */
export function buildExportData(doc, nowIso) {
  var d = doc || {}
  var stats = {}
  Object.keys(d.stats || {}).forEach(function (k) { stats[k] = d.stats[k] })
  var inv = (d.inventory || [])
    .filter(function (it) { return it && it.netID > 0 }) // 空格子不导出（旧版同样只导 netId > 0）
    .map(function (it) {
      return {
        slot: it.slot,
        netId: it.netID,
        netID: it.netID,
        stack: it.stack,
        prefix: it.prefix,
        favorited: !!it.favorited,
      }
    })
  return { exportedAt: nowIso || new Date().toISOString(), stats: stats, inventory: inv }
}

/**
 * 解析导入 JSON，返回 `{ error, warn, data, summary }`，**不抛错**。
 * 旧版的校验一条不少（UserDetailView.vue:1868-1896）：顶层必须是对象、
 * 至少含 stats 或 inventory、exportedAt 必须存在且可解析；并提示"数据来自 N 天前"。
 *
 * @param {string} text   待解析文本
 * @param {number} [nowMs] 当前时间（测试注入，避免用例随真实日期漂移）
 */
export function parseImportText(text, nowMs) {
  var raw = String(text == null ? '' : text).trim()
  if (!raw) return { error: '请先粘贴 JSON 或选择文件' }
  var parsed
  try { parsed = JSON.parse(raw) } catch (e) { return { error: 'JSON 格式错误：' + e.message } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: '数据格式不正确：顶层必须是对象' }
  if (!parsed.stats && !parsed.inventory) return { error: '数据格式不正确：至少需要 stats 或 inventory 字段' }
  if (parsed.stats != null && (typeof parsed.stats !== 'object' || Array.isArray(parsed.stats))) return { error: 'stats 必须是对象' }
  if (parsed.inventory != null && !Array.isArray(parsed.inventory)) return { error: 'inventory 必须是数组' }
  if (!parsed.exportedAt) return { error: '缺少 exportedAt 字段（可能不是本系统导出的文件）' }
  var when = new Date(parsed.exportedAt)
  if (isNaN(when.getTime())) return { error: 'exportedAt 不是合法时间：' + parsed.exportedAt }
  var now = nowMs == null ? Date.now() : nowMs
  var daysAgo = Math.floor((now - when.getTime()) / 86400000)
  var statCount = parsed.stats ? Object.keys(parsed.stats).length : 0
  var itemCount = Array.isArray(parsed.inventory)
    ? parsed.inventory.filter(function (x) { return x && (num(x.netID, x.netId) || 0) > 0 }).length
    : 0
  return {
    data: parsed,
    daysAgo: daysAgo,
    warn: daysAgo > 7 ? ('数据导出于 ' + daysAgo + ' 天前，导入前请确认是否仍然适用') : '',
    summary: '导出时间 ' + fmtTime(parsed.exportedAt) + '，属性 ' + statCount + ' 项，物品 ' + itemCount + ' 件',
  }
}

/**
 * 导入数据 → JSON Patch ops（RFC 6902 子集，服务端 plugin/JsonPatch.cs）。
 *
 * 背包用 `/inventory/<slot>` **整格 replace**，而不是逐字段或 remove：
 *   JsonPatch.cs 只支持 add/remove/replace，而 remove 会把数组元素删掉、下标整体前移
 *   （服务端按 slot 字段匹配虽不会串格，但数组会越用越短）；整格 replace 语义最直白，
 *   也天然覆盖"把非空格子改回空格子"。
 *
 * 属性只写文档里**已存在**的键：白名单外的一律跳过。否则服务端 `ValidatePatchPath` 直接 400，
 * 用户看到的只是"导入失败"四个字，完全不知道是哪个字段惹的祸（旧版是整份丢给 BatchEdit）。
 *
 * @param {object} doc              当前详情文档（提供统计字段白名单与现有背包/收藏状态）
 * @param {object} data             导入数据
 * @param {boolean} clearUnspecified 是否清空数据里未出现的背包格子
 */
export function buildImportOps(doc, data, clearUnspecified) {
  var d = doc || {}
  var curStats = d.stats || {}
  var curInv = d.inventory || []
  var ops = []

  var stats = (data && data.stats) || {}
  Object.keys(stats).forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(curStats, k)) return
    var v = stats[k]
    if (typeof curStats[k] === 'boolean' || typeof v === 'boolean') v = !!v
    else {
      v = v === null || v === '' ? 0 : parseInt(v, 10)
      if (isNaN(v)) return
    }
    ops.push({ op: 'replace', path: '/stats/' + k, value: v })
  })

  var specified = {}
  var inv = (data && Array.isArray(data.inventory)) ? data.inventory : []
  inv.forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return
    var slot = num(raw.slot, raw.Slot)
    if (slot == null || slot < 0 || slot >= curInv.length) return
    var cur = curInv[slot] || {}
    var fav = raw.favorited != null ? !!raw.favorited : (raw.Favorited != null ? !!raw.Favorited : null)
    specified[slot] = true
    ops.push({
      op: 'replace',
      path: '/inventory/' + slot,
      value: {
        slot: slot,
        netID: num(raw.netID, raw.netId, raw.NetID, raw.ItemNetID) || 0,
        prefix: num(raw.prefix, raw.Prefix) || 0,
        stack: num(raw.stack, raw.Stack) || 0,
        // 文件里没写 favorited（旧版导出格式就没有这个字段）：保留当前值，
        // 否则会把玩家的"收藏"标记静默清掉（旧版 BatchEdit 也没这个概念）。
        favorited: fav == null ? !!cur.favorited : fav,
      },
    })
  })

  if (clearUnspecified) {
    for (var s = 0; s < curInv.length; s++) {
      if (specified[s]) continue
      if (!(curInv[s] && curInv[s].netID)) continue // 本来就是空格子，不发无意义的操作
      ops.push({
        op: 'replace',
        path: '/inventory/' + s,
        value: { slot: s, netID: 0, prefix: 0, stack: 0, favorited: false },
      })
    }
  }
  return ops
}
