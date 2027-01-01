// Keep account authentication, world entry and SSC restrictions as separate facts.
export function sessionFeedback(player) {
  const auth = player.authentication || {}
  const operations = player.operations || []
  let status = '身份状态待确认', tone = 'neutral', meaning = '当前验证组件未提供完整状态，请刷新或检查组件。'
  if (auth.adminAllowed) return { status: '已放行，等待任意密码', tone: 'success', meaning: '管理员已对当前连接设置一次性放行；玩家需在密码框任意输入一次后继续。尚未完成登录，授权不会自动延续到下一次连接。', operations }
  if (auth.owner === 'dimensions') {
    if (['disconnected', 'approved-disconnected'].includes(auth.stage)) {
      status = auth.stage === 'approved-disconnected' ? '已确认，等待重连' : '待 QQ 确认（已断开）'
      tone = 'neutral'
      meaning = '这是进服前验证请求，当前没有活动游戏连接。不能发送游戏聊天、踢出或报告已登录；绑定者确认后需重新连接。'
    } else if (auth.location === 'target') {
      status = '中心托管访客'
      tone = 'warning'
      meaning = '当前是由维度管理的子服访客，不能从本服账号推断注册状态；登录应通过维度入口中心执行。'
    } else if (auth.stage === 'authenticated') {
      status = player.verifying ? '账号已验证，等待准入检查' : '中心账号已登录'
      tone = 'success'
      meaning = player.verifying ? '中心账号验证已通过，当前还在进行验证码或世界准入检查，不能重复登录。' : '账号由维度中心认证，后续去向按入口策略执行。'
    } else if (auth.location === 'before') {
      status = auth.method === 'qq' ? '进服前待 QQ 确认' : '进服前待密码验证'
      tone = 'warning'
      meaning = auth.method === 'qq' ? '尚未进入游戏服。绑定者需在 QQ 确认后重新连接；游戏聊天提示在此阶段不可见。' : '尚未进入游戏服，玩家正在游戏密码框验证中心账号；聊天消息在此阶段不可见。'
    } else {
      status = auth.hasAccount === false ? '主城访客待注册' : auth.method === 'qq' ? '主城待 QQ 确认' : '主城待密码验证'
      tone = 'warning'
      meaning = auth.hasAccount === false ? '这是受限主城访客；需按中心注册策略创建或绑定账号，再完成验证。' : auth.method === 'qq' ? '玩家处于受限主城，绑定者确认本次登录后由维度继续放行。' : '玩家处于受限主城，可输入 /login 密码；验证成功后由维度分配世界与存档。'
    }
  } else if (auth.owner === 'qq-bind') {
    status = auth.available === false ? 'QQ 验证不可用' : '等待 QQ 身份验证'
    tone = auth.available === false ? 'danger' : 'warning'
    meaning = '该角色由 QQ 验证接管，不能按普通未注册账号创建，也不能使用本服账号强制登录。'
  } else if (auth.owner === 'registration') {
    tone = 'warning'
    if (auth.available === false) {
      status = '注册登录组件不可用'
      tone = 'danger'
      meaning = '当前认证组件或接管协议不可用，无法安全确定账号验证来源；请先修复组件，不能当作未注册账号处理。'
    } else if (auth.mode === 'auto' && player.hasAccount === false) {
      status = '自动注册处理中'
      meaning = '注册插件应在连接握手期间创建账号并登录；持续停留表示处理异常，不应重复建号。'
    } else if (auth.mode === 'block' && player.hasAccount === false) {
      status = '白名单未通过'
      tone = 'danger'
      meaning = '本服禁止未注册角色进入，应按白名单流程处理；不能把“发提示”当成已经放行。'
    } else if (player.requiresPassword) {
      status = '进服密码待验证'
      meaning = '注册插件正在游戏密码框校验账号；此时聊天提示不可见，可重新发起密码验证或结束本次连接。'
    } else {
      status = player.hasAccount ? '账号待登录' : '等待注册账号'
      meaning = player.hasAccount ? '账号存在，当前连接尚未认证；成功登录后才应用该账号的权限和 SSC 数据。' : '当前采用手动注册模式，玩家需注册后登录；不能登录不存在的账号。'
    }
  } else if (auth.owner === 'native') {
    if (player.requiresPassword) {
      status = '进服密码待验证'
      tone = 'warning'
      meaning = '当前处于游戏密码框，尚不能显示聊天提示；一次性放行后需任意输入一次密码才会继续。'
    } else if (player.sscRestricted || auth.requireLogin) {
      status = player.hasAccount ? '等待账号登录' : '需先注册再登录'
      tone = 'warning'
      meaning = player.sscRestricted ? 'SSC 正限制此连接，尚未载入该账号的服务端角色；进入世界不代表角色可正常使用。' : '本服要求登录，当前只是未认证连接。'
    } else {
      status = '正常访客'
      tone = 'neutral'
      meaning = auth.ssc ? 'SSC 已开启，但此连接当前未被 SSC 限制；未登录本身不代表故障。' : '本服允许访客游玩，未登录属于正常状态，无需强制登录。'
    }
  } else if (auth.owner === 'proxy') {
    status = '入口准入检查'
    tone = 'neutral'
    meaning = '维度中心账号未启用，入口只负责中转或准入检查；账号注册登录仍由目标游戏服负责。'
  }
  if (player.state < 3 && auth.location !== 'before') meaning += ' 当前仍在连接握手阶段。'
  return { status, tone, meaning, operations }
}
