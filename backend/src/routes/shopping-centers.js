import express from 'express'
import multer from 'multer'
import Papa from 'papaparse'
import fs from 'fs'
import { readCsvText } from '../utils/csvEncoding.js'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'

const router = express.Router()
const upload = multer({ dest: 'uploads/' })

// ===== v1.13.479：购物中心导入的字段映射与校验 =====
// 同时认三套表头：系统模板（英文）| 202606 期（中文）| 202612 期（英文，明细见 norm 脚本）
// ⚠️ 只做「解析 + 校验」，不做城市归一 —— 归一需要维护自治州/地区/盟名单，
//    放在离线清洗脚本（clean_shopping_centers_202612.py）里做，避免两处名单漂移。
const FIELD_ALIASES = {
  store_code: ['store_code', 'id', '点评ID'],
  name: ['name', '店名'],
  store_category: ['store_category', '分类', '大分类'],
  city: ['city', '城市'],
  district: ['district', '区县'],
  trade_area: ['trade_area', '商圈'],
  address: ['address', '地址'],
  stars: ['stars', '星级'],
  comments: ['comments', '评论数'],
  comments_202606: ['comments_202606'],
  comments_202512: ['comments_202512'],
  comments_202506: ['comments_202506'],
  open_time: ['open_time'],
  area_wan: ['area_wan', 'area'],
  floor: ['floor', '所在楼层'],
  rank_info: ['rank_info', '榜单'],
  latitude: ['latitude', '纬度'],
  longitude: ['longitude', '经度'],
}

function pickField(row, key) {
  for (const k of FIELD_ALIASES[key]) {
    const v = row[k]
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

function toNum(v) {
  if (v === '') return null
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}

function toIntOrNull(v) {
  if (v === '') return null
  const n = parseInt(v, 10)
  return Number.isFinite(n) ? n : null
}

// 城市是否已带行政区后缀（用于警告「疑似未归一」，不阻塞导入）
const CITY_SUFFIX = ['市', '州', '地区', '盟', '县', '林区']
function cityLooksNormalized(city) {
  return CITY_SUFFIX.some(s => city.endsWith(s))
}

/**
 * 解析一行 CSV → 入库值
 * @returns {{ok:true, value:object} | {ok:false, reason:string, name:string}}
 */
function parseCenterRow(row) {
  const name = pickField(row, 'name')
  const latRaw = pickField(row, 'latitude')
  const lngRaw = pickField(row, 'longitude')
  const latitude = toNum(latRaw)
  const longitude = toNum(lngRaw)

  if (!name) return { ok: false, reason: 'missing_name', name: '' }
  if (latitude === null || longitude === null) {
    return { ok: false, reason: 'missing_coord', name }
  }
  // 中国陆地范围（与清洗脚本同口径）；顺手挡掉南极/经纬颠倒之类的脏数据
  if (!(latitude > 3 && latitude < 54 && longitude > 73 && longitude < 136)) {
    return { ok: false, reason: 'coord_out_of_china', name }
  }

  let category = pickField(row, 'store_category')
  // 与清洗脚本同口径：数据源恒为「商场」，系统语义是「购物中心」
  if (category === '商场') category = '购物中心'

  return {
    ok: true,
    value: {
      store_code: pickField(row, 'store_code'),
      name,
      store_category: category,
      city: pickField(row, 'city'),
      district: pickField(row, 'district'),
      trade_area: pickField(row, 'trade_area'),
      address: pickField(row, 'address'),
      rank_info: pickField(row, 'rank_info'),
      comments: toIntOrNull(pickField(row, 'comments')) ?? 0,
      comments_202606: toIntOrNull(pickField(row, 'comments_202606')),
      comments_202512: toIntOrNull(pickField(row, 'comments_202512')),
      comments_202506: toIntOrNull(pickField(row, 'comments_202506')),
      open_time: pickField(row, 'open_time'),
      area_wan: toNum(pickField(row, 'area_wan')),
      floor: pickField(row, 'floor'),
      stars: toNum(pickField(row, 'stars')) ?? 0,
      latitude,
      longitude,
    },
  }
}

const INSERT_COLUMNS = `user_id, store_code, name, store_category,
  city, district, trade_area, address, rank_info,
  comments, comments_202606, comments_202512, comments_202506,
  open_time, area_wan, floor, stars, latitude, longitude,
  status, icon_color, created_at, updated_at`

const INSERT_PLACEHOLDERS = `?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now')`

function insertCenter(db, userId, v, status, iconColor) {
  return db.prepare(`INSERT INTO shopping_centers (${INSERT_COLUMNS}) VALUES (${INSERT_PLACEHOLDERS})`).run(
    userId, v.store_code, v.name, v.store_category,
    v.city, v.district, v.trade_area, v.address, v.rank_info,
    v.comments, v.comments_202606, v.comments_202512, v.comments_202506,
    v.open_time, v.area_wan, v.floor, v.stars, v.latitude, v.longitude,
    status, iconColor
  )
}

// 获取所有购物中心
// 支持分页: ?page=1&pageSize=20&keyword=&city=&district=&category=&tradeArea=
// 无page参数时返回全量（兼容地图）
// ?fields=light → 只返回地图/列表用得到的 12 列（v1.13.480：全量 9.17MB，轻量 4.84MB）
//   ⚠️ 为什么留着 address/store_code/trade_area：前端 `filteredList`（表格筛选 → 地图 visibleIds
//   联动）的判据与后端 `WHERE` 完全等价（keyword 走 name/address/store_code 三者 LIKE，
//   商圈走 trade_area 等值）。少一列就会「表格筛出 20 条、地图还亮 300 个点」，
//   比多传几百 KB 更糟。
router.get('/', authenticate, (req, res) => {
  try {
    const db = getDb()
    const page = parseInt(req.query.page)
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize) || 20))
    const keyword = (req.query.keyword || '').trim()
    const city = req.query.city || ''
    const district = req.query.district || ''
    const category = req.query.category || ''
    const tradeArea = req.query.tradeArea || ''
    const starsMin = req.query.starsMin ? parseFloat(req.query.starsMin) : 0
    const commentsMin = req.query.commentsMin ? parseInt(req.query.commentsMin) : 0
    const light = req.query.fields === 'light'

    let where = 'WHERE 1=1'
    const params = []
    if (keyword) { where += ' AND (name LIKE ? OR address LIKE ? OR store_code LIKE ?)'; const kw = `%${keyword}%`; params.push(kw, kw, kw) }
    if (city) { where += ' AND city = ?'; params.push(city) }
    if (district) { where += ' AND district = ?'; params.push(district) }
    if (category) { where += ' AND store_category = ?'; params.push(category) }
    if (tradeArea) { where += ' AND trade_area = ?'; params.push(tradeArea) }
    if (starsMin > 0) { where += ' AND (stars IS NOT NULL AND stars >= ?)'; params.push(starsMin) }
    if (commentsMin > 0) { where += ' AND (comments IS NOT NULL AND comments >= ?)'; params.push(commentsMin) }

    // v1.13.479：地图侧只认坐标+名称+分类，多余列纯浪费带宽（480 扩到 12 列，见函数头注释）
    const selectCols = light
      ? 'id, name, store_code, store_category, city, district, trade_area, address, latitude, longitude, stars, comments'
      : '*'

    // v1.13.480：排序白名单。⛔ 绝不把 req.query.sortBy 直接拼进 SQL（注入面）。
    //   growth = 近 6 月评论增量（当期 − 2026-06 期）；空值用 `expr IS NULL` 抬到最后 ——
    //   SQLite 没有 NULLS LAST，靠 `IS NULL` 得到 0/1 再升序即可，两种方向都对。
    const SORTABLE = {
      comments: 'comments',
      comments_202606: 'comments_202606',
      stars: 'stars',
      open_time: 'open_time',
      area_wan: 'area_wan',
      growth: '(comments - comments_202606)',
    }
    const sortExpr = SORTABLE[req.query.sortBy] || null
    const sortDir = req.query.sortOrder === 'asc' ? 'ASC' : 'DESC'
    // 🔴🔴 v1.13.480：`created_at DESC` 只有这一级是**不稳定**的 ——
    //   替换式导入会让 19,958 行在同一秒里插入（同一事务，datetime('now') 相同到秒），
    //   于是 ORDER BY created_at DESC 在它们之间没有任何序，SQLite 每次执行可以给出不同顺序，
    //   翻页时同一行可能在两页都出现、也有行一次都不出现。必须补 `id DESC` 做唯一兜底。
    const orderBy = sortExpr
      ? `${sortExpr} IS NULL, ${sortExpr} ${sortDir}, id DESC`
      : 'created_at DESC, id DESC'

    // 无page参数 = 全量返回（兼容地图等）
    if (isNaN(page)) {
      const shoppingCenters = db.prepare(`SELECT ${selectCols} FROM shopping_centers ${where} ORDER BY ${orderBy}`).all(...params)
      return res.json({ shoppingCenters })
    }

    // 分页模式
    const countRow = db.prepare(`SELECT COUNT(*) as total FROM shopping_centers ${where}`).get(...params)
    const total = countRow.total
    const offset = (page - 1) * pageSize
    const data = db.prepare(`SELECT ${selectCols} FROM shopping_centers ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, pageSize, offset)

    // 筛选选项
    const allCity = db.prepare(`SELECT DISTINCT city FROM shopping_centers WHERE city != '' ORDER BY city`).all().map(r => r.city)
    // v1.13.480：区县按当前城市收窄 —— 359 城下全站 DISTINCT district 有 2,000+ 个，下拉没法用
    const allDistrict = city
      ? db.prepare(`SELECT DISTINCT district FROM shopping_centers WHERE district != '' AND city = ? ORDER BY district`).all(city).map(r => r.district)
      : db.prepare(`SELECT DISTINCT district FROM shopping_centers WHERE district != '' ORDER BY district`).all().map(r => r.district)
    const allCategory = db.prepare(`SELECT DISTINCT store_category FROM shopping_centers WHERE store_category != '' ORDER BY store_category`).all().map(r => r.store_category)
    // 🔴 v1.13.479：trade_area 有 8,000+ 个唯一值 ⇒ ⛔ 全量返回会把下拉撑爆。
    //   取「当前城市下」或「全站」出现频次最高的 300 个；带 city 时不限 300 但受城市约束已很小。
    const allTradeArea = city
      ? db.prepare(`SELECT trade_area, COUNT(*) c FROM shopping_centers WHERE trade_area != '' AND city = ? GROUP BY trade_area ORDER BY c DESC, trade_area`).all(city).map(r => r.trade_area)
      : db.prepare(`SELECT trade_area, COUNT(*) c FROM shopping_centers WHERE trade_area != '' GROUP BY trade_area ORDER BY c DESC, trade_area LIMIT 300`).all().map(r => r.trade_area)

    res.json({ success: true, data, total, page, pageSize, sortBy: sortExpr ? req.query.sortBy : '', sortOrder: sortExpr ? sortDir.toLowerCase() : '', filterOptions: { city: allCity, district: allDistrict, category: allCategory, tradeArea: allTradeArea } })
  } catch (error) {
    console.error('获取购物中心列表错误:', error)
    res.status(500).json({ message: '获取数据失败' })
  }
})

// 导出（仅管理员）
// 🔴 v1.13.479：必须排在 GET /:id **之前**。否则 'export' 会被当成 id：
//   SELECT * FROM shopping_centers WHERE id='export' ⇒ 空 ⇒ 404「购物中心不存在」，
//   导出按钮点了没反应（本批实测确认过，原顺序在 /:id 之后）。
router.get('/export', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可导出购物中心' })
    }

    const db = getDb()
    const shoppingCenters = db.prepare('SELECT * FROM shopping_centers ORDER BY created_at DESC, id DESC').all()

    res.json({ success: true, data: shoppingCenters })
  } catch (error) {
    console.error('导出错误:', error)
    res.status(500).json({ message: '导出失败' })
  }
})

// 获取单个购物中心
router.get('/:id', authenticate, (req, res) => {
  try {
    const db = getDb()
    const shoppingCenter = db.prepare('SELECT * FROM shopping_centers WHERE id = ?').get(req.params.id)

    if (!shoppingCenter) {
      return res.status(404).json({ message: '购物中心不存在' })
    }

    res.json({ shoppingCenter })
  } catch (error) {
    console.error('获取购物中心详情错误:', error)
    res.status(500).json({ message: '获取数据失败' })
  }
})

// 创建购物中心（仅管理员）
router.post('/', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可添加购物中心' })
    }

    const {
      store_code, name, store_category,
      city, district, trade_area, address,
      rank_info, comments, stars,
      comments_202606, comments_202512, comments_202506,
      open_time, area_wan, floor,
      latitude, longitude, status, icon_color
    } = req.body

    if (!name || latitude === undefined || longitude === undefined) {
      return res.status(400).json({ message: '名称和坐标不能为空' })
    }

    const db = getDb()
    const result = db.prepare(`
      INSERT INTO shopping_centers (
        user_id, store_code, name, store_category,
        city, district, trade_area, address,
        rank_info, comments, comments_202606, comments_202512, comments_202506,
        open_time, area_wan, floor, stars,
        latitude, longitude, status, icon_color,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      req.user.id,
      store_code || '', name, store_category || '',
      city || '', district || '', trade_area || '', address || '',
      rank_info || '',
      comments !== undefined ? parseInt(comments) || 0 : 0,
      comments_202606 !== undefined && comments_202606 !== '' ? parseInt(comments_202606) : null,
      comments_202512 !== undefined && comments_202512 !== '' ? parseInt(comments_202512) : null,
      comments_202506 !== undefined && comments_202506 !== '' ? parseInt(comments_202506) : null,
      open_time || '',
      area_wan !== undefined && area_wan !== '' ? parseFloat(area_wan) : null,
      floor || '',
      stars !== undefined ? parseFloat(stars) || 0 : 0,
      latitude, longitude, status || '正常', icon_color || '#67c23a'
    )

    const shoppingCenter = db.prepare('SELECT * FROM shopping_centers WHERE id = ?').get(result.lastInsertRowid)

    res.status(201).json({
      success: true,
      message: '添加成功',
      shoppingCenter
    })
  } catch (error) {
    console.error('创建购物中心错误:', error)
    res.status(500).json({ message: '添加失败' })
  }
})

// 更新购物中心（仅管理员）
router.put('/:id', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可编辑购物中心' })
    }

    const {
      store_code, name, store_category,
      city, district, trade_area, address,
      rank_info, comments, stars,
      comments_202606, comments_202512, comments_202506,
      open_time, area_wan, floor,
      latitude, longitude, status, icon_color
    } = req.body

    const db = getDb()

    const existing = db.prepare('SELECT * FROM shopping_centers WHERE id = ?').get(req.params.id)
    if (!existing) {
      return res.status(404).json({ success: false, message: '购物中心不存在' })
    }

    // v1.13.479：7 个新字段用 `!== undefined` 判断（⛔ 不能用 `??`，否则无法把字段清空成 null）
    db.prepare(`
      UPDATE shopping_centers SET
        store_code = ?, name = ?, store_category = ?,
        city = ?, district = ?, trade_area = ?, address = ?,
        rank_info = ?, comments = ?,
        comments_202606 = ?, comments_202512 = ?, comments_202506 = ?,
        open_time = ?, area_wan = ?, floor = ?, stars = ?,
        latitude = ?, longitude = ?, status = ?, icon_color = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      store_code ?? existing.store_code,
      name ?? existing.name,
      store_category ?? existing.store_category,
      city ?? existing.city,
      district ?? existing.district,
      trade_area !== undefined ? (trade_area || '') : (existing.trade_area || ''),
      address ?? existing.address,
      rank_info ?? existing.rank_info,
      comments !== undefined ? parseInt(comments) || 0 : existing.comments,
      comments_202606 !== undefined ? (comments_202606 === '' || comments_202606 === null ? null : parseInt(comments_202606)) : existing.comments_202606,
      comments_202512 !== undefined ? (comments_202512 === '' || comments_202512 === null ? null : parseInt(comments_202512)) : existing.comments_202512,
      comments_202506 !== undefined ? (comments_202506 === '' || comments_202506 === null ? null : parseInt(comments_202506)) : existing.comments_202506,
      open_time !== undefined ? (open_time || '') : (existing.open_time || ''),
      area_wan !== undefined ? (area_wan === '' || area_wan === null ? null : parseFloat(area_wan)) : existing.area_wan,
      floor !== undefined ? (floor || '') : (existing.floor || ''),
      stars !== undefined ? parseFloat(stars) || 0 : existing.stars,
      latitude ?? existing.latitude,
      longitude ?? existing.longitude,
      status ?? existing.status,
      icon_color ?? existing.icon_color,
      req.params.id
    )

    const shoppingCenter = db.prepare('SELECT * FROM shopping_centers WHERE id = ?').get(req.params.id)

    res.json({
      success: true,
      message: '更新成功',
      shoppingCenter
    })
  } catch (error) {
    console.error('更新购物中心错误:', error)
    res.status(500).json({ message: '更新失败' })
  }
})

// 清空所有（仅管理员）
// 🔴 v1.13.479：必须排在 DELETE /:id **之前**。否则 'clear-all' 会命中 :id 分支
//   （DELETE WHERE id='clear-all' ⇒ changes=0）—— 前端「全清除」按钮点了永远报「购物中心不存在」。
//   ⚠️ 这是不可逆操作，前端二次确认是无辜的；后端这里只做权限与计数。
router.delete('/clear-all', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可清空购物中心' })
    }
    const db = getDb()
    const result = db.prepare('DELETE FROM shopping_centers').run()
    res.json({ success: true, message: `已清空 ${result.changes} 条购物中心数据`, count: result.changes })
  } catch (error) {
    console.error('清空购物中心错误:', error)
    res.status(500).json({ message: '清空失败' })
  }
})

// 删除购物中心（仅管理员）
router.delete('/:id', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可删除购物中心' })
    }

    const db = getDb()

    const existing = db.prepare('SELECT * FROM shopping_centers WHERE id = ?').get(req.params.id)
    if (!existing) {
      return res.status(404).json({ success: false, message: '购物中心不存在' })
    }

    db.prepare('DELETE FROM shopping_centers WHERE id = ?').run(req.params.id)

    res.json({ success: true, message: '删除成功' })
  } catch (error) {
    console.error('删除购物中心错误:', error)
    res.status(500).json({ message: '删除失败' })
  }
})

// 批量删除（仅管理员）
router.post('/batch-delete', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可批量删除购物中心' })
    }

    const { ids } = req.body
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, message: '请提供要删除的ID列表' })
    }

    const db = getDb()
    const placeholders = ids.map(() => '?').join(',')
    db.prepare(`DELETE FROM shopping_centers WHERE id IN (${placeholders})`).run(...ids)

    res.json({ success: true, message: '批量删除成功', count: ids.length })
  } catch (error) {
    console.error('批量删除购物中心错误:', error)
    res.status(500).json({ message: '批量删除失败' })
  }
})

/**
 * CSV 导入 / 替换的共用实现（v1.13.479）
 * replace=false → 追加（原 /import 语义不变）
 * replace=true  → 🚨 全表替换：备份 → DELETE 全表 → 批量 INSERT
 *
 * 🔴 备份表放在**同一个事务里**：替换失败整体回滚时，备份表也随之消失（旧数据本就还在），
 *    不会留下「备份 = 旧数据、表 = 空」这种半截状态。成功则与数据一起落盘（只 export 一次）。
 * 🔴 全表 import 一次性落盘：19,958 行若逐行 saveDatabase() 会写 19,958 次全库（177MB/次），
 *    必须靠 beginTx/commitTx 压成 1 次。
 */
function handleCsvImport(req, res, replace) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: replace ? '仅管理员可替换购物中心数据' : '仅管理员可导入购物中心' })
  }
  if (!req.file) {
    return res.status(400).json({ message: '请上传文件' })
  }

  const filePath = req.file.path
  const cleanup = () => { try { fs.unlinkSync(filePath) } catch (e) { /* 已删除或不存在 */ } }

  let fileContent
  try {
    fileContent = readCsvText(filePath)
  } catch (error) {
    console.error('读取 CSV 失败:', error)
    cleanup()
    return res.status(400).json({ message: '文件读取失败，请确认是 CSV 文本文件' })
  }

  Papa.parse(fileContent, {
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      try {
        const db = getDb()
        const rows = []
        const skipped = []
        for (const row of results.data) {
          const parsed = parseCenterRow(row)
          if (!parsed.ok) { skipped.push(parsed); continue }
          rows.push(parsed.value)
        }

        if (rows.length === 0) {
          cleanup()
          return res.status(400).json({
            success: false,
            message: '没有可导入的有效行（每行必须有 name 与中国境内经纬度）',
            skipped: skipped.length,
            skippedSamples: skipped.slice(0, 10),
          })
        }

        const warnings = []
        const unnormalized = rows.filter(r => r.city && !cityLooksNormalized(r.city)).length
        if (unnormalized > 0) {
          warnings.push(`${unnormalized} 行城市未带行政区后缀（如「广州」），建议先跑 clean_shopping_centers 脚本归一，否则与「广州市」并存`)
        }

        let beforeCount = 0
        let backupTable = null

        db.beginTx()
        try {
          if (replace) {
            beforeCount = db.prepare('SELECT COUNT(*) as c FROM shopping_centers').get().c
            db.exec('DROP TABLE IF EXISTS shopping_centers_bak_prev')
            db.exec('CREATE TABLE shopping_centers_bak_prev AS SELECT * FROM shopping_centers')
            backupTable = 'shopping_centers_bak_prev'
            db.prepare('DELETE FROM shopping_centers').run()
          }
          for (const v of rows) {
            insertCenter(db, req.user.id, v, '正常', '#67c23a')
          }
          db.commitTx()
        } catch (txError) {
          try { db.rollbackTx() } catch (e) { /* 已回滚 */ }
          throw txError
        }

        cleanup()
        res.json({
          success: true,
          message: replace
            ? `已替换：删除 ${beforeCount} 条，导入 ${rows.length} 条`
            : `成功导入 ${rows.length} 条数据`,
          count: rows.length,
          replaced: replace ? beforeCount : undefined,
          skipped: skipped.length,
          skippedSamples: skipped.slice(0, 10),
          warnings,
          backupTable,
        })
      } catch (error) {
        console.error(replace ? '替换购物中心数据错误:' : '导入购物中心错误:', error)
        cleanup()
        res.status(500).json({ message: replace ? '替换失败，已回滚' : '导入失败，已回滚' })
      }
    },
    error: (error) => {
      console.error('CSV 解析错误:', error)
      cleanup()
      res.status(400).json({ message: 'CSV 解析失败' })
    },
  })
}

// 导入（仅管理员）—— 追加，不清空
router.post('/import', authenticate, upload.single('file'), (req, res) => handleCsvImport(req, res, false))

// 替换式导入（仅管理员）—— v1.13.479
// 🚨 会删掉全表再写入。旧数据自动留在同库备份表 shopping_centers_bak_prev，
//    恢复：INSERT INTO shopping_centers (user_id, store_code, name, ...) SELECT ... FROM shopping_centers_bak_prev;
//    （⛔ 不要带 id 列，让自增重新分配，避免主键冲突）
router.post('/import-replace', authenticate, upload.single('file'), (req, res) => handleCsvImport(req, res, true))

// ⚠️ GET /export 已上移到 GET /:id 之前（见文件上部注释），⛔ 不要在这里再加回来

export default router
