/**
 * 平台热力图层（v1.13.544）—— 替代「我的叠加图」用户自上传
 * ---------------------------------------------------------------------------
 * 背景：100 城热力图 ≈ 3.8 GiB / 3300+ 张，单账号 20 张限额根本装不下，用户自上传不可持续。
 *   改为平台托管：admin 用 `backend/scripts/import-heatmap.mjs` 把工具输出（整城网格）拼成
 *   **一张**整城 WebP（长边 ≤ 4096）后导入；一城一行，重导覆盖（只留最新一期）。
 *   用户端只读：地图图层面板「平台热力」按城市开关，不提供上传/配准/删除。
 *
 * 🔴🔴 设计红线（改代码前必读）
 *   ① **仅 Zensho 集团可见**：`isHeatmapViewer()` = 泉膳中国（organizations.name = HEATMAP_ORG_NAME，
 *      ⛔ 不是看 `users.company` 文本）的 owner + org_members 成员；admin 可预览/验收。
 *      其余登录用户列表返回空数组、读图 404（不泄露存在性）。
 *   ② **图片绝不能落 `/uploads/`**：生产 nginx 的 `/uploads/` 无鉴权直出 ⇒ 落 `backend/data/heatmaps/`
 *      （0600，32 位随机 hex 文件名），只能经 `GET /api/heatmaps/:id/image` 鉴权后读取。
 *   ③ **admin 写接口必须 requireAdmin**（导入 / 上下架 / 删除）；`router.use(authenticate)` 整组登录。
 *   ④ **不信任扩展名/MIME**：按魔数只收 PNG / WebP；bounds 必须北>南、东>西且在经纬度范围内。
 *
 * ⚠️ 坐标系：高德底图 GCJ-02；bounds 存 GCJ-02 的 north/south/east/west。
 *    前端 `L.imageOverlay(url, [[south, west],[north, east]], { interactive: false })`。
 *
 * ⚠️ 幂等零迁移：`heatmap_layers` 建表在 models/database.js（CREATE TABLE IF NOT EXISTS），
 *    生产 `pm2 restart` 即生效。目录可用 `R4B_HEATMAP_DIR` 覆盖（测试用）。
 */
import express from 'express'
import multer from 'multer'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import { dirname } from 'path'
import { getDb } from '../models/database.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { AMAP_KEY } from '../config.js'
import { textSearch } from '../utils/amapPoi.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const router = express.Router()

// 整组必须登录（含 GET /:id/image）
router.use(authenticate)

// ── 常量 ────────────────────────────────────────────────────────────────
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024       // 单张整城拼图上限 25MB
export const MAX_META_CHARS = 20000                    // meta JSON 字段上限
export const NAME_MAX = 40
export const DEFAULT_OPACITY = 0.85
export const HEATMAP_ORG_NAME = process.env.R4B_HEATMAP_ORG_NAME || '泉膳中国'
// 落盘文件名白名单：32 位 hex + 只允许 png/webp
const ALLOWED_FILE_KEY = /^[a-f0-9]{32}\.(png|webp)$/

/** 图片落盘根目录（⛔ 不在 nginx 的 /uploads/ alias 下；测试用 R4B_HEATMAP_DIR 覆盖） */
export function heatmapDir() {
  return process.env.R4B_HEATMAP_DIR || path.join(__dirname, '../../data/heatmaps')
}

/**
 * 是否可见者：admin（预览/验收）或 泉膳中国 集团 owner / 成员。
 * ⚠️ 用 organizations.name + owner_user_id + org_members 判，⛔ 不认 users.company 自由文本。
 */
export function isHeatmapViewer(db, user) {
  if (!user) return false
  if (user.role === 'admin') return true
  const org = db.prepare(
    'SELECT id, owner_user_id FROM organizations WHERE name = ? AND dissolved_at IS NULL ORDER BY id DESC LIMIT 1'
  ).get(HEATMAP_ORG_NAME)
  if (!org) return false
  if (Number(org.owner_user_id) === Number(user.id)) return true
  return !!db.prepare('SELECT 1 AS ok FROM org_members WHERE org_id = ? AND user_id = ? LIMIT 1').get(org.id, user.id)
}

// ── 图片类型（按魔数，不看扩展名/MIME）───────────────────────────────────
function sniffImage(buf) {
  if (!buf || buf.length < 12) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { ext: 'png', mime: 'image/png' }
  }
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' }
  }
  return null
}

// ── 字段校验 ─────────────────────────────────────────────────────────────
function toInt(v) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : NaN
}
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
}

/**
 * 解析导入 meta：
 *   { cityName, province, period, cols, rows, tileCount, width, height,
 *     bounds:{north,south,east,west}, opacity, meta }
 * 任何一项不合法都在**写盘之前**返回 error（避免 400 留孤儿文件）
 */
export function parseImportMeta(raw) {
  let m = raw
  if (typeof raw === 'string') {
    if (raw.length > MAX_META_CHARS) return { error: `meta 过长（>${MAX_META_CHARS} 字符）` }
    try { m = JSON.parse(raw) } catch (_) { return { error: 'meta 不是合法 JSON' } }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { error: '缺少导入信息（meta）' }

  const cityName = cleanText(m.cityName ?? m.city_name ?? m.city, NAME_MAX)
  if (!cityName) return { error: '缺少城市名（cityName）' }
  const province = cleanText(m.province, NAME_MAX)
  const period = cleanText(m.period, 20)

  const cols = toInt(m.cols)
  const rows = toInt(m.rows)
  if (!(cols >= 1 && cols <= 99 && cols % 2 === 1)) return { error: 'cols 必须是 1~99 的奇数（对称网格）' }
  if (!(rows >= 1 && rows <= 99 && rows % 2 === 1)) return { error: 'rows 必须是 1~99 的奇数（对称网格）' }
  const tileCount = m.tileCount == null && m.tile_count == null ? cols * rows : toInt(m.tileCount ?? m.tile_count)
  if (!(tileCount >= 1 && tileCount <= 99)) return { error: 'tileCount 必须是 1~99' }

  const b = m.bounds || {}
  const north = Number(b.north)
  const south = Number(b.south)
  const east = Number(b.east)
  const west = Number(b.west)
  if (![north, south, east, west].every((v) => Number.isFinite(v))) return { error: '缺少合法的四至坐标（bounds）' }
  if (north <= south) return { error: '四至不合法：north 必须大于 south' }
  if (east <= west) return { error: '四至不合法：east 必须大于 west' }
  if (north > 90 || south < -90 || east > 180 || west < -180) return { error: '四至超出经纬度范围' }

  const width = m.width == null ? 0 : toInt(m.width)
  const height = m.height == null ? 0 : toInt(m.height)
  if (width < 0 || width > 100000 || height < 0 || height > 100000) return { error: '图片尺寸不合法' }

  let opacity = m.opacity == null ? DEFAULT_OPACITY : Number(m.opacity)
  if (!Number.isFinite(opacity)) opacity = DEFAULT_OPACITY
  opacity = Math.min(1, Math.max(0.1, Math.round(opacity * 100) / 100))

  // 原始工具 meta（可选）：只保留 ≤ MAX_META_CHARS 的 JSON 文本，防止把整段冗长数据塞进库
  let metaText = ''
  if (m.meta != null) {
    try {
      const s = JSON.stringify(m.meta)
      if (s.length <= MAX_META_CHARS) metaText = s
    } catch (_) { /* 忽略 */ }
  }

  return {
    meta: { cityName, province, period, cols, rows, tileCount, width, height, bounds: { north, south, east, west }, opacity, metaText }
  }
}

// ── 序列化 ───────────────────────────────────────────────────────────────
function serialize(row, { admin = false } = {}) {
  const o = {
    id: row.id,
    cityName: row.city_name,
    province: row.province || '',
    period: row.period || '',
    cols: Number(row.cols),
    rows: Number(row.rows),
    tileCount: Number(row.tile_count),
    bounds: {
      north: Number(row.north),
      south: Number(row.south),
      east: Number(row.east),
      west: Number(row.west)
    },
    opacity: Number(row.opacity),
    width: Number(row.width || 0),
    height: Number(row.height || 0),
    bytes: Number(row.bytes || 0),
    updatedAt: row.updated_at
  }
  if (admin) {
    o.visible = !!row.visible
    o.createdAt = row.created_at
  }
  return o
}

function getLayerRow(id) {
  const n = Number(id)
  if (!Number.isInteger(n) || n <= 0) return null
  return getDb().prepare('SELECT * FROM heatmap_layers WHERE id = ?').get(n)
}

/** 删除某行对应的磁盘文件（不存在/非法文件名则忽略） */
function unlinkLayerFile(fileKey) {
  if (!fileKey || !ALLOWED_FILE_KEY.test(String(fileKey))) return
  try { fs.unlinkSync(path.join(heatmapDir(), String(fileKey))) } catch (_) { /* 忽略 */ }
}

// ── 用户端列表：仅 Zensho（+admin）可见；其余返回空数组（不泄露存在性）────────
router.get('/', (req, res) => {
  try {
    const db = getDb()
    if (!isHeatmapViewer(db, req.user)) return res.json({ success: true, layers: [] })
    const admin = req.user.role === 'admin'
    const rows = admin
      ? db.prepare('SELECT * FROM heatmap_layers ORDER BY city_name').all()
      : db.prepare('SELECT * FROM heatmap_layers WHERE visible = 1 ORDER BY city_name').all()
    res.json({ success: true, layers: rows.map((r) => serialize(r, { admin })) })
  } catch (e) {
    console.error('[heatmaps] 列表失败:', e.message)
    res.status(500).json({ success: false, message: '获取热力图层失败' })
  }
})

// ── 读图：登录 + 可见者 + 上架（admin 可预览下架的）────────────────────────
router.get('/:id/image', (req, res) => {
  try {
    const db = getDb()
    if (!isHeatmapViewer(db, req.user)) return res.status(404).json({ success: false, message: '热力图层不存在' })
    const row = getLayerRow(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: '热力图层不存在' })
    if (!row.visible && req.user.role !== 'admin') {
      return res.status(404).json({ success: false, message: '热力图层不存在' })
    }
    if (!ALLOWED_FILE_KEY.test(String(row.file_key || ''))) {
      return res.status(404).json({ success: false, message: '热力图层文件不存在' })
    }
    const dir = path.resolve(heatmapDir())
    const absPath = path.resolve(dir, String(row.file_key))
    if (!absPath.startsWith(dir + path.sep) || !fs.existsSync(absPath)) {
      return res.status(404).json({ success: false, message: '热力图层文件不存在' })
    }
    res.setHeader('Content-Type', row.mime || 'application/octet-stream')
    res.setHeader('Cache-Control', 'private, no-cache')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.sendFile(absPath)
  } catch (e) {
    console.error('[heatmaps] 读图失败:', e.message)
    res.status(500).json({ success: false, message: '读取热力图层失败' })
  }
})

// ═══════════════════════════════════════════════════════════════════════
// 以下是 admin 管理接口（全部 requireAdmin）
// ═══════════════════════════════════════════════════════════════════════

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1, fields: 6, fieldSize: MAX_META_CHARS + 4096 }
})

function uploadOneImage(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: `图片不能超过 ${MAX_IMPORT_BYTES / 1024 / 1024}MB` })
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ success: false, message: '请上传单张图片（字段名 image）' })
    }
    if (err.code === 'LIMIT_FIELD_VALUE' || err.code === 'LIMIT_FIELD_COUNT') {
      return res.status(400).json({ success: false, message: '导入信息（meta）过大或字段过多' })
    }
    return res.status(400).json({ success: false, message: '热力图上传失败' })
  })
}

// ── admin 地理编码辅助：解析「XX市人民政府」坐标（导入脚本算四至用）──────────
//    为什么不让脚本直接用城市中心点：DataV 的 center 是老城中心（常州差 ~4km），
//    而工具截图的中心张是「市政府所在地」，必须用高德 POI 查市政府才贴合。
router.get('/admin/geocode', requireAdmin, async (req, res) => {
  try {
    const city = cleanText(req.query.city, NAME_MAX)
    if (!city) return res.status(400).json({ success: false, message: '缺少 city' })
    if (!AMAP_KEY) return res.status(503).json({ success: false, message: '服务端未配置高德 Key（AMAP_KEY），请用 --center 手动指定市政府坐标' })
    const q = `${city}人民政府`
    let r = await textSearch(city, q)
    let p = (r && r.pois && r.pois[0]) || null
    if (!p) {
      r = await textSearch('', q)
      p = (r && r.pois && r.pois[0]) || null
    }
    if (!p || !Number.isFinite(Number(p.lng)) || !Number.isFinite(Number(p.lat))) {
      return res.status(404).json({ success: false, message: `高德未找到「${q}」` })
    }
    res.json({ success: true, name: p.name || q, lng: Number(p.lng), lat: Number(p.lat) })
  } catch (e) {
    console.error('[heatmaps] 市政府地理编码失败:', e.message)
    res.status(502).json({ success: false, message: '高德查询失败：' + (e.message || '未知错误') })
  }
})

// ── admin 列表：全部图层（含下架），带 visible / bytes / 时间 ───────────────
router.get('/admin/list', requireAdmin, (req, res) => {
  try {
    const rows = getDb().prepare('SELECT * FROM heatmap_layers ORDER BY city_name').all()
    const totalBytes = rows.reduce((a, r) => a + Number(r.bytes || 0), 0)
    res.json({ success: true, layers: rows.map((r) => serialize(r, { admin: true })), totalBytes })
  } catch (e) {
    console.error('[heatmaps] admin 列表失败:', e.message)
    res.status(500).json({ success: false, message: '获取热力图层失败' })
  }
})

// ── admin 导入：multipart image（整城拼图）+ meta（JSON 字符串）──────────────
//    同一 cityName 重复导入 ⇒ 覆盖旧行 + 删旧文件（只留最新一期）
router.post('/admin/import', requireAdmin, uploadOneImage, (req, res) => {
  let absPath = null
  try {
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ success: false, message: '请上传热力图图片（字段名 image）' })
    }
    const parsed = parseImportMeta(req.body && req.body.meta)
    if (parsed.error) return res.status(400).json({ success: false, message: parsed.error })
    const kind = sniffImage(req.file.buffer)
    if (!kind) return res.status(400).json({ success: false, message: '仅支持 PNG / WebP 图片（按文件内容校验）' })

    const m = parsed.meta
    const dir = heatmapDir()
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const fileKey = crypto.randomBytes(16).toString('hex') + '.' + kind.ext
    absPath = path.join(dir, fileKey)
    fs.writeFileSync(absPath, req.file.buffer, { mode: 0o600 })

    const db = getDb()
    const existing = db.prepare('SELECT * FROM heatmap_layers WHERE city_name = ?').get(m.cityName)
    let row
    try {
      if (existing) {
        db.prepare(
          `UPDATE heatmap_layers SET province = ?, period = ?, file_key = ?, mime = ?, width = ?, height = ?,
             bytes = ?, cols = ?, rows = ?, tile_count = ?, north = ?, south = ?, east = ?, west = ?,
             opacity = ?, meta_json = ?, visible = 1, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        ).run(
          m.province, m.period, fileKey, kind.mime, m.width, m.height, req.file.buffer.length,
          m.cols, m.rows, m.tileCount, m.bounds.north, m.bounds.south, m.bounds.east, m.bounds.west,
          m.opacity, m.metaText, existing.id
        )
        row = getLayerRow(existing.id)
      } else {
        const r = db.prepare(
          `INSERT INTO heatmap_layers (city_name, province, period, file_key, mime, width, height, bytes,
             cols, rows, tile_count, north, south, east, west, opacity, visible, meta_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        ).run(
          m.cityName, m.province, m.period, fileKey, kind.mime, m.width, m.height, req.file.buffer.length,
          m.cols, m.rows, m.tileCount, m.bounds.north, m.bounds.south, m.bounds.east, m.bounds.west,
          m.opacity, m.metaText
        )
        row = getLayerRow(r.lastInsertRowid)
      }
    } catch (e) {
      // 写库失败 ⇒ 清掉刚落盘的孤儿文件
      try { fs.unlinkSync(absPath) } catch (_) { /* 忽略 */ }
      throw e
    }
    // 覆盖成功后才删旧文件（失败时旧图仍可用）
    if (existing && existing.file_key && existing.file_key !== fileKey) unlinkLayerFile(existing.file_key)

    res.status(existing ? 200 : 201).json({
      success: true,
      replaced: !!existing,
      layer: serialize(row, { admin: true })
    })
  } catch (e) {
    console.error('[heatmaps] 导入失败:', e.message)
    if (absPath && !getDb().prepare('SELECT 1 AS ok FROM heatmap_layers WHERE file_key = ?').get(path.basename(absPath))) {
      try { fs.unlinkSync(absPath) } catch (_) { /* 忽略 */ }
    }
    res.status(500).json({ success: false, message: '导入热力图层失败' })
  }
})

// ── admin 上架 / 下架（只改 visible）────────────────────────────────────────
router.patch('/admin/:id', requireAdmin, (req, res) => {
  try {
    const row = getLayerRow(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: '热力图层不存在' })
    const body = req.body || {}
    if (!('visible' in body)) return res.status(400).json({ success: false, message: '缺少 visible' })
    const v = body.visible === true || body.visible === 1 || body.visible === '1' || body.visible === 'true' ? 1 : 0
    getDb().prepare('UPDATE heatmap_layers SET visible = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(v, row.id)
    res.json({ success: true, layer: serialize(getLayerRow(row.id), { admin: true }) })
  } catch (e) {
    console.error('[heatmaps] 上下架失败:', e.message)
    res.status(500).json({ success: false, message: '更新热力图层失败' })
  }
})

// ── admin 删除（删行 + 删文件）──────────────────────────────────────────────
router.delete('/admin/:id', requireAdmin, (req, res) => {
  try {
    const row = getLayerRow(req.params.id)
    if (!row) return res.status(404).json({ success: false, message: '热力图层不存在' })
    getDb().prepare('DELETE FROM heatmap_layers WHERE id = ?').run(row.id)
    unlinkLayerFile(row.file_key)
    res.json({ success: true, deleted: true })
  } catch (e) {
    console.error('[heatmaps] 删除失败:', e.message)
    res.status(500).json({ success: false, message: '删除热力图层失败' })
  }
})

export default router
