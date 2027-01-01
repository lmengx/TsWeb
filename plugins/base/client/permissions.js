/**
 * TShock 权限节点 → 中文说明（数据表）
 *
 * 来源：旧版前端 TsWeb/frontend/src/utils/permissionMap.js（逐项照抄，未改任何键值），
 * 供组管理把权限标签显示成「节点（中文说明）」并支持按中文搜索。
 * 插件是独立发行物，不能跨仓库 import，故在此保留一份副本；
 * 若 TShock 版本引入新权限，需要同步补充此表（未收录的节点原样显示，不影响功能）。
 *
 * 导出：permissionMap（对象）/ getPermissionName(node) / searchPermissions(query)
 */

export const permissionMap = {
  'tshock.account.changepassword': '游戏内改密码',
  'tshock.account.login': '游戏内登录',
  'tshock.account.logout': '游戏内登出',
  'tshock.account.register': '游戏内注册',
  'tshock.accountinfo.check': '查账号与登录记录',
  'tshock.accountinfo.details': '查看他人账号详情',
  'tshock.admin.antibuild': '管理建筑保护',
  'tshock.admin.ban': '封禁玩家',
  'tshock.admin.broadcast': '全局广播消息',
  'tshock.admin.group': '管理用户组',
  'tshock.admin.itemban': '物品封禁管理',
  'tshock.admin.kick': '踢出玩家',
  'tshock.admin.mute': '禁言 / 解除禁言',
  'tshock.admin.noban': '免疫封禁',
  'tshock.admin.nokick': '免疫踢出',
  'tshock.admin.projectileban': '弹幕封禁管理',
  'tshock.admin.region': '区域管理',
  'tshock.admin.savessi': '保存玩家 SSC 状态',
  'tshock.admin.seeplayerids': '查看玩家 ID',
  'tshock.admin.tempgroup': '临时调整用户组',
  'tshock.admin.tileban': '物块封禁管理',
  'tshock.admin.userinfo': '查看玩家信息',
  'tshock.admin.viewlogs': '查看服务端日志',
  'tshock.admin.warp': '管理传送点',
  'tshock.annoy': '趣味骚扰指令',
  'tshock.buff.others': '给他人加 buff',
  'tshock.buff.self': '给自己加 buff',
  'tshock.canchat': '正常聊天',
  'tshock.cfg.createdumps': '导出参考配置文件',
  'tshock.cfg.maintenance': '启停服务器、版本检测',
  'tshock.cfg.password': '修改服务器密码',
  'tshock.cfg.reload': '重载配置',
  'tshock.cfg.whitelist': '管理白名单',
  'tshock.clear': '清除物品 / 弹幕',
  'tshock.godmode': '开启自身上帝模式',
  'tshock.godmode.other': '给他人开启上帝模式',
  'tshock.heal': '治疗玩家',
  'tshock.ignore.damage': '无视伤害检测',
  'tshock.ignore.dropbanneditem': '可丢弃违禁物品',
  'tshock.ignore.hp': '无视血量上限检测',
  'tshock.ignore.itemstack': '无视堆叠限制',
  'tshock.ignore.liquid': '无视液体放置限速',
  'tshock.ignore.mp': '无视魔力上限检测',
  'tshock.ignore.npcbuff': '可给 NPC 加 buff',
  'tshock.ignore.paint': '无视刷漆限速',
  'tshock.ignore.placetile': '无视放物块限速',
  'tshock.ignore.projectile': '无视发射弹幕限速',
  'tshock.ignore.removetile': '无视拆物块限速',
  'tshock.ignore.sendtilesquare': '无限制编辑地图',
  'tshock.ignore.ssc': '绕过 SSC 检测',
  'tshock.info': '查看服务器信息',
  'tshock.item.give': '发放物品',
  'tshock.item.spawn': '生成物品',
  'tshock.item.usebanned': '使用违禁物品',
  'tshock.journey.biomespreadfreeze': '冻结生物群系扩散',
  'tshock.journey.godmode': '旅途模式上帝模式',
  'tshock.journey.placementrange': '扩大放置范围',
  'tshock.journey.rain.freeze': '冻结降雨变化',
  'tshock.journey.rain.strength': '调整降雨强度',
  'tshock.journey.research': '旅途物品研究',
  'tshock.journey.setdifficulty': '设置世界难度',
  'tshock.journey.setspawnrate': '调整 NPC 生成率',
  'tshock.journey.time.freeze': '冻结时间',
  'tshock.journey.time.set': '设置世界时间',
  'tshock.journey.time.setspeed': '调整时间流速',
  'tshock.journey.wind.freeze': '冻结风力变化',
  'tshock.journey.wind.strength': '调整风力',
  'tshock.kill': '击杀玩家',
  'tshock.npc.butcher': '清除敌对 NPC',
  'tshock.npc.clearanglerquests': '清空渔夫任务记录',
  'tshock.npc.hurttown': '可攻击城镇 NPC',
  'tshock.npc.invade': '触发入侵事件',
  'tshock.npc.maxspawns': '修改 NPC 最大生成数',
  'tshock.npc.rename': '重命名 NPC',
  'tshock.npc.spawnboss': '生成 Boss',
  'tshock.npc.spawnmob': '生成普通 NPC',
  'tshock.npc.spawnpets': '生成宠物',
  'tshock.npc.spawnrate': '调整 NPC 生成速率',
  'tshock.npc.startdd2': '开启旧日军团事件',
  'tshock.npc.startinvasion': '触发各类入侵',
  'tshock.npc.summonboss': '道具召唤 Boss',
  'tshock.partychat': '队伍聊天',
  'tshock.projectiles.usebanned': '使用违禁弹幕',
  'tshock.reservedslot': '突破玩家人数上限',
  'tshock.respawn': '自身复活',
  'tshock.respawn.other': '复活他人',
  'tshock.sendemoji': '发送表情',
  'tshock.slap': '戏弄其他玩家',
  'tshock.ssc.upload': '上传自身角色 SSC 数据',
  'tshock.ssc.upload.others': '上传他人角色 SSC 数据',
  'tshock.su': '临时获取超级管理员权限',
  'tshock.superadmin.user': '超级管理员专属指令',
  'tshock.synclocalarea': '同步本地世界状态',
  'tshock.thirdperson': '第三人称发言',
  'tshock.tiles.usebanned': '放置违禁物块',
  'tshock.tp.allothers': '全员传送到自己身边',
  'tshock.tp.block': '拒绝他人传送',
  'tshock.tp.demonconch': '使用恶魔海螺',
  'tshock.tp.getpos': '查看玩家坐标',
  'tshock.tp.home': '返回家园',
  'tshock.tp.magicconch': '使用魔法海螺',
  'tshock.tp.npc': '传送到 NPC 位置',
  'tshock.tp.others': '将他人传送到身边',
  'tshock.tp.override': '无视传送拦截',
  'tshock.tp.pos': '传送到指定坐标',
  'tshock.tp.pylon': '使用晶塔传送',
  'tshock.tp.rod': '使用混沌传送杖',
  'tshock.tp.self': '传送到其他玩家处',
  'tshock.tp.silent': '静默传送无提示',
  'tshock.tp.spawn': '返回出生点',
  'tshock.tp.tppotion': '使用传送药水',
  'tshock.tp.wormhole': '使用虫洞药水',
  'tshock.warp': '使用自定义传送点',
  'tshock.whisper': '私聊玩家',
  'tshock.world.converthardmode': '转换腐化 / 神圣地形',
  'tshock.world.editregion': '编辑区域地形',
  'tshock.world.editspawn': '编辑出生点保护',
  'tshock.world.events': '操控世界事件',
  'tshock.world.grow': '催生植物',
  'tshock.world.growevil': '催生邪恶地形植物',
  'tshock.world.hardmode': '切换困难模式',
  'tshock.world.info': '查看世界信息',
  'tshock.world.modify': '修改世界数据',
  'tshock.world.movenpc': '更改 NPC 住所',
  'tshock.world.paint': '物块刷漆',
  'tshock.world.rain': '开关降雨',
  'tshock.world.sandstorm': '开关沙尘暴',
  'tshock.world.save': '手动保存世界',
  'tshock.world.setdungeon': '设置地牢位置',
  'tshock.world.sethalloween': '强制万圣节',
  'tshock.world.setspawn': '设置世界出生点',
  'tshock.world.settleliquids': '平衡液体',
  'tshock.world.setxmas': '强制圣诞节',
  'tshock.world.time.set': '修改世界时间',
  'tshock.world.time.usemoondial': '使用月晷',
  'tshock.world.time.usesundial': '使用日晷',
  'tshock.world.toggleexpert': '切换专家模式',
  'tshock.world.toggleparty': '开关派对事件',
  'tshock.world.wind': '调整风力',
  'tshock.world.worldupgrades': '使用世界增益道具'
}

export const getPermissionName = (permission) => {
  return permissionMap[permission] || permission
}

export const searchPermissions = (query) => {
  if (!query || !query.trim()) return []
  
  const q = query.toLowerCase().trim()
  const hasChinese = /[\u4e00-\u9fa5]/.test(query)
  
  let results = []
  
  if (hasChinese) {
    results = Object.entries(permissionMap)
      .filter(([key, value]) => value.includes(query))
      .map(([key, value]) => ({ key, value }))
  } else {
    const englishMatches = Object.entries(permissionMap)
      .filter(([key]) => key.toLowerCase().includes(q))
      .map(([key, value]) => ({ key, value }))
    
    const chineseMatches = Object.entries(permissionMap)
      .filter(([key, value]) => value.includes(query))
      .map(([key, value]) => ({ key, value }))
    
    const seen = new Set()
    englishMatches.forEach(item => {
      if (!seen.has(item.key)) {
        seen.add(item.key)
        results.push(item)
      }
    })
    chineseMatches.forEach(item => {
      if (!seen.has(item.key)) {
        seen.add(item.key)
        results.push(item)
      }
    })
  }
  
  return results
}
