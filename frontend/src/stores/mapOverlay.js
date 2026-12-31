/**
 * 我的叠加图（v1.13.538）
 * ---------------------------------------------------------------------------
 * 用户自上传的热力图/地图截图 + 配准图层。数据全部在服务端按 `user_id` 隔离，
 * 前端只缓存「当前登录账号」的列表与图片 blob URL。
 *
 * 🔴 图片走鉴权接口 `/api/map-overlays/:id/image`（带 token 的 blob 请求），
 *    ⛔ 不是 <img src="/uploads/..."> —— 后者无鉴权、等于公开。
 * 🔴 换账号（同 SPA 会话内）必须清空并 revoke 旧 blob URL，避免上一个账号的图残留。
 */
import { defineStore } from 'pinia'
import { ref, reactive } from 'vue'
import api from '@/utils/api'
import { currentUidOr } from '@/utils/currentUser.js'

function errMsg(error, fallback) {
  const d = error?.response?.data
  if (d && typeof d === 'object' && typeof d.message === 'string') return d.message
  return error?.message || fallback
}

export const useMapOverlayStore = defineStore('mapOverlay', () => {
  /** [{id, name, opacity, visible, north, south, east, west, hasBounds, imageUrl, ...}] */
  const overlays = ref([])
  const loading = ref(false)
  const loaded = ref(false)
  /** id → blob: URL（仅供当前账号；删除 / 重置时 revoke） */
  const imageUrls = reactive({})
  const pendingUrls = new Map()
  let ownerUid = null

  function revokeAll() {
    for (const k of Object.keys(imageUrls)) {
      try { URL.revokeObjectURL(imageUrls[k]) } catch (_) { /* 忽略 */ }
      delete imageUrls[k]
    }
    pendingUrls.clear()
  }

  function reset() {
    overlays.value = []
    loaded.value = false
    loading.value = false
    ownerUid = null
    revokeAll()
  }

  async function fetchOverlays() {
    const uid = currentUidOr('anon')
    if (ownerUid && ownerUid !== uid) reset()
    ownerUid = uid
    loading.value = true
    try {
      const res = await api.get('/map-overlays')
      overlays.value = Array.isArray(res?.data) ? res.data : []
      loaded.value = true
    } catch (e) {
      console.error('[mapOverlay] 获取叠加图失败:', e?.message || e)
    } finally {
      loading.value = false
    }
  }

  /** 取（并缓存）某张叠加图的 blob URL；失败返回 null（不抛） */
  async function ensureUrl(id) {
    if (imageUrls[id]) return imageUrls[id]
    if (pendingUrls.has(id)) return pendingUrls.get(id)
    const p = (async () => {
      try {
        const blob = await api.get(`/map-overlays/${id}/image`, { responseType: 'blob', timeout: 60000 })
        const url = URL.createObjectURL(blob)
        // 加载期间记录已被删除 ⇒ 立刻释放，不泄漏
        if (!overlays.value.some((o) => o.id === id)) {
          try { URL.revokeObjectURL(url) } catch (_) { /* 忽略 */ }
          return null
        }
        imageUrls[id] = url
        return url
      } catch (e) {
        console.error('[mapOverlay] 读取图片失败:', e?.message || e)
        return null
      } finally {
        pendingUrls.delete(id)
      }
    })()
    pendingUrls.set(id, p)
    return p
  }

  /**
   * @param {File} file
   * @param {string} [name]
   * @param {{north:number,south:number,east:number,west:number}} [bounds] 四角坐标解析出的四至（可选）
   */
  async function upload(file, name, bounds) {
    try {
      const fd = new FormData()
      fd.append('image', file)
      if (name && name.trim()) fd.append('name', name.trim())
      if (bounds) {
        for (const k of ['north', 'south', 'east', 'west']) {
          if (Number.isFinite(Number(bounds[k]))) fd.append(k, String(bounds[k]))
        }
      }
      const res = await api.post('/map-overlays', fd, { timeout: 60000 })
      if (res?.success && res.data) {
        overlays.value.unshift(res.data)
        return { success: true, data: res.data }
      }
      return { success: false, message: res?.message || '上传失败' }
    } catch (e) {
      return { success: false, message: errMsg(e, '上传失败') }
    }
  }

  async function update(id, patch) {
    try {
      const res = await api.put(`/map-overlays/${id}`, patch)
      if (res?.success && res.data) {
        const i = overlays.value.findIndex((o) => o.id === id)
        if (i >= 0) overlays.value.splice(i, 1, res.data)
        return { success: true, data: res.data }
      }
      return { success: false, message: res?.message || '保存失败' }
    } catch (e) {
      return { success: false, message: errMsg(e, '保存失败') }
    }
  }

  /**
   * 自动识别定位（v1.13.541）：服务端调豆包视觉识图 + 高德查坐标 + 拟合四至。
   * ⚠️ 只返回建议四至，不落库；是否保存由弹窗里用户点「应用配准并定位」再走 update()。
   * ⚠️ 超时放宽到 120s（视觉识别约 10~30s + 高德检索）。
   */
  async function autoLocate(id, city) {
    try {
      const body = city ? { city } : {}
      const res = await api.post(`/map-overlays/${id}/auto-locate`, body, { timeout: 120000 })
      if (res?.success && res.data) return { success: true, data: res.data }
      return { success: false, message: res?.message || '自动识别失败', code: res?.code || '', data: res?.data || null }
    } catch (e) {
      return { success: false, message: errMsg(e, '自动识别失败') }
    }
  }

  async function remove(id) {
    try {
      const res = await api.delete(`/map-overlays/${id}`)
      if (res?.success) {
        overlays.value = overlays.value.filter((o) => o.id !== id)
        if (imageUrls[id]) {
          try { URL.revokeObjectURL(imageUrls[id]) } catch (_) { /* 忽略 */ }
          delete imageUrls[id]
        }
        return { success: true }
      }
      return { success: false, message: res?.message || '删除失败' }
    } catch (e) {
      return { success: false, message: errMsg(e, '删除失败') }
    }
  }

  return { overlays, loading, loaded, imageUrls, fetchOverlays, ensureUrl, upload, update, autoLocate, remove, reset }
})
