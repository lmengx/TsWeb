/**
 * 物品基础数据插件（data-items，内置 builtin）
 *
 * 职责：
 *   - 提供物品字典（ID.json 的顶层是 `{ list: [{id,chinese,english,internal}...], dict: {"<netID>": {...}} }`；
 *     id→信息 的映射在 `.dict`，旧项目同名文件也是这个形状）与物品/Boss 图标
 *   - 静态资产经 loader 自动托管于 /plugins/data-items/client/（ID.json、img/img/Item_*.png、img/Boss/*）
 *   - 后端服务 ctx.itemData：懒加载字典 + 名称查询，供后端插件（物品限制/商店/审计）inject 使用
 *
 * 客户端引用约定（其他插件前端直接 fetch 静态路径）：
 *   - 字典:  /plugins/data-items/client/ID.json
 *   - 图标:  /plugins/data-items/client/img/img/Item_<netID>.png
 *   - Boss:  /plugins/data-items/client/img/Boss/<file>
 * 也可用 window.tsweb.itemData 帮助函数（本插件 client 若被 import 时挂载，见 client/data.js）。
 *
 * 注意：本插件不声明 tsweb.client 字段，loader 只做静态托管，前端 loadPluginClients 不会把它当视图插件 import。
 */
import { Service } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'data-items'
export const inject = []

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ID_PATH = path.join(__dirname, 'client', 'ID.json')

/** 物品字典服务（ctx.itemData） */
class ItemDataService extends Service {
  constructor(ctx) {
    super(ctx, 'itemData')
    this._dict = null
    this._loading = null
  }

  async catalog() {
    return this._catalog ??= readFile(path.join(__dirname, 'client/catalog.json'), 'utf8').then(JSON.parse)
  }

  /** 懒加载物品字典（netID → { chinese, english, internal }），缓存单例 */
  async load() {
    if (this._dict) return this._dict
    if (this._loading) return this._loading
    this._loading = (async () => {
      try {
        const raw = await readFile(ID_PATH, 'utf8')
        this._dict = JSON.parse(raw)
        return this._dict
      } catch (err) {
        console.error('[data-items] 物品字典加载失败:', err.message)
        this._dict = {}
        return this._dict
      }
    })()
    return this._loading
  }

  /**
   * 按 netID 查物品名（chinese 优先，fallback english/internal）。
   *
   * 注意 ID.json 的顶层是 `{ list: [...], dict: { "1": {...} } }`（与本仓
   * plugins/data-projectiles/client/ProjectileData.json 同形，旧项目
   * TsWeb/frontend/public/ID.json 也是这一份同一形状），id→信息 的映射在 **`.dict`** 里。
   * 早先按 `dict[String(netID)]` 读顶层，任何 netID 都取不到（恒返回 null），
   * 后果是反作弊日志等消费方（plugins/anti-cheat/logs.js:49）拿不到物品名。
   * 仍兼容"顶层直接就是映射表"的旧格式（没有 `.dict` 时用顶层）。
   */
  async nameOf(netID) {
    const raw = await this.load()
    const dict = (raw && typeof raw === 'object' && raw.dict && typeof raw.dict === 'object') ? raw.dict : raw
    const info = dict?.[String(netID)]
    return (info && (info.chinese || info.english || info.internal)) || null
  }
}

export async function apply(ctx) {
  const service = new ItemDataService(ctx)
  ctx.itemData = service
  console.log('[data-items] 物品基础数据已就绪（/plugins/data-items/client/ID.json）')
}
