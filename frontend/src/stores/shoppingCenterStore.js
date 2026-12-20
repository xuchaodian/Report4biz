import { defineStore } from 'pinia'
import api from '../utils/api.js'

// v1.13.103 H2：会话内去重——60s 新鲜期内不重复拉全量；在途合并；force=true 强制刷新
const FRESH_MS = 60 * 1000
let shoppingCentersInFlight = null

export const useShoppingCenterStore = defineStore('shoppingCenter', {
  state: () => ({
    shoppingCenters: [],
    loading: false,
    loaded: false,
    loadedAt: 0,
    // visibleIds: null = 显示全部；数组 = 仅显示这些ID
    visibleIds: null,
    filters: {
      searchKeyword: '',
      filterCity: '',
      filterDistrict: '',
      filterCategory: ''
    }
  }),

  actions: {
    async fetchShoppingCenters(force = false) {
      if (!force && this.loaded && this.loadedAt && Date.now() - this.loadedAt < FRESH_MS) return
      if (shoppingCentersInFlight) return shoppingCentersInFlight
      this.loading = true
      shoppingCentersInFlight = this._fetchShoppingCenters()
      try {
        await shoppingCentersInFlight
      } finally {
        shoppingCentersInFlight = null
      }
    },

    async _fetchShoppingCenters() {
      try {
        // 🔴 v1.13.480：改取轻量 17 列（`?fields=light`）；481 补回 icon_color / rank_info，
        // 484 再补 area_wan / comments_202606 / comments_202512；489 再补 open_time / floor
        //（popup 地址下方按条件显示）；498 补回 brand（地图品牌 logo 渲染依赖）。目前 light = 20 列。
        // 数据源换成 19,958 行后，全量 `SELECT *` 是 9.17MB / 每行 19 列，
        // 而 store 的消费者只用到：地图打点（坐标+名称+分类+**颜色**）、筛选下拉（city/district/
        // store_category/trade_area 之外的都已经在服务端做）、visibleIds 联动（keyword 要
        // address/store_code 才与后端 LIKE 判据等价）、popup 里的榜单与两档增量、
        // 「近6月/近1年增量 + 面积」筛选 → 地图联动（缺这三列就「表格筛出 20 条、地图全亮」）。
        // 🔴🔴 481 的教训：480 把 icon_color / rank_info 一起砍了 ⇒ 地图图标从绿(#67c23a)
        //   静默回落到 MapView 兜底橙(#e6a23c)、popup 榜单空白。渲染依赖列⛔ 不能按「体积」裁。
        // 全量明细走表格分页接口（带 page 参数）。
        const data = await api.get('/shopping-centers?fields=light')
        this.shoppingCenters = data.shoppingCenters || []
        this.loaded = true
        this.loadedAt = Date.now()
      } catch (error) {
        console.error('获取购物中心列表失败:', error)
        this.shoppingCenters = []
      } finally {
        this.loading = false
      }
    },

    async addShoppingCenter(item) {
      const data = await api.post('/shopping-centers', item)
      if (data.success !== false) {
        this.shoppingCenters.unshift(data.shoppingCenter)
      }
      return data
    },

    async updateShoppingCenter(id, item) {
      const data = await api.put(`/shopping-centers/${id}`, item)
      if (data.success !== false) {
        const idx = this.shoppingCenters.findIndex(s => s.id === id)
        if (idx >= 0) this.shoppingCenters[idx] = data.shoppingCenter
      }
      return data
    },

    async deleteShoppingCenter(id) {
      const data = await api.delete(`/shopping-centers/${id}`)
      if (data.success !== false) {
        this.shoppingCenters = this.shoppingCenters.filter(s => s.id !== id)
      }
      return data
    },

    async batchDeleteShoppingCenters(ids) {
      try {
        await api.post('/shopping-centers/batch-delete', { ids })
        this.shoppingCenters = this.shoppingCenters.filter(s => !ids.includes(s.id))
        return { success: true, count: ids.length }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '批量删除失败' }
      }
    },

    async clearAllShoppingCenters() {
      try {
        const data = await api.delete('/shopping-centers/clear-all')
        this.shoppingCenters = []
        return { success: true, count: data.count }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '清空失败' }
      }
    },

    async importShoppingCenters(file, onProgress) {
      const formData = new FormData()
      formData.append('file', file)
      const data = await api.post('/shopping-centers/import', formData, { timeout: 300000, onUploadProgress: onProgress })
      return data
    },

    // v1.13.480：替换式导入（admin）——旧全删 + 新全进，服务端同事务写备份表
    //   ⚠️ 与 importShoppingCenters（追加语义）是**两个不同动作**，别把界面的「替换」勾选
    //   接错到 /import：那是纯 INSERT 不判重，替换一次数据就翻倍。
    async replaceShoppingCenters(file, onProgress) {
      const formData = new FormData()
      formData.append('file', file)
      const data = await api.post('/shopping-centers/import-replace', formData, { timeout: 300000, onUploadProgress: onProgress })
      return data
    },

    async exportShoppingCenters() {
      const data = await api.get('/shopping-centers/export')
      return data
    },

    setFilters(filters) {
      this.filters = { ...this.filters, ...filters }
    },

    clearFilters() {
      this.filters = {
        searchKeyword: '',
        filterCity: '',
        filterDistrict: '',
        filterCategory: ''
      }
    },

    setVisibleIds(ids) {
      this.visibleIds = ids
    }
  }
})
