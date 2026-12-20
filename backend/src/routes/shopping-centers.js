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
  // v1.13.497：202612 期新增「购物中心品牌」（万达广场 / 吾悦广场 / 华润万象系…）。
  // ⚠️ 这是**购物中心自身的品牌**，不是mall_tenants里的商户品牌，⛔ 不要混用。
  brand: ['brand', '品牌'],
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

// v1.13.481：写库前的数值兜底 —— undefined / null / '' 一律 null（⛔ 不要让 NaN 流进 sql.js）
function numOrNull(v) {
  if (v === undefined || v === null || v === '') return null
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : null
}

// v1.13.484：查询侧数值阈值（增量 / 面积）。
// 🔴 与 starsMin / commentsMin 的写法必须分开：那两个用 `> 0` 判断「有没有传」，
//   而增量可以是负数（用户要看「近半年掉了多少」⇒ 阈值 -200），`> 0` 会把负数阈值当成
//   「没传」，筛选静默失效。这里只认「空 / 非数字 = 不筛」，负数是合法阈值。
function thresholdOrNull(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// v1.13.485：城市 / 区县「输入值正好等于库内某个真实取值 ⇒ 精确匹配，否则才模糊匹配」。
// 🔴 为什么不能只留 LIKE（484 的做法）：中文行政区名互为子串的情况不少 ——
//   输「兴安」会同时命中**兴安盟**和**大兴安岭地区**，输「新区」会命中**浦东新区**和**新区**
//   （黑龙江鹤岗市真有「新区」这个区）。用户打全名就是想看那一个，不该被别的城市稀释。
// ⚠️ 但也不能改成一律 `=`：359 城 / 2,000+ 区县没法下拉查找，用户只会打「上海」「闵行」，
//   一律等值 ⇒ 恒 0 条（这正是 484 把 `=` 改 LIKE 的原因）。两者必须**按输入值自身判断**。
// 判据来源是库本身（`SELECT 1 ... = ? LIMIT 1`），⛔ 不要拿用户输入去猜「像不像全名」
//   （`endswith('市')` 这类启发式在「吉林市/吉林」「xx地区」上必错，479 已踩过一次）。
// 返回 { sql, param, exact }，供 WHERE 与 filterOptions 的收窄子句**共用同一份判据**。
function textFilterClause(db, col, value) {
  const exists = !!db.prepare(`SELECT 1 FROM shopping_centers WHERE ${col} = ? LIMIT 1`).get(value)
  return exists
    ? { sql: `${col} = ?`, param: value, exact: true }
    : { sql: `${col} LIKE ?`, param: `%${value}%`, exact: false }
}

// 城市是否已带行政区后缀（用于警告「疑似未归一」，不阻塞导入）
const CITY_SUFFIX = ['市', '州', '地区', '盟', '县', '林区']
function cityLooksNormalized(city) {
  return CITY_SUFFIX.some(s => city.endsWith(s))
}

// 🔴 v1.13.481：202612 期源数据把「没有值」写成「暂无」（floor 782 行 / open_time 393 行）。
//   直接入库 ⇒ 前端显示「暂无」而不是约定的「-」，open_time 排序还会把中文串混进日期里。
//   导入时统一折成空串（清洗脚本 clean_shopping_centers_202612.py 同口径）。
const NO_VALUE_TOKENS = new Set(['暂无', '-', '--', '无', '未知'])
function normText(v) {
  const s = (v || '').trim()
  return NO_VALUE_TOKENS.has(s) ? '' : s
}

// open_time 源格式 2016/9/16 → 2016-09-16。
// ⛔ 不转的后果：字符串排序把「2016/9」排在「2016/10」之后，前端「开业」列一点就乱序。
// 🔴🔴 v1.13.482：**非日期文本一律折成空串**。202612 期有 141 行是「开业4年 / 开业12年」
//   这类「大概多久」的表述（不是日期，也不是「暂无」），旧实现 `: s` 原样入库 ⇒
//   ①「开业」列显示「开业4年」，与「-」的空值约定不一致；
//   ②按开业时间排序时这些中文串混在日期串尾部（'开' > '2'，全挤到最后但顺序无意义）；
//   ③无法从「开业4年」反推真实开业日 ⇒ 保留它只会制造「有数据」的假象。
//   前端 el-date-picker 只能产 YYYY-MM-DD，故此处只认严格日期。
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/
function isValidYmd(y, mo, d) {
  const year = Number(y), month = Number(mo), day = Number(d)
  if (month < 1 || month > 12 || day < 1) return false
  // 该月天数（含闰年 2 月）：⛔ 不用 new Date()，避免本地时区把 2016-02-31 滚成 03-02
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]
}
function normOpenTime(v) {
  const s = normText(v)
  if (!s) return ''
  const m = s.replace(/[./]/g, '-').match(DATE_RE)
  if (!m || !isValidYmd(m[1], m[2], m[3])) return ''
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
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
      trade_area: normText(pickField(row, 'trade_area')),
      address: normText(pickField(row, 'address')),
      rank_info: normText(pickField(row, 'rank_info')),
      brand: normText(pickField(row, 'brand')),
      comments: toIntOrNull(pickField(row, 'comments')) ?? 0,
      comments_202606: toIntOrNull(pickField(row, 'comments_202606')),
      comments_202512: toIntOrNull(pickField(row, 'comments_202512')),
      comments_202506: toIntOrNull(pickField(row, 'comments_202506')),
      open_time: normOpenTime(pickField(row, 'open_time')),
      area_wan: toNum(pickField(row, 'area_wan')),
      floor: normText(pickField(row, 'floor')),
      stars: toNum(pickField(row, 'stars')) ?? 0,
      latitude,
      longitude,
    },
  }
}

const INSERT_COLUMNS = `user_id, store_code, name, store_category,
  city, district, trade_area, address, rank_info, brand,
  comments, comments_202606, comments_202512, comments_202506,
  open_time, area_wan, floor, stars, latitude, longitude,
  status, icon_color, created_at, updated_at`

const INSERT_PLACEHOLDERS = `?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now')`

function insertCenter(db, userId, v, status, iconColor) {
  return db.prepare(`INSERT INTO shopping_centers (${INSERT_COLUMNS}) VALUES (${INSERT_PLACEHOLDERS})`).run(
    userId, v.store_code, v.name, v.store_category,
    v.city, v.district, v.trade_area, v.address, v.rank_info, v.brand,
    v.comments, v.comments_202606, v.comments_202512, v.comments_202506,
    v.open_time, v.area_wan, v.floor, v.stars, v.latitude, v.longitude,
    status, iconColor
  )
}

// 获取所有购物中心
// 支持分页: ?page=1&pageSize=20&keyword=&city=&district=&category=&tradeArea=
// 无page参数时返回全量（兼容地图）
// ?fields=light → 只返回地图/列表用得到的 17 列（v1.13.484：全量 9.17MB，轻量 ~5.6MB / gzip ~1.25MB）
//   ⚠️ 为什么留着 address/store_code/trade_area：前端 `filteredList`（表格筛选 → 地图 visibleIds
//   联动）的判据与后端 `WHERE` 完全等价（keyword 走 name/address/store_code 三者 LIKE，
//   商圈走 trade_area 等值）。少一列就会「表格筛出 20 条、地图还亮 300 个点」，
//   比多传几百 KB 更糟。
//   ⚠️ 🔴🔴 v1.13.481 又补回 icon_color / rank_info：这两个是**渲染依赖**（打点颜色 + popup 榜单），
//   480 砍掉后图标静默变橙、榜单空白 —— 「用不到就不传」这条原则只对纯展示列成立。
//   ⚠️ v1.13.484 再补 area_wan / comments_202606 / comments_202512：新增的「近6月增量 /
//   近1年增量 / 面积」三个筛选与地图 popup 都要用，缺了就是「表格筛出 N 条、地图全亮」。
router.get('/', authenticate, (req, res) => {
  try {
    const db = getDb()
    const page = parseInt(req.query.page)
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize) || 20))
    const keyword = (req.query.keyword || '').trim()
    // 🔴 v1.13.484：城市 / 区县改「可手动输入」⇒ 库里存的是「上海市」「闵行区」，
    //   用户只打「上海」「闵行」也必须命中，故两者从 `=` 改 `LIKE %v%`。
    // v1.13.485：再补「输入值恰好等于库内取值 ⇒ 走精确」—— 判据见 textFilterClause()。
    //   ⚠️ 前端 filteredList 同步（store 里存在同值 ⇒ 精确），两边判据保持逐条等价。
    const city = (req.query.city || '').trim()
    const district = (req.query.district || '').trim()
    const category = req.query.category || ''
    const tradeArea = req.query.tradeArea || ''
    const starsMin = req.query.starsMin ? parseFloat(req.query.starsMin) : 0
    const commentsMin = req.query.commentsMin ? parseInt(req.query.commentsMin) : 0
    // v1.13.484：三档新筛（≥ 语义）。增量可为负 ⇒ 走 thresholdOrNull，⛔ 不要用 `> 0` 判空
    const growthMin = thresholdOrNull(req.query.growthMin)          // 近 6 月增量（当期 − 2026-06）
    const growthYearMin = thresholdOrNull(req.query.growthYearMin)  // 近 1 年增量（当期 − 2025-12）
    const areaMin = thresholdOrNull(req.query.areaMin)              // 面积（万㎡）
    const light = req.query.fields === 'light'

    // 🔴 v1.13.485：城市 / 区县改成「恰好等于库内取值 ⇒ 精确，否则包含」。
    //   判定只做一次，WHERE 与下面 district / tradeArea 的收窄子句共用同一个 clause，
    //   ⛔ 不要在两处各写一遍 LIKE（一处改精确、一处仍 LIKE ⇒ 下拉列出别的城市的区县）。
    const cityClause = city ? textFilterClause(db, 'city', city) : null
    const districtClause = district ? textFilterClause(db, 'district', district) : null

    let where = 'WHERE 1=1'
    const params = []
    if (keyword) { where += ' AND (name LIKE ? OR address LIKE ? OR store_code LIKE ?)'; const kw = `%${keyword}%`; params.push(kw, kw, kw) }
    if (cityClause) { where += ` AND ${cityClause.sql}`; params.push(cityClause.param) }
    if (districtClause) { where += ` AND ${districtClause.sql}`; params.push(districtClause.param) }
    if (category) { where += ' AND store_category = ?'; params.push(category) }
    if (tradeArea) { where += ' AND trade_area = ?'; params.push(tradeArea) }
    if (starsMin > 0) { where += ' AND (stars IS NOT NULL AND stars >= ?)'; params.push(starsMin) }
    if (commentsMin > 0) { where += ' AND (comments IS NOT NULL AND comments >= ?)'; params.push(commentsMin) }
    // 🔴 增量判据必须显式带 `IS NOT NULL`：任一期缺值 ⇒ `comments - x` 是 NULL ⇒ 比较恒 false。
    //   「没数据」绝不等于「增量 0」，三级筛选里都要靠这条把无趋势行排除（⛔ 用 COALESCE 补 0）。
    if (growthMin !== null) { where += ' AND (comments IS NOT NULL AND comments_202606 IS NOT NULL AND (comments - comments_202606) >= ?)'; params.push(growthMin) }
    if (growthYearMin !== null) { where += ' AND (comments IS NOT NULL AND comments_202512 IS NOT NULL AND (comments - comments_202512) >= ?)'; params.push(growthYearMin) }
    if (areaMin !== null) { where += ' AND (area_wan IS NOT NULL AND area_wan >= ?)'; params.push(areaMin) }

    // v1.13.479：地图侧只认坐标+名称+分类，多余列纯浪费带宽（480 扩到 12 列，见函数头注释）
    // 🔴🔴 v1.13.481：必须补回 **icon_color / rank_info** —— 480 砍掉后地图打点
    //   读不到 `store.icon_color`，全部回落到 MapView 的兜底色 #e6a23c（橙），
    //   而库里每一行都是 #67c23a（绿）⇒ 上线后「购物中心图标集体变橙」的静默回归；
    //   popup 里的「榜单」同理变成空白。这两列是**渲染依赖**，不是可选装饰。
    // ⚠️ v1.13.489 补 open_time / floor：地图 popup 要在「地址」下方按条件显示这两列，
    //   缺了就是「表格有值、popup 永远不显示」的静默回归（同 481 icon_color/rank_info 的坑）。
    // ⚠️ v1.13.497：brand 曾刻意不进 light（那时列表/地图都不展示它）。
    // 🔴 v1.13.498：地图要按 brand 选品牌 logo ⇒ 它已是**渲染依赖列**，必须进 light
    //   （同 481 icon_color/rank_info 的坑：缺列 ⇒ 1,160 家品牌商场静默回落到通用图标）。
    //   列表「不显示 brand」由表格列白名单保证，⛔ 不要靠砍接口字段实现。
    const selectCols = light
      ? 'id, name, store_code, store_category, city, district, trade_area, address, latitude, longitude, stars, comments, icon_color, rank_info, area_wan, comments_202606, comments_202512, open_time, floor, brand'
      : '*'

    // v1.13.480：排序白名单。⛔ 绝不把 req.query.sortBy 直接拼进 SQL（注入面）。
    //   growth = 近 6 月评论增量（当期 − 2026-06 期）；growth1y = 近 1 年增量（当期 − 2025-12 期）；
    //   空值用 `expr IS NULL` 抬到最后 —— SQLite 没有 NULLS LAST，靠 `IS NULL` 得到 0/1 再升序即可。
    const SORTABLE = {
      comments: 'comments',
      comments_202606: 'comments_202606',
      stars: 'stars',
      open_time: 'open_time',
      area_wan: 'area_wan',
      growth: '(comments - comments_202606)',
      growth1y: '(comments - comments_202512)',
    }
    const sortExpr = SORTABLE[req.query.sortBy] || null
    const sortDir = req.query.sortOrder === 'asc' ? 'ASC' : 'DESC'
    // 🔴 v1.13.481：文本列的「空」是**空串**不是 NULL（导入时 open_time 缺值写的是 ''），
    //   所以 `expr IS NULL` 对它们恒为 0 ⇒ 升序时空串排在**第一屏**，用户点「开业」看到一屏空白。
    //   统一用 NULLIF(expr,'') 把空串折成 NULL，再走同一套「空值末位」。
    const sortNullExpr = req.query.sortBy === 'open_time' ? `NULLIF(${sortExpr},'')` : sortExpr
    // 🔴🔴 v1.13.480：`created_at DESC` 只有这一级是**不稳定**的 ——
    //   替换式导入会让 19,958 行在同一秒里插入（同一事务，datetime('now') 相同到秒），
    //   于是 ORDER BY created_at DESC 在它们之间没有任何序，SQLite 每次执行可以给出不同顺序，
    //   翻页时同一行可能在两页都出现、也有行一次都不出现。必须补 `id DESC` 做唯一兜底。
    const orderBy = sortExpr
      ? `${sortNullExpr} IS NULL, ${sortNullExpr} ${sortDir}, id DESC`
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
    // v1.13.485：城市子句与 WHERE 用同一份（精确 or 包含），否则「上海」筛出的结果与区县列表对不上
    const allDistrict = cityClause
      ? db.prepare(`SELECT DISTINCT district FROM shopping_centers WHERE district != '' AND ${cityClause.sql} ORDER BY district`).all(cityClause.param).map(r => r.district)
      : db.prepare(`SELECT DISTINCT district FROM shopping_centers WHERE district != '' ORDER BY district`).all().map(r => r.district)
    const allCategory = db.prepare(`SELECT DISTINCT store_category FROM shopping_centers WHERE store_category != '' ORDER BY store_category`).all().map(r => r.store_category)
    // 🔴 v1.13.479：trade_area 有 8,000+ 个唯一值 ⇒ ⛔ 全量返回会把下拉撑爆。
    //   取「当前城市/区县下」或「全站」出现频次最高的 300 个；带 city 时不限 300 但受城市约束已很小。
    // 🔴🔴 v1.13.484：**必须同时受区县约束**。旧实现只按城市收窄 ⇒
    //   「上海市 + 闵行区」时「按商圈」列出的是**全上海**的商圈（用户反馈 1.3），
    //   选一个浦东的商圈 ⇒ 与区县打架 ⇒ 恒 0 条。
    const taWhere = ["trade_area != ''"]
    const taParams = []
    if (cityClause) { taWhere.push(cityClause.sql); taParams.push(cityClause.param) }
    if (districtClause) { taWhere.push(districtClause.sql); taParams.push(districtClause.param) }
    const taLimit = (city || district) ? '' : 'LIMIT 300'
    const allTradeArea = db
      .prepare(`SELECT trade_area, COUNT(*) c FROM shopping_centers WHERE ${taWhere.join(' AND ')} GROUP BY trade_area ORDER BY c DESC, trade_area ${taLimit}`)
      .all(...taParams).map(r => r.trade_area)

    // v1.13.485：matchMode 回传给前端做「包含匹配」提示 ——
    //   用户以为打全名就是精确筛，实际可能连带匹配到别的城市（如「兴安」⇒ 兴安盟 + 大兴安岭地区），
    //   界面必须能说明「这次是按包含匹配的」，否则他只会觉得数据不准。
    res.json({ success: true, data, total, page, pageSize, sortBy: sortExpr ? req.query.sortBy : '', sortOrder: sortExpr ? sortDir.toLowerCase() : '', matchMode: { city: cityClause ? (cityClause.exact ? 'exact' : 'fuzzy') : '', district: districtClause ? (districtClause.exact ? 'exact' : 'fuzzy') : '' }, filterOptions: { city: allCity, district: allDistrict, category: allCategory, tradeArea: allTradeArea } })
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
      rank_info, brand, comments, stars,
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
        rank_info, brand, comments, comments_202606, comments_202512, comments_202506,
        open_time, area_wan, floor, stars,
        latitude, longitude, status, icon_color,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).run(
      req.user.id,
      store_code || '', name, store_category || '',
      city || '', district || '', trade_area || '', address || '',
      rank_info || '', normText(brand),
      comments !== undefined ? parseInt(comments) || 0 : 0,
      // 🔴 v1.13.481：前端「留空 = 无数据」传的是 **null**（el-input-number value-on-clear），
      //   只判 `!== ''` 会让 parseFloat(null) 得到 NaN 再绑给 sql.js。
      //   numOrNull 把 undefined / null / '' 一律折成 null。
      numOrNull(comments_202606),
      numOrNull(comments_202512),
      numOrNull(comments_202506),
      normOpenTime(open_time),
      numOrNull(area_wan),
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
      rank_info, brand, comments, stars,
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
        rank_info = ?, brand = ?, comments = ?,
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
      brand !== undefined ? normText(brand) : (existing.brand || ''),
      comments !== undefined ? parseInt(comments) || 0 : existing.comments,
      comments_202606 !== undefined ? (comments_202606 === '' || comments_202606 === null ? null : parseInt(comments_202606)) : existing.comments_202606,
      comments_202512 !== undefined ? (comments_202512 === '' || comments_202512 === null ? null : parseInt(comments_202512)) : existing.comments_202512,
      comments_202506 !== undefined ? (comments_202506 === '' || comments_202506 === null ? null : parseInt(comments_202506)) : existing.comments_202506,
      open_time !== undefined ? normOpenTime(open_time) : (existing.open_time || ''),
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

// 修复历史脏的 open_time（仅管理员，幂等）
// 🔴 v1.13.482：导入侧已把「开业N年」折成空串，但 202612 期是**先入库后修规则**，
//   库里还留着 141 行旧值。sql.js 的库是进程内存 + 定时落盘，直接改磁盘要停 pm2，
//   所以用一条接口在进程内改：按 id 逐行 UPDATE，走同一套 normOpenTime 判据，
//   保证「接口改的」与「导入改的」永远同口径（⛔ 不要在 SQL 里另写一个 GLOB 规则）。
router.post('/normalize-open-time', authenticate, (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ success: false, message: '仅管理员可修复开业时间' })
    }

    const db = getDb()
    const rows = db.prepare("SELECT id, open_time FROM shopping_centers WHERE TRIM(COALESCE(open_time,'')) <> ''").all()
    const dirty = rows.filter(r => normOpenTime(r.open_time) !== r.open_time)
    if (dirty.length === 0) {
      return res.json({ success: true, message: '无需修复', scanned: rows.length, updated: 0, samples: [] })
    }

    const samples = dirty.slice(0, 10).map(r => r.open_time)
    db.beginTx()
    try {
      const stmt = db.prepare("UPDATE shopping_centers SET open_time = '', updated_at = datetime('now') WHERE id = ?")
      for (const r of dirty) stmt.run(r.id)
      db.commitTx()
    } catch (e) {
      try { db.rollbackTx() } catch (_) { /* 已回滚 */ }
      throw e
    }

    res.json({ success: true, message: `已修复 ${dirty.length} 条`, scanned: rows.length, updated: dirty.length, samples })
  } catch (error) {
    console.error('修复开业时间错误:', error)
    res.status(500).json({ success: false, message: '修复失败' })
  }
})

/**
 * v1.13.497：按 store_code 回填「购物中心品牌」（一次性维护接口，幂等）
 *
 * 🔴 为什么要单独接口，而不是再跑一次 import-replace：
 *   202612 期 19,958 行是清洗后导入的（城市归一 / 剔除 1 条南极坐标），
 *   新 CSV 只是**多了 brand 列**，整体重导会把归一结果冲掉、还会换掉全部主键。
 *   这里只做「匹配到的行 UPDATE brand」，其余字段一行不动。
 * 🔴 store_code（点评商场 ID）是唯一可靠键：商场改名不影响，见 12-11 关联核对报告。
 *   ⛔ 不要按名称匹配（526 家里 42 家名称不一致、20 家连 LIKE 都查不到）。
 * ⚠️ 写入必须在**进程内**走 sql.js：磁盘库是 sql.js 定时 export 的镜像，直接改盘会被覆盖。
 */
router.post('/backfill-brand', authenticate, upload.single('file'), (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: '仅管理员可回填购物中心品牌' })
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
    console.error('读取品牌 CSV 失败:', error)
    cleanup()
    return res.status(400).json({ message: '文件读取失败，请确认是 CSV 文本文件' })
  }

  Papa.parse(fileContent, {
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      try {
        // CSV 的 id ⇔ 库内 store_code。空 brand 不进 map：⛔ 不能把已有品牌清成空。
        const brands = new Map()
        for (const row of results.data) {
          const code = pickField(row, 'store_code')
          const brand = normText(pickField(row, 'brand'))
          if (code && brand && !brands.has(code)) brands.set(code, brand)
        }
        if (brands.size === 0) {
          cleanup()
          return res.status(400).json({ success: false, message: 'CSV 中没有可回填的 brand 值（表头需为 id/brand 或 store_code/品牌）' })
        }

        const db = getDb()
        const exists = db.prepare('SELECT 1 FROM shopping_centers WHERE store_code = ? LIMIT 1')
        const matched = []
        const missing = []
        for (const [code, brand] of brands) {
          if (exists.get(code)) matched.push([brand, code])
          else missing.push(code)
        }

        db.beginTx()
        try {
          const stmt = db.prepare("UPDATE shopping_centers SET brand = ?, updated_at = datetime('now') WHERE store_code = ?")
          for (const [brand, code] of matched) stmt.run(brand, code)
          db.commitTx()
        } catch (txError) {
          try { db.rollbackTx() } catch (e) { /* 已回滚 */ }
          throw txError
        }

        cleanup()
        res.json({
          success: true,
          message: `品牌回填完成：匹配 ${matched.length} 条，未匹配 ${missing.length} 条`,
          sourceRows: results.data.length,
          fileBrands: brands.size,
          matched: matched.length,
          missing: missing.length,
          missingSamples: missing.slice(0, 10),
        })
      } catch (error) {
        console.error('回填购物中心品牌错误:', error)
        cleanup()
        res.status(500).json({ success: false, message: '品牌回填失败，已回滚' })
      }
    },
    error: (error) => {
      console.error('品牌 CSV 解析错误:', error)
      cleanup()
      res.status(400).json({ message: 'CSV 解析失败' })
    },
  })
})

// 导入（仅管理员）—— 追加，不清空
router.post('/import', authenticate, upload.single('file'), (req, res) => handleCsvImport(req, res, false))

// 替换式导入（仅管理员）—— v1.13.479
// 🚨 会删掉全表再写入。旧数据自动留在同库备份表 shopping_centers_bak_prev，
//    恢复：INSERT INTO shopping_centers (user_id, store_code, name, ...) SELECT ... FROM shopping_centers_bak_prev;
//    （⛔ 不要带 id 列，让自增重新分配，避免主键冲突）
router.post('/import-replace', authenticate, upload.single('file'), (req, res) => handleCsvImport(req, res, true))

// ⚠️ GET /export 已上移到 GET /:id 之前（见文件上部注释），⛔ 不要在这里再加回来

export default router
