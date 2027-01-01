/**
 * 弹幕基础数据插件（data-projectiles，内置 builtin）
 *
 * 职责：
 *   - 提供弹幕字典（ProjectileData.json：{ list: [...], dict: { id: { chinese, english, internal, image } } }）
 *     与弹幕图标（img/proj/proj_<id>.png）
 *   - 静态资产经 loader 自动托管于 /plugins/data-projectiles/client/
 *   - 后端服务 ctx.projectileData：懒加载字典 + 名称查询，供后端插件 inject 使用
 *
 * 客户端引用约定（其他插件前端直接 fetch 静态路径）：
 *   - 字典:  /plugins/data-projectiles/client/ProjectileData.json
 *   - 图标:  /plugins/data-projectiles/client/img/proj/proj_<id>.png
 *     （文件名也可从字典条目 image 字段获取）
 *
 * 注意：本插件不声明 tsweb.client 字段，loader 只做静态托管，不会作为视图插件被前端 import。
 */
import { Service } from '@deepseek-ai/cordis'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'data-projectiles'
export const inject = []

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_PATH = path.join(__dirname, 'client', 'ProjectileData.json')

/** 弹幕字典服务（ctx.projectileData） */
class ProjectileDataService extends Service {
  constructor(ctx) {
    super(ctx, 'projectileData')
    this._dict = null
    this._loading = null
  }

  /** 懒加载弹幕字典，返回 { list, dict }，缓存单例 */
  async load() {
    if (this._dict) return this._dict
    if (this._loading) return this._loading
    this._loading = (async () => {
      try {
        const raw = await readFile(DATA_PATH, 'utf8')
        this._dict = JSON.parse(raw)
        return this._dict
      } catch (err) {
        console.error('[data-projectiles] 弹幕字典加载失败:', err.message)
        this._dict = { list: [], dict: {} }
        return this._dict
      }
    })()
    return this._loading
  }

  async catalog() {
    return this._catalog ??= readFile(path.join(__dirname, 'client/catalog.json'), 'utf8').then(JSON.parse)
  }

  // 正反索引共用同一份资源。兼容武器单列，不能从通用子弹反推唯一武器。
  async _sources() {
    return this._index ??= readFile(path.join(__dirname, 'client/ProjectileSources.json'), 'utf8').then(raw => {
      const data = JSON.parse(raw)
      const reverse = new Map()
      for (const key of ['byProjectile', 'compatible']) {
        for (const [shot, ids] of Object.entries(data[key])) for (const id of ids) {
          if (!reverse.has(id)) reverse.set(id, { byProjectile: [], compatible: [] })
          reverse.get(id)[key].push(Number(shot))
        }
      }
      return { data, reverse }
    })
  }

  async sourcesOf(id) {
    const { data } = await this._sources()
    const shot = Number(id)
    return {
      items: (data.byProjectile[shot] || []).map(id => ({ id, role: data.roles[id] })),
      compatible: [...(data.compatible[shot] || [])],
      origin: data.origins[shot] || null,
    }
  }

  async projectilesOf(itemId, { includeCompatible = false } = {}) {
    const { reverse } = await this._sources()
    const hits = reverse.get(Number(itemId))
    if (!hits) return []
    return includeCompatible ? [...new Set([...hits.byProjectile, ...hits.compatible])].sort((a, b) => a - b) : [...hits.byProjectile]
  }

  /** 按弹幕 id 查名称（chinese 优先，fallback english/internal） */
  async nameOf(id) {
    const data = await this.load()
    const info = data?.dict?.[String(id)]
    return (info && (info.chinese || info.english || info.internal)) || null
  }
}

export async function apply(ctx) {
  const service = new ProjectileDataService(ctx)
  ctx.projectileData = service
  console.log('[data-projectiles] 弹幕基础数据已就绪（/plugins/data-projectiles/client/ProjectileData.json）')
}
