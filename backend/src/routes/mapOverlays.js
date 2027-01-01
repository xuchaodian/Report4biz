/**
 * 我的叠加图（v1.13.538）—— 用户自上传的热力图/截图图层，按经纬度配准后叠加到地图
 * ---------------------------------------------------------------------------
 * 场景：业主把美团等高德系底图上的热力图截图（或透明 PNG）上传到系统，在图上拖动四角
 *   手柄对齐地标，保存为一块 imageOverlay（GCJ-02），以后可反复开关/调透明度。
 *
 * 🔴🔴 三条设计红线（改代码前必读）
 *   ① **私有资产，仅本人可见**：每一行都属于 `user_id`，列表 / 改 / 删 / 读图
 *      全部 `WHERE id = ? AND user_id = ?`。⛔ admin 也不放大（与 /api/markers、
 *      /api/candidates 同口径：这是「我自己的图」，不是平台数据）。
 *      路由组统一 `router.use(authenticate)` —— 含读图接口，漏挂＝白送别人资产。
 *   ② **图片绝不能落 `/uploads/`**：生产 nginx 有 `location ^~ /uploads/ { alias …/uploads/; }`
 *      且 **没有任何鉴权** ⇒ 放进去等于公开可下载。因此落 `backend/data/map-overlays/`
 *      （不对外静态服务），只能经 `GET /api/map-overlays/:id/image` 鉴权+归属后读取。
 *   ③ **不信任原文件名/扩展名/MIME**：类型按魔数判定（PNG / JPEG / WebP），落盘文件名
 *      为 32 位随机 hex + 由魔数决定的扩展名（`file_key`），`sendFile` 前再校验白名单。
 *
 * ⚠️ 坐标系：系统底图（高德矢量/腾讯/影像）均为 **GCJ-02**，叠加图 bounds 直接存
 *    GCJ-02 的 north/south/east/west。前端 `L.imageOverlay(url, [[south, west],[north, east]])`。
 *    未配准（四至为 NULL）⇒ `hasBounds:false`，前端不渲染、显示「未配准」。
 *
 * ⚠️ 幂等零迁移：`map_overlays` 表由 models/database.js 的 CREATE TABLE IF NOT EXISTS
 *    在启动时建，生产 `pm2 restart` 即生效，无需手工脚本。
 *    图片目录在首次写入时 `mkdir -p`（测试用 `R4B_OVERLAY_DIR` 指向临时目录）。
 */
import express from 'express'
import multer from 'multer'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import { dirname } from 'path'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { overLimit } from '../utils/rateLimit.js'
import { ARK_API_KEY, AMAP_KEY } from '../config.js'
import { getGlobalMonthlyTokens, AI_GLOBAL_MONTHLY_TOKEN_CAP, loadAiUser, isAdmin } from '../utils/aiQuota.js'
import { recognizeAndLocate, MAX_AUTO_LOCATE_BYTES } from '../utils/overlayLocate.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const router = express.Router()

// 整组必须登录（含 GET /:id/image）—— ⛔ 不要在下面的路由上再各自漏挂
router.use(authenticate)

// 常量（与前端弹窗提示保持同口径）
export const MAX_BYTES = 10 * 1024 * 1024   // 单张图片上限 10MB
export const MAX_PER_USER = 20             // 每个账号最多保存 20 张叠加图
// v1.13.543：每账号叠加图总占用上限（防止 20×10MB 把服务器磁盘撑爆）；可用 env 覆盖便于测试
export const MAX_TOTAL_BYTES_PER_USER = Number(process.env.R4B_OVERLAY_TOTAL_BYTES) || 50 * 1024 * 1024
export const NAME_MAX = 60
export const DEFAULT_OPACITY = 0.85

const ALLOWED_FILE_KEY = /^[a-f0-9]{32}\.(png|jpg|webp)$/

/** 图片落盘根目录（⛔ 不在 nginx 的 /uploads/ alias 下；可在测试中用 R4B_OVERLAY_DIR 覆盖） */
function overlayDir() {
  return process.env.R4B_OVERLAY_DIR || path.join(__dirname, '../../data/map-overlays')
}

/** 内存上传：先拿 buffer 验魔数再落盘，避免非法文件先写进磁盘 */
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 }
})

/** 包一层 multer：错误转成统一 JSON（否则会落进 app.js 的 5MB/500 兜底） */
function uploadOneImage(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (!err) return next()
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: `图片不能超过 ${MAX_BYTES / 1024 / 1024}MB` })
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ success: false, message: '请上传单张图片（字段名 image）' })
    }
    return res.status(400).json({ success: false, message: '图片上传失败' })
  })
}

/** 按文件头（魔数）识别图片类型；⛔ 不看扩展名、不看客户端 MIME */
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
    buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A
  ) return { mime: 'image/png', ext: '.png' }
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { mime: 'image/jpeg', ext: '.jpg' }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' }
  }
  return null
}

/** 还原 multer/busboy 按 latin1 解码的中文文件名（与 competitorSnapshots 同一修法） */
function fixUploadedName(name) {
  if (!name) return ''
  if (/[\u4e00-\u9fff]/.test(name)) return name
  try {
    const restored = Buffer.from(name, 'latin1').toString('utf8')
    return /[\u4e00-\u9fff]/.test(restored) && !restored.includes('\uFFFD') ? restored : name
  } catch (e) {
    return name
  }
}

/** 名称清洗：去控制字符、压空白、截断到 60 字 */
function cleanName(v) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
}

/** 校验四至（GCJ-02）：四项必需、经纬度合法、北>南、东>西、范围不为 0 */
export function parseBounds(src) {
  const out = {}
  for (const k of ['north', 'south', 'east', 'west']) {
    const v = src ? src[k] : undefined
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') {
      return { error: '四至坐标不完整（需 north/south/east/west）' }
    }
    const n = Number(v)
    if (!Number.isFinite(n)) return { error: '四至坐标必须是数字' }
    out[k] = n
  }
  const { north, south, east, west } = out
  if (north < -90 || north > 90 || south < -90 || south > 90) return { error: '纬度需在 -90 ~ 90 之间' }
  if (east < -180 || east > 180 || west < -180 || west > 180) return { error: '经度需在 -180 ~ 180 之间' }
  if (!(north > south)) return { error: '北纬必须大于南纬' }
  if (!(east > west)) return { error: '东经必须大于西经' }
  if (north - south < 1e-6 || east - west < 1e-6) return { error: '配准范围过小' }
  return { bounds: out }
}

/** 单张叠加图磁盘占用（字节）；文件缺失/非法键按 0 计（不抛） */
function rowFileSize(row) {
  try {
    if (!ALLOWED_FILE_KEY.test(String(row.file_key || ''))) return 0
    return fs.statSync(path.resolve(overlayDir(), row.file_key)).size
  } catch (e) {
    return 0
  }
}

/** 某账号已用叠加图存储字节数（最多 20 行，stat 成本可忽略） */
function userUsedBytes(db, userId) {
  const rows = db.prepare('SELECT file_key FROM map_overlays WHERE user_id = ?').all(userId)
  return rows.reduce((sum, r) => sum + rowFileSize(r), 0)
}

/** 对外序列化：不暴露 file_key / user_id */
function serialize(row) {
  const hasBounds = row.north !== null && row.north !== undefined &&
    row.south !== null && row.south !== undefined &&
    row.east !== null && row.east !== undefined &&
    row.west !== null && row.west !== undefined
  return {
    id: row.id,
    name: row.name || '',
    opacity: Number(row.opacity),
    visible: !!row.visible,
    north: hasBounds ? Number(row.north) : null,
    south: hasBounds ? Number(row.south) : null,
    east: hasBounds ? Number(row.east) : null,
    west: hasBounds ? Number(row.west) : null,
    hasBounds,
    imageUrl: `/api/map-overlays/${row.id}/image`,
    size: rowFileSize(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/** 取本人记录；不是本人的 ⇒ null（路由统一 404，不区分「不存在」与「不是你的」） */
function getOwnRow(id, userId) {
  const n = Number(id)
  if (!Number.isInteger(n) || n <= 0) return null
  return getDb().prepare('SELECT * FROM map_overlays WHERE id = ? AND user_id = ?').get(n, userId)
}

function serializeList(rows) {
  return rows.map(serialize)
}

// ── 列表：只返回本人的叠加图（按新建倒序）──────────────────────────────
router.get('/', (req, res) => {
  try {
    const rows = getDb().prepare(
      'SELECT * FROM map_overlays WHERE user_id = ? ORDER BY id DESC'
    ).all(req.user.id)
    res.json({ success: true, data: serializeList(rows) })
  } catch (e) {
    console.error('[map-overlays] 列表失败:', e.message)
    res.status(500).json({ success: false, message: '获取叠加图失败' })
  }
})

// ── 上传：multipart 字段 image（图片）+ name（可选）+ 四至（可选，north/south/east/west）
//   ⚠️ 鉴权已在 router.use(authenticate) 完成 —— 未登录请求到不了 multer（不会写盘）
//   ⚠️ 四至校验必须在写盘之前：否则 400 会留下孤儿文件
router.post('/', uploadOneImage, (req, res) => {
  const userId = req.user.id
  try {
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ success: false, message: '请选择要上传的图片' })
    }
    const kind = sniffImage(req.file.buffer)
    if (!kind) {
      return res.status(400).json({ success: false, message: '仅支持 PNG / JPEG / WebP 图片' })
    }
    const db = getDb()
    const cnt = db.prepare('SELECT COUNT(*) AS n FROM map_overlays WHERE user_id = ?').get(userId)?.n || 0
    if (cnt >= MAX_PER_USER) {
      return res.status(400).json({ success: false, message: `最多保存 ${MAX_PER_USER} 张叠加图，请先删除不用的` })
    }
    // 总容量上限（v1.13.543）：在写盘前判，避免留下孤儿文件
    const usedBytes = userUsedBytes(db, userId)
    if (usedBytes + req.file.buffer.length > MAX_TOTAL_BYTES_PER_USER) {
      return res.status(400).json({
        success: false,
        message: `叠加图存储空间不足（已用 ${(usedBytes / 1024 / 1024).toFixed(1)}MB，上限 ${Math.round(MAX_TOTAL_BYTES_PER_USER / 1024 / 1024)}MB），请先删除不用的叠加图`
      })
    }

    const original = fixUploadedName(req.file.originalname || '')
    const defaultName = path.basename(original, path.extname(original)).trim()
    const name = cleanName(req.body && req.body.name) || cleanName(defaultName) || '我的叠加图'

    // 可选四至（v1.13.540）：前端粘四角坐标算好后随上传提交 ⇒ 一次请求即完成配准
    const body = req.body || {}
    let bounds = null
    if (['north', 'south', 'east', 'west'].some((k) => k in body)) {
      const r = parseBounds(body)
      if (r.error) return res.status(400).json({ success: false, message: r.error })
      bounds = r.bounds
    }

    const dir = overlayDir()
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    const fileKey = crypto.randomBytes(16).toString('hex') + kind.ext
    const absPath = path.join(dir, fileKey)
    fs.writeFileSync(absPath, req.file.buffer, { mode: 0o600 })

    let row
    try {
      const r = bounds
        ? db.prepare(
          `INSERT INTO map_overlays (user_id, name, file_key, mime, opacity, visible, north, south, east, west)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
        ).run(userId, name, fileKey, kind.mime, DEFAULT_OPACITY, bounds.north, bounds.south, bounds.east, bounds.west)
        : db.prepare(
          `INSERT INTO map_overlays (user_id, name, file_key, mime, opacity, visible)
           VALUES (?, ?, ?, ?, ?, 1)`
        ).run(userId, name, fileKey, kind.mime, DEFAULT_OPACITY)
      row = db.prepare('SELECT * FROM map_overlays WHERE id = ? AND user_id = ?').get(r.lastInsertRowid, userId)
    } catch (e) {
      // 写库失败 ⇒ 清掉刚落盘的孤儿文件
      try { fs.unlinkSync(absPath) } catch (_) { /* 忽略 */ }
      throw e
    }
    res.status(201).json({ success: true, data: serialize(row) })
  } catch (e) {
    console.error('[map-overlays] 上传失败:', e.message)
    res.status(500).json({ success: false, message: '上传叠加图失败' })
  }
})

// ── 读图：鉴权 + 归属校验后回传原图（不进 nginx /uploads/ 公开目录）──────
router.get('/:id/image', (req, res) => {
  try {
    const row = getOwnRow(req.params.id, req.user.id)
    if (!row) return res.status(404).json({ success: false, message: '叠加图不存在' })
    if (!ALLOWED_FILE_KEY.test(String(row.file_key || ''))) {
      return res.status(404).json({ success: false, message: '叠加图文件不存在' })
    }
    const absPath = path.resolve(overlayDir(), row.file_key)
    if (!fs.existsSync(absPath)) return res.status(404).json({ success: false, message: '叠加图文件不存在' })
    res.setHeader('Content-Type', row.mime || 'application/octet-stream')
    res.setHeader('Cache-Control', 'private, no-cache')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.sendFile(absPath)
  } catch (e) {
    console.error('[map-overlays] 读图失败:', e.message)
    res.status(500).json({ success: false, message: '读取叠加图失败' })
  }
})

// ── 自动识别定位（v1.13.541）：豆包视觉读图上地标 → 高德查坐标 → RANSAC 拟合四至 ──
//   ⚠️ 只返回建议四至，**不写库**；用户在前端确认后再走 `PUT /:id`（⛔ 不静默保存错误结果）。
//   ⚠️ 外发：图片会发送至火山方舟并留痕到 ai_egress_log（前端有知情提示 + aiEgress 开关）。
//   ⚠️ 每小时次数上限防刷（豆包视觉约 ¥0.03/次、高德检索约 15 次/张）。
export const MAX_LOCATE_PER_HOUR = 20
router.post('/:id/auto-locate', async (req, res) => {
  try {
    const userId = req.user.id
    if (overLimit(`overlay-locate:${userId}`, MAX_LOCATE_PER_HOUR, 60 * 60 * 1000)) {
      return res.status(429).json({ success: false, message: `自动识别每小时最多 ${MAX_LOCATE_PER_HOUR} 次，请稍后再试` })
    }
    if (!ARK_API_KEY || !AMAP_KEY) {
      return res.status(503).json({ success: false, message: '自动识别服务未配置（缺少 AI 或地图 Key），请改用四角坐标或手柄配准' })
    }
    const row = getOwnRow(req.params.id, userId)
    if (!row) return res.status(404).json({ success: false, message: '叠加图不存在' })
    if (!ALLOWED_FILE_KEY.test(String(row.file_key || ''))) {
      return res.status(404).json({ success: false, message: '叠加图文件不存在' })
    }
    const absPath = path.resolve(overlayDir(), row.file_key)
    if (!fs.existsSync(absPath)) return res.status(404).json({ success: false, message: '叠加图文件不存在' })
    const buffer = fs.readFileSync(absPath)
    if (buffer.length > MAX_AUTO_LOCATE_BYTES) {
      return res.status(400).json({ success: false, message: `图片超过 ${MAX_AUTO_LOCATE_BYTES / 1024 / 1024}MB，请压缩后再上传识别` })
    }
    const db = getDb()
    const user = loadAiUser(db, userId)
    if (user && !isAdmin(user) && getGlobalMonthlyTokens(db) >= AI_GLOBAL_MONTHLY_TOKEN_CAP) {
      return res.status(503).json({ success: false, message: '本月全站 AI 用量已达预算上限，自动识别临时停用，下月 1 日自动恢复' })
    }
    // 外发审计留痕：先记再调（图片一旦发出即已外发，失败也要留痕）
    try {
      db.prepare('INSERT INTO ai_egress_log (user_id, endpoint, payload_chars) VALUES (?, ?, ?)')
        .run(userId, 'overlay-locate', Math.ceil((buffer.length * 4) / 3))
      console.log(`[AI-Egress] user=${userId} endpoint=overlay-locate overlay=${row.id} bytes=${buffer.length} → ark.cn-beijing.volces.com`)
    } catch (e) {
      console.error('[map-overlays] 记录外发日志失败:', e.message)
    }
    const cityHint = String((req.body && req.body.city) || '').trim().slice(0, 20)
    const result = await recognizeAndLocate({ buffer, mime: row.mime || 'image/png', cityHint })
    // token 用量留账：endpoint='overlay-locate' 不在 AI_COUNTED_ENDPOINTS 内 ⇒ 不扣「AI 助手次数」，只计入成本
    const totalTokens = Number(result?.usage?.total_tokens) || 0
    if (totalTokens > 0) {
      try {
        db.prepare('INSERT INTO ai_usage (user_id, tokens_used, endpoint) VALUES (?, ?, ?)').run(userId, totalTokens, 'overlay-locate')
      } catch (e) {
        console.error('[map-overlays] 记录 token 用量失败:', e.message)
      }
    }
    if (!result.ok) {
      const status = result.code === 'UPSTREAM' || result.code === 'BAD_AI_OUTPUT' ? 502 : 422
      return res.status(status).json({
        success: false,
        code: result.code,
        message: result.message,
        data: {
          city: result.city || '',
          total: result.total || 0,
          matchedCount: result.matchedCount || 0,
          inliers: result.inliers || [],
          outliers: result.outliers || [],
          unresolved: result.unresolved || []
        }
      })
    }
    res.json({
      success: true,
      data: {
        overlayId: row.id,
        city: result.city || '',
        bounds: result.bounds,
        total: result.total,
        matchedCount: result.matchedCount,
        inliers: result.inliers,
        outliers: result.outliers,
        unresolved: result.unresolved,
        residualMeters: result.residualMeters,
        residualRms: result.residualRms,
        model: result.model
      }
    })
  } catch (e) {
    console.error('[map-overlays] 自动识别失败:', e.message)
    res.status(500).json({ success: false, message: '自动识别失败，请稍后重试或改用四角坐标/手柄配准' })
  }
})

// ── 更新：name / opacity / visible / 四至（可任意子集；四至必须四项齐全）──
router.put('/:id', (req, res) => {
  try {
    const userId = req.user.id
    const row = getOwnRow(req.params.id, userId)
    if (!row) return res.status(404).json({ success: false, message: '叠加图不存在' })
    const body = req.body || {}
    const patch = {}

    if ('name' in body) {
      const name = cleanName(body.name)
      if (!name) return res.status(400).json({ success: false, message: '名称不能为空' })
      patch.name = name
    }
    if ('opacity' in body) {
      const op = Number(body.opacity)
      if (!Number.isFinite(op) || op < 0 || op > 1) {
        return res.status(400).json({ success: false, message: '透明度需在 0 ~ 1 之间' })
      }
      patch.opacity = op
    }
    if ('visible' in body) {
      patch.visible = (body.visible === true || body.visible === 1 || body.visible === '1') ? 1 : 0
    }
    if (['north', 'south', 'east', 'west'].some((k) => k in body)) {
      const r = parseBounds(body)
      if (r.error) return res.status(400).json({ success: false, message: r.error })
      Object.assign(patch, r.bounds)
    }

    const keys = Object.keys(patch)
    if (keys.length === 0) return res.status(400).json({ success: false, message: '没有可更新的字段' })

    const setSql = keys.map((k) => `${k} = ?`).join(', ')
    const params = keys.map((k) => patch[k])
    getDb().prepare(
      `UPDATE map_overlays SET ${setSql}, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?`
    ).run(...params, row.id, userId)
    const next = getOwnRow(row.id, userId)
    res.json({ success: true, data: serialize(next) })
  } catch (e) {
    console.error('[map-overlays] 更新失败:', e.message)
    res.status(500).json({ success: false, message: '保存叠加图失败' })
  }
})

// ── 删除：删行 + 删磁盘文件（仅本人）───────────────────────────────────
router.delete('/:id', (req, res) => {
  try {
    const userId = req.user.id
    const row = getOwnRow(req.params.id, userId)
    if (!row) return res.status(404).json({ success: false, message: '叠加图不存在' })
    getDb().prepare('DELETE FROM map_overlays WHERE id = ? AND user_id = ?').run(row.id, userId)
    if (ALLOWED_FILE_KEY.test(String(row.file_key || ''))) {
      try { fs.unlinkSync(path.resolve(overlayDir(), row.file_key)) } catch (_) { /* 文件已不在 ⇒ 幂等忽略 */ }
    }
    res.json({ success: true })
  } catch (e) {
    console.error('[map-overlays] 删除失败:', e.message)
    res.status(500).json({ success: false, message: '删除叠加图失败' })
  }
})

export default router
