import { defineStore } from 'pinia'
import axios from 'axios'
// 快照相关请求统一走共享 api 实例（含 token 拦截器 / 401 跳登录）——项目 HTTP 规范 v1.13.77
import api from '../utils/api.js'

const API_URL = '/api'

// v1.13.103 H2：会话内去重——60s 新鲜期内不重复拉全量（8941+ 竞品）；在途请求合并；force=true 强制刷新
const FRESH_MS = 60 * 1000
let competitorsInFlight = null
// v1.13.344：品牌上下文必须进新鲜期判断，否则切换品牌会命中 60s 内的旧数组
let lastMyBrand = ''

export const useCompetitorStore = defineStore('competitor', {
  state: () => ({
    competitors: [],
    loading: false,
    loaded: false,
    loadedAt: 0,
    statuses: ['正常营业', '店铺已关', '暂停营业', '尚未营业'],
    storeTypes: ['竞品', '其他'],
    // visibleIds: null = 显示全部；数组 = 仅显示这些ID
    visibleIds: null,
    // v1.13.344：自有品牌 → 竞品品牌映射（由 GET /competitors 的 brandScope 下发）
    brandScopeMap: {},
    myBrands: [],
    competitorBrands: [],
    brandScope: { configured: false, brands: null },
    // 筛选条件（持久化，切换页面后保留）
    filters: {
      searchKeyword: '',
      filterCity: '',
      filterDistrict: '',
      filterTradingArea: '',
      filterBrand: '',
      myBrand: ''
    }
  }),

  getters: {
    // 有效竞品口径：排除「店铺已关」「尚未营业」（NULL/未知/暂停营业 保留）。
    // 用于地图图层/圆分析/统计计数/AI 上下文等分析场景；竞品列表管理页仍用全量 competitors
    activeCompetitors: (state) => state.competitors.filter(c => !['店铺已关', '尚未营业'].includes(c && c.status))
  },
  
  actions: {
    async fetchCompetitors(force = false) {
      if (!force && this.loaded && this.loadedAt && Date.now() - this.loadedAt < FRESH_MS && lastMyBrand === this.filters.myBrand) return
      if (competitorsInFlight) return competitorsInFlight
      this.loading = true
      competitorsInFlight = this._fetchCompetitors()
      try {
        await competitorsInFlight
      } finally {
        competitorsInFlight = null
      }
    },

    async _fetchCompetitors() {
      try {
        const { data } = await axios.get(`${API_URL}/competitors`, { params: { myBrand: this.filters.myBrand } })
        console.log('API返回数据:', data)
        this.competitors = data.competitors || []
        const meta = data.brandScope || {}
        this.brandScopeMap = meta.scopes || {}
        this.myBrands = meta.myBrands || []
        this.competitorBrands = meta.competitorBrands || []
        this.brandScope = meta.brandScope || { configured: false, brands: null }
        lastMyBrand = this.filters.myBrand
        console.log('竞品列表已更新, 数量:', this.competitors.length)
        this.loaded = true
        this.loadedAt = Date.now()
      } catch (error) {
        console.error('获取竞品门店失败:', error)
        console.error('错误详情:', error.response?.data)
        this.competitors = []
      } finally {
        this.loading = false
      }
    },
    
    // v1.13.344：切换分析品牌 ⇒ 强制重取（绕过 60s 新鲜期）
    async setMyBrand(v) {
      this.filters.myBrand = String(v || '')
      return this.fetchCompetitors(true)
    },

    async addCompetitor(competitor) {
      try {
        const { data } = await axios.post(`${API_URL}/competitors`, competitor)
        this.competitors.push(data.competitor)
        return { success: true }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '添加失败' }
      }
    },
    
    async updateCompetitor(id, competitor) {
      try {
        const { data } = await axios.put(`${API_URL}/competitors/${id}`, competitor)
        const index = this.competitors.findIndex(c => c.id === id)
        if (index !== -1) {
          this.competitors[index] = data.competitor
        }
        return { success: true }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '更新失败' }
      }
    },
    
    async deleteCompetitor(id) {
      try {
        await axios.delete(`${API_URL}/competitors/${id}`)
        this.competitors = this.competitors.filter(c => c.id !== id)
        return { success: true }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '删除失败' }
      }
    },

    async batchDeleteCompetitors(ids) {
      try {
        await axios.post(`${API_URL}/competitors/batch-delete`, { ids })
        this.competitors = this.competitors.filter(c => !ids.includes(c.id))
        return { success: true, count: ids.length }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '批量删除失败' }
      }
    },

    async clearAllCompetitors() {
      try {
        const { data } = await axios.delete(`${API_URL}/competitors/clear-all`)
        // ★ 只读镜像行会被后端保留（规则 4），不能本地清空 —— 否则前端「看不见」
        //   仍存在的集团下发竞品，用户以为删干净了，实际数据还在。
        if (data.keptSynced > 0) await this.fetchCompetitors(true)
        else this.competitors = []
        return { success: true, count: data.count, message: data.message, keptSynced: data.keptSynced || 0 }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '清空失败' }
      }
    },
    
    async importCompetitors(file, onProgress) {
      try {
        const formData = new FormData()
        formData.append('file', file)
        const response = await axios.post(`${API_URL}/competitors/import`, formData, { timeout: 300000, onUploadProgress: onProgress })
        const { data } = response
        // 导入后强制刷新（绕过 60s 新鲜期），立即反映新导入数据
        await this.fetchCompetitors(true)
        return { success: true, count: data.count || 0 }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '导入失败' }
      }
    },
    
    async exportCompetitors() {
      try {
        const { data } = await axios.get(`${API_URL}/competitors/export`)
        return { success: true, data: data }
      } catch (error) {
        return { success: false, message: '导出失败' }
      }
    },

    // 设置地图可见ID列表
    setVisibleIds(ids) {
      this.visibleIds = ids
    },

    // 设置筛选条件
    setFilters(filters) {
      this.filters = { ...this.filters, ...filters }
    },

    // 清除所有筛选条件
    clearFilters() {
      this.filters = {
        searchKeyword: '',
        filterCity: '',
        filterDistrict: '',
        filterTradingArea: '',
        filterBrand: ''
      }
      this.visibleIds = null
    },

    /* ================= 竞品期次快照（开关店监测 · P0） =================
     * 统一走共享 api 实例：响应拦截器已解包 response.data（成功直接返回 body），
     * 失败 reject → 调用方 try/catch 取 error.response.data.message。
     */
    // 快照品牌序列（含各期元信息）
    async listSnapshotBrands() {
      try {
        const data = await api.get('/competitors/snapshots')
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '获取快照列表失败' }
      }
    },
    // 单品牌快照序列
    async listBrandSnapshots(brand) {
      try {
        const data = await api.get('/competitors/snapshots', { params: { brand } })
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '获取品牌快照失败' }
      }
    },
    // 解析预览（不落库）
    async previewSnapshot({ brand, period, file }) {
      try {
        const fd = new FormData()
        fd.append('brand', brand)
        fd.append('period', period)
        fd.append('file', file)
        const data = await api.post('/competitors/snapshots/preview', fd, { timeout: 120000 })
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '预览失败' }
      }
    },
    // 正式导入（含收编勾选）
    async importSnapshot({ brand, period, file, adoptIds, dataVersion }) {
      try {
        const fd = new FormData()
        fd.append('brand', brand)
        fd.append('period', period)
        fd.append('file', file)
        fd.append('adoptIds', JSON.stringify(adoptIds || []))
        if (dataVersion) fd.append('data_version', dataVersion)
        const data = await api.post('/competitors/snapshots/import', fd, { timeout: 300000 })
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '导入失败' }
      }
    },
    // 两期 diff
    async diffSnapshots({ brand, target, base }) {
      try {
        const params = { brand, target }
        if (base) params.base = base
        const data = await api.get('/competitors/snapshots/diff', { params })
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '对比失败' }
      }
    },
    // 各品牌开关店汇总（只回计数；图表用，⛔ 不拉明细）
    async diffSummary({ target, base }) {
      try {
        const params = { target }
        if (base) params.base = base
        const data = await api.get('/competitors/snapshots/diff-summary', { params })
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '汇总失败' }
      }
    },
    // 各品牌各期净变化（趋势折线用；只回计数，⛔ 不拉明细）
    async netTrend() {
      try {
        const data = await api.get('/competitors/snapshots/net-trend')
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '趋势统计失败' }
      }
    },
    // 下载某期全量 CSV（blob）
    async exportSnapshotCsv({ brand, period }) {
      try {
        const blob = await api.get('/competitors/snapshots/export', { params: { brand, period }, responseType: 'blob' })
        return { success: true, blob }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '导出失败' }
      }
    },
    // 下载变更明细 CSV（blob）
    async exportDiffCsv({ brand, target, base }) {
      try {
        const params = { brand, target }
        if (base) params.base = base
        const blob = await api.get('/competitors/snapshots/export-diff', { params, responseType: 'blob' })
        return { success: true, blob }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '导出失败' }
      }
    },
    // 删除某期快照（撤回误传；级联清理竞品列表镜像行）
    async deleteSnapshot(id) {
      try {
        const data = await api.delete(`/competitors/snapshots/${id}`)
        return { success: true, data }
      } catch (error) {
        return { success: false, message: error.response?.data?.message || '删除失败' }
      }
    }
  }
})
