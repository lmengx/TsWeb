/**
 * qq-bind 前端半 —— 玩家详情页「顶部 QQ 状态徽标」
 *
 * 用宿主的状态徽标注册表 window.tsweb.registerPlayerDetailStatus
 * （plugins/web/public/app.js 的 registerPlayerDetailStatus），
 * base 的详情页在渲染标题行时读取它并逐个渲染：
 *
 *   st.render(chip, doc.account, doc)
 *     - chip    已建好的小容器（挂在标题行，与"在线/离线"徽标并排），本插件只管往里写内容
 *     - account 就是 doc.account，**camelCase** 字段（id/username/group/registered/lastAccess/uuid/knownIPs），
 *               由游戏服半构造：plugins/base/plugin/PlayerDocument.cs:55-64 `["username"] = account.Name`
 *               （注意与玩家**列表**行的 PascalCase Username 不同，两者出自不同的 C# 端点）
 *     - doc     整个文档 { account, stats, inventory, online, source }
 *     返回函数会被当作清理函数，在详情页重建/离开时调用（用于取消在途请求）。
 *
 * 为什么不是「详情区块」：区块会落在右栏 360px 的浮框里，很占位置；
 * 旧版面板（TsWeb/frontend/src/views/console/UserDetailView.vue:2344-2366）本来就是
 * 把 QQ 作为顶部状态徽标显示的，本插件据此改回徽标形态。
 *
 * 本徽标**只读**：改名 / 改绑 / 解绑一律去「后端设置 → QQ 绑定」页做。
 */
import { esc, req, errText, pickQq } from './shared.js'

/** 详情页展示需要的字段：service.list 的 rows（见 plugins/qq-bind/index.js 的 service.list + ledger.js 的 list()） */
function findRow(rows, name) {
  if (!Array.isArray(rows) || !name) return null
  var lower = String(name).toLowerCase()
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i]
    if (r && String(r.username || '').toLowerCase() === lower) return r
  }
  return null
}

/**
 * 从详情页给的两个参数里取角色名。
 * account.username 是权威字段；其余候选是"形状变了也别整块炸掉"的兜底。
 */
function accountName(account, doc) {
  var cands = [
    account && account.username,
    account && account.Username,
    doc && doc.account && doc.account.username,
    doc && doc.username,
  ]
  for (var i = 0; i < cands.length; i++) {
    var v = cands[i]
    if (v != null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

/**
 * 取该角色的绑定情况。两条路都试，各自失败互不影响：
 *   A) GET /api/qq-bind/list?keyword=<名> —— 台账完整字段（来源 / 绑定时间 / 更新时间）
 *      keyword 是**子串**匹配 + 分页，所以要精确比对、并要一页尽量多的条数（pageSize 上限 500）
 *   B) POST /api/qq-bind/lookup —— 精确查（后端按传入名字原文回键），
 *      防止 A 因为匹配行太多被翻页截断而误判"未绑定"
 */
async function loadBinding(name) {
  var out = { anyOk: false, found: false, qq: '', row: null, errors: [] }

  var lres = await req('/api/qq-bind/list?keyword=' + encodeURIComponent(name) + '&page=1&pageSize=500')
  if (lres.ok && lres.data) {
    out.anyOk = true
    out.row = findRow(lres.data.rows, name)
  } else {
    out.errors.push('台账查询：' + errText(lres))
  }

  var qres = await req('/api/qq-bind/lookup', { method: 'POST', json: { names: [name] } })
  if (qres.ok && qres.data && qres.data.ok !== false) {
    out.anyOk = true
    out.qq = pickQq(qres.data.qq, name)
  } else {
    out.errors.push('精确查询：' + errText(qres))
  }

  if (out.row) {
    out.found = true
    if (!out.qq) out.qq = String(out.row.qq == null ? '' : out.row.qq)
  } else if (out.qq) {
    out.found = true
  }
  return out
}

/**
 * 状态徽标内容。类名 .tswp-chip 由 base 的详情页样式表提供
 * （plugins/base/client/players.js 的 .tswp-chip 系列），与在线徽标同一行显示。
 * kind: muted | ok | warn | danger
 */
function chipHtml(text, kind, clickable, title) {
  return '<span class="tswp-chip ' + kind + (clickable ? ' clickable' : '') + '"' +
    (title ? ' title="' + esc(title) + '"' : '') + '>' +
    '<span class="tswp-chip-dot"></span>' + esc(text) +
    '</span>'
}

/** 点击徽标复制 QQ 号：clipboard 不可用时降级到 execCommand（非安全上下文里 clipboard 是 undefined） */
function bindCopyQq(chip, qq) {
  var el = chip.querySelector('.tswp-chip')
  if (!el) return
  el.addEventListener('click', function () {
    var done = function (ok) {
      var t = chip.querySelector('.tswp-chip')
      if (!t) return
      t.textContent = ok ? '已复制' : '复制失败'
      setTimeout(function () {
        var back = chip.querySelector('.tswp-chip')
        if (back) back.textContent = 'QQ:' + qq
      }, 1200)
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(qq).then(function () { done(true) }, function () { done(legacyCopy(qq)) })
    } else {
      done(legacyCopy(qq))
    }
  })
}

function legacyCopy(s) {
  try {
    var ta = document.createElement('textarea')
    ta.value = s
    ta.setAttribute('readonly', '')
    ta.style.cssText = 'position:fixed;top:-1000px;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    var ok = document.execCommand && document.execCommand('copy')
    document.body.removeChild(ta)
    return !!ok
  } catch (e) {
    return false
  }
}

var tsw = window.tsweb

// ── 顶部状态徽标（不是右栏浮框）──
//
// 旧版面板（TsWeb/frontend/src/views/console/UserDetailView.vue:2344-2366）的顶部状态就是
// 「用户名 + 在线/离线 + QQ + 已封禁」四件并排的小徽标，而不是右栏一个大框。
// 本插件原先注册的是 registerPlayerDetailSection（右栏 360px 的大浮框，很占位置），
// 现改用宿主新增的 registerPlayerDetailStatus（plugins/web/public/app.js 的
// registerPlayerDetailStatus）——徽标挂在详情页标题行里，没数据时不占位。
if (tsw && typeof tsw.registerPlayerDetailStatus === 'function') {
  try {
    tsw.registerPlayerDetailStatus({
      id: 'qq-bind',
      // 与原先区块同档：排在默认 order(100) 之前，落在其它插件徽标靠前的位置
      order: 60,
      render: function (chip, account, doc) {
        if (!chip) return function () {}
        var name = accountName(account, doc)
        // 取不到角色名：什么都不写，空 chip 由 CSS :empty 隐藏（不留空框）
        if (!name) return function () {}

        chip.innerHTML = chipHtml('QQ:查询中', 'muted', false)
        var cancelled = false
        loadBinding(name).then(function (res) {
          if (cancelled) return
          if (!res.anyOk) {
            // 两条路都失败：显示"查询失败"而不是"未绑定"（后者会让人以为绑定被清了），
            // 原因放进 title，鼠标悬停可见，不占界面位置
            chip.innerHTML = chipHtml('QQ:查询失败', 'warn', false, res.errors.join('；') || '未知原因')
            return
          }
          if (!res.found || !res.qq) {
            chip.innerHTML = chipHtml('QQ:未绑定', 'muted', false)
            return
          }
          var qq = String(res.qq)
          chip.innerHTML = chipHtml('QQ:' + qq, 'ok', true, '点击复制 QQ 号')
          bindCopyQq(chip, qq)
        }).catch(function (err) {
          // loadBinding 内部已归一化失败，这里只是最后一道保险：绝不把异常抛给详情页
          if (cancelled) return
          chip.innerHTML = ''
          console.warn('[qq-bind] 顶部 QQ 状态渲染失败：' + ((err && err.message) || err))
        })
        // 详情页会被重建（改名、改密等操作后），用 cancelled 丢弃过期结果，
        // 避免旧角色的 QQ 盖到新角色的徽标上
        return function () { cancelled = true }
      },
    })
  } catch (err) {
    console.warn('[qq-bind] 注册玩家详情顶部「QQ 绑定」状态失败：' + ((err && err.message) || err))
  }
} else {
  console.warn('[qq-bind] 宿主未提供 window.tsweb.registerPlayerDetailStatus，顶部 QQ 状态未注册')
}
