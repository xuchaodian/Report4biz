/**
 * 商场餐饮商户路由（v1.13.483 重构）
 *
 * 数据读取统一走 utils/mallTenantsStore.js：
 *   - 缓存按 **文件 mtime+size 变化** 才重解析（24.8MB JSON.parse ~0.65s，⛔ 30s TTL 轮询）
 *   - 关联键从「商场名称」改为 **商场ID = 购物中心 store_code**（改名不影响、同名跨城不混淆）
 *   - AI 的两个商户工具改为进程内直接调用同一模块（原来 fetch 公网接口不带 token ⇒ 恒 401）
 */
import express from 'express'
import multer from 'multer'
import fs from 'fs'
import { readCsvText } from '../utils/csvEncoding.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import {
  getAll, getMeta, getDataPath, invalidate, listMalls, resolveMall,
  queryTenants, compareMalls, options as buildOptions,
} from '../utils/mallTenantsStore.js'

const router = express.Router()
const upload = multer({ dest: '/tmp/uploads/' })

// GET /api/mall-tenants?page=1&pageSize=20&mallId=&keyword=&city=&district=&bizCircle=&type=&classification=
router.get('/', authenticate, (req, res) => {
  try {
    const r = queryTenants({
      mallId: req.query.mallId,
      keyword: req.query.keyword,
      city: req.query.city,
      district: req.query.district,
      bizCircle: req.query.bizCircle,
      type: req.query.type,
      classification: req.query.classification,
      sortBy: req.query.sortBy,
      sortOrder: req.query.sortOrder,
      page: req.query.page,
      pageSize: req.query.pageSize,
    })
    res.json({ success: true, ...r })
  } catch (error) {
    // 🔴 ENOENT 时把原始 message 透出：2026-12-11 的事故就是数据文件被整目录替换带走，
    //    前端只看到「查询失败」根本无从定位。
    res.status(500).json({ success: false, message: error.message })
  }
})

/**
 * GET /api/mall-tenants/resolve?name=环球港&city=上海
 * 名称 → 商场ID 解析（AI 与前端共用口径）。⛔ 不猜：多候选原样返回，由调用方追问。
 */
router.get('/resolve', authenticate, (req, res) => {
  try {
    const r = resolveMall(req.query.name || req.query.q || '', { city: req.query.city })
    res.json({
      success: true,
      ...r,
      hint: r.level === 'none'
        ? '该商场未收录商户数据'
        : (r.matches.length > 1 ? `命中 ${r.matches.length} 家候选，请补城市或指定商场ID` : ''),
    })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
})

// GET /api/mall-tenants/meta —— 数据新鲜度/缓存诊断（admin）
router.get('/meta', authenticate, requireAdmin, (req, res) => {
  try {
    res.json({ success: true, data: { ...getMeta(), mallCount: listMalls().length } })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
})

// POST /api/mall-tenants/import - 导入CSV（仅管理员）
router.post('/import', authenticate, requireAdmin, upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: '请上传 CSV 文件' })
    const csvRaw = readCsvText(req.file.path)
    const lines = csvRaw.trim().split('\n')
    if (lines.length < 2) return res.status(400).json({ success: false, message: 'CSV 文件为空' })

    function parseCSVLine(line) {
      const result = []; let cur = '', inQ = false
      for (const ch of line) {
        if (ch === '"') { inQ = !inQ }
        else if (ch === ',' && !inQ) { result.push(cur.trim()); cur = '' }
        else { cur += ch }
      }
      result.push(cur.trim())
      return result
    }

    const headers = parseCSVLine(lines[0])
    const existing = getAll()
    let added = 0

    for (let i = 1; i < lines.length; i++) {
      const vals = parseCSVLine(lines[i])
      const row = {}
      headers.forEach((h, idx) => {
        const raw = vals[idx] || ''
        // 文本字段不应转为数字
        const textFields = ['商场ID','商场名称','商户ID','商户名称','商户类型','所在楼层','评分','城市','区县','商圈','归类','地址','备注','营业时间','数据出处','数据年月']
        if (textFields.includes(h)) {
          row[h] = raw
        } else {
          const cleaned = raw.replace(/,/g, '')
          const num = parseFloat(cleaned)
          row[h] = isNaN(num) ? raw : num
        }
      })
      if (!row['商户ID']) continue
      const idx = existing.findIndex(d => d['商户ID'] === row['商户ID'])
      if (idx >= 0) existing[idx] = row
      else existing.push(row)
      added++
    }

    fs.writeFileSync(getDataPath(), JSON.stringify(existing, null, 2))
    invalidate()
    fs.unlinkSync(req.file.path)
    res.json({ success: true, message: `导入成功，处理 ${added} 条`, total: existing.length })
  } catch (error) {
    console.error('[MallTenants] 导入失败:', error)
    // needConfirm 失败也⛔ 留临时文件（与导入模块同一纪律）
    if (req.file?.path) { try { fs.unlinkSync(req.file.path) } catch { /* 已删 */ } }
    res.status(500).json({ success: false, message: error.message })
  }
})

// GET /api/mall-tenants/options - 返回过滤选项（轻量，不含数据）
router.get('/options', authenticate, (req, res) => {
  try {
    res.json({ success: true, data: buildOptions() })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
})

/**
 * GET /api/mall-tenants/compare?mallIds=id1,id2&types=..&byClassification=true
 * 兼容：?malls=商场A,商场B（内部走 resolve 反查，名称口径）
 */
router.get('/compare', authenticate, (req, res) => {
  try {
    const mallIds = (req.query.mallIds || req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean)
    const mallNames = (req.query.malls || '').split(',').map(s => s.trim()).filter(Boolean)
    const types = (req.query.types || '').split(',').map(s => s.trim()).filter(Boolean)
    const byClassification = req.query.byClassification !== 'false'
    if (!mallIds.length && !mallNames.length) {
      return res.status(400).json({ success: false, message: '请提供 mallIds 或 malls' })
    }
    res.json({ success: true, data: compareMalls({ mallIds, malls: mallNames, types, byClassification }) })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
})

// DELETE /api/mall-tenants - 清除所有数据（仅管理员）
router.delete('/', authenticate, requireAdmin, (req, res) => {
  try {
    fs.writeFileSync(getDataPath(), JSON.stringify([]))
    invalidate()
    res.json({ success: true, message: '已清除所有商户数据' })
  } catch (error) {
    res.status(500).json({ success: false, message: error.message })
  }
})

export default router
