import { defineStore } from 'pinia'
import api from '../utils/api.js'
import { currentUidOr } from '../utils/currentUser.js'

// v1.13.544：平台热力图层（集团共享，只读）
// 数据来自 /api/heatmaps；后端按账号判定可见性（泉膳中国 owner+成员 / admin 预览），
// 非可见账号返回空数组 ⇒ MapView 图层面板入口自动隐藏。
// 图片不走直链（接口要 Bearer token）：这里带鉴权请求取 blob → object URL，按图层 id 缓存。
// ⛔ 不要把 token 拼到 <img src> 或 URL query 上（会进 nginx 日志/浏览历史）。
const urlCache = new Map()   // layerId -> { url, promise }
let urlOwner = ''

function revokeOne(rec) {
  if (rec && rec.url) {
    try { URL.revokeObjectURL(rec.url) } catch (_) { /* 忽略 */ }
  }
}

function revokeAll() {
  for (const rec of urlCache.values()) revokeOne(rec)
  urlCache.clear()
}

export const useHeatmapLayerStore = defineStore('heatmapLayer', {
  state: () => ({
    layers: [],
    loading: false,
    loaded: false
  }),

  actions: {
    async fetchLayers(force = false) {
      // 账号切换/登出：撤销上一账号的 blob URL，避免跨账号复用
      const me = currentUidOr('anon')
      if (urlOwner && urlOwner !== me) {
        revokeAll()
        this.layers = []
        this.loaded = false
      }
      urlOwner = me
      if (!force && this.loaded) return this.layers
      if (this.loading) return this.layers
      this.loading = true
      try {
        const res = await api.get('/heatmaps')
        const rows = res && res.success && Array.isArray(res.layers) ? res.layers : []
        this.layers = rows
        // 已下架/删除的图层：撤销本地 blob，防止旧图残留在内存
        const alive = new Set(rows.map((h) => h.id))
        for (const [id, rec] of [...urlCache.entries()]) {
          if (!alive.has(id)) { revokeOne(rec); urlCache.delete(id) }
        }
        this.loaded = true
      } catch (_) {
        // 拉取失败静默降级：入口不出现，不影响地图其它功能
        this.layers = []
      } finally {
        this.loading = false
      }
      return this.layers
    },

    /** 取某图层的 object URL（带鉴权请求；结果按 id 缓存；失败返回 '' 并允许重试） */
    ensureUrl(id) {
      if (!id) return Promise.resolve('')
      const hit = urlCache.get(id)
      if (hit && hit.url) return Promise.resolve(hit.url)
      if (hit && hit.promise) return hit.promise
      const rec = { url: '', promise: null }
      rec.promise = api.get(`/heatmaps/${id}/image`, { responseType: 'blob', timeout: 120000 })
        .then((data) => {
          const blob = data instanceof Blob ? data : new Blob([data])
          rec.url = URL.createObjectURL(blob)
          return rec.url
        })
        .catch(() => {
          urlCache.delete(id)
          return ''
        })
      urlCache.set(id, rec)
      return rec.promise
    },

    /** 退出登录 / 切账号时调用：清列表并撤销全部 blob URL */
    reset() {
      this.layers = []
      this.loaded = false
      revokeAll()
      urlOwner = ''
    }
  }
})
