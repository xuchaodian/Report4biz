import express from 'express'
import * as turf from '@turf/turf'
import { aroundSearch } from '../utils/amapPoi.js'
import { PersistentCache } from '../utils/persistentCache.js'
import { DELIVERY_RATIO_MAP, DELIVERY_RATIO_FALLBACK } from '../utils/deliveryRatio.js'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { getGeoObject } from '../models/geoStore.js'
import { normalizeDistrictProps } from '../utils/districtProps.js'
import { readableUserIds, placeholders } from '../utils/visibleScope.js'
import { isVipActive, loadAiUser } from '../utils/aiQuota.js'
// v1.13.436：半径竞品计数 = 竞品映射口径的唯一实现（训练与推理同口径）
import { countNearby, fingerprintBrandScopes } from '../utils/forecastNearby.js'
import { excludeDistrictSql } from '../utils/purchaseScope.js'
// v1.13.491：可信度透明化 —— 朴素基线对照 + 样本构成（样本行 / 有样本门店 / 城市 / 最新年份）
import { summarizeBaseline, beatsBaseline } from '../utils/forecastBaseline.js'
import { sampleComposition } from '../utils/forecastStats.js'
// v1.13.493（I7）：投后回测纯函数（实际值聚合 / 目标店 / 指标 / 归因 / admin 收窄）
import {
  aggregateActuals, selectBacktestTargets, buildBacktestItem, computeMetrics,
  groupDeviations, topDeviations, toAdminBacktest, BACKTEST_HIT_THRESHOLD, BACKTEST_LIMIT_MAX
} from '../utils/forecastBacktest.js'
// v1.13.494（P2）：历史人口快照回放（联通画像月度 as-of + 1km 网格按入库年版本）
import {
  asOfMonthForYear, normalizeCityMonth, pickUnicomSnapshot, pickGridRow,
  summarizePopSnaps, popSnapLabel
} from '../utils/popSnapshot.js'

const router = express.Router()

/**
 * ★ v1.13.209 —— 销售预测 VIP 门禁（本 router 下 4 个端点共用）。
 *
 * 口径与「AI 选址建议 / 开店余地 / 网点优化」完全一致：
 *   vip（正式）/ trial（30 天试用）/ admin 三者均放行 —— 判据复用
 *   utils/aiQuota.js::isVipActive，⛔ 不在此处另写一套角色判等
 *   （前端侧的同一判据是 stores/user.js::isVipActive）。
 *
 * 🔴 必须**读库**取 role / vip_until（loadAiUser），不能用 `req.user` 判：
 *   `req.user` 来自 JWT，是**签发时的快照**。管理员批准 VIP 试用申请时
 *   `routes/vipApplications.js::approve` 刻意 **不 bump token_version**
 *   （否则会把刚通过申请的用户当场登出），所以库里的 role='trial' 与旧 token 里的
 *   role='user' 会**长期并存**。若按 JWT 判，用户刷新页面后前端已放行、后端仍 403
 *   —— 正是 v1.13.208 那类「前后端口径分叉」bug 的翻版。
 *   （205 起的既有约定：审批/门禁一律以**库内 role 为准**。）
 *
 * ⚠️ 必须排在 authenticate **之后**（需要 req.user.id 定位账号），故各端点写作
 *    `authenticate, requireVip`；⛔ 不可改用 router.use() 前置——那时 req.user 还是空的，
 *    会导致 loadAiUser(db, undefined) → 全站 403。
 */
function requireVip(req, res, next) {
  const user = loadAiUser(getDb(), req.user?.id)
  if (!isVipActive(user)) {
    return res.status(403).json({
      success: false,
      code: 'vip_required',
      message: '销售预测为 VIP 用户专属功能，请联系管理员开通 VIP'
    })
  }
  req.vipUser = user
  next()
}

// ===================== 空间判定 =====================
function pointInPolygon(pt, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1]
    const xj = ring[j][0], yj = ring[j][1]
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}

function pointInFeature(pt, geometry) {
  if (!geometry) return false
  if (geometry.type === 'Polygon') {
    const outer = geometry.coordinates[0]
    if (!pointInPolygon(pt, outer)) return false
    for (let k = 1; k < geometry.coordinates.length; k++) {
      if (pointInPolygon(pt, geometry.coordinates[k])) return false
    }
    return true
  }
  if (geometry.type === 'MultiPolygon') {
    for (const poly of geometry.coordinates) {
      const outer = poly[0]
      if (!pointInPolygon(pt, outer)) continue
      let inHole = false
      for (let k = 1; k < poly.length; k++) {
        if (pointInPolygon(pt, poly[k])) { inHole = true; break }
      }
      if (!inHole) return true
    }
    return false
  }
  return false
}

// ===================== 商圈数据（全量缓存） =====================
let allDistrictsCache = null

function getAllDistricts() {
  if (allDistrictsCache) return allDistrictsCache
  const db = getDb()
  const files = db.prepare(`SELECT id, name FROM shapefiles WHERE category = 'other'`).all()
  const list = []
  for (const f of files) {
    const city = String(f.name || '').replace(/\.zip$/, '').replace(/市$/, '')
    // v1.13.143：geojson 已外置到文件，用 getGeoObject 取（内部含解析缓存）
    const geojson = getGeoObject(f.id)
    if (!geojson || !geojson.features) continue
    for (const ft of geojson.features) {
      // v1.13.276：商圈面数据已换版（名称→商圈名、居住人数→居住、RecID→biz_id），
      // 必须先归一到旧名再取数；否则 p['名称'] 恒 undefined ⇒ 整个城市商圈被 continue 掉、
      // districtProfileVector 全 0，销售预测静默降级到「无环境信息」。
      const p = normalizeDistrictProps(ft.properties || {})
      if (!p['名称']) continue
      list.push({
        city,
        name: p['名称'],
        province: p['省份'] || '',
        district: p['区县'] || '',
        props: p,
        geometry: ft.geometry
      })
    }
  }
  allDistrictsCache = list
  return list
}

// 定位门店所在商圈（可多命中，取面积最小/第一个）
function findDistrict(lat, lng) {
  const pt = [lng, lat]
  const all = getAllDistricts()
  for (const d of all) {
    if (pointInFeature(pt, d.geometry)) return d
  }
  return null
}

// 商圈画像向量（居住/工作/到访/高消费人群）
function districtProfileVector(d) {
  if (!d) return null
  const p = d.props
  const rich = Number(p['中产人数']) + Number(p['富裕人数']) + Number(p['富人人数'])
  return [
    Number(p['居住人数']) || 0,
    Number(p['工作人数']) || 0,
    Number(p['到访人次']) || 0,
    rich
  ]
}

// ===================== 门店画像（联通 result_data） =====================
/**
 * 门店画像向量：按门店名取最近一条**可见**的联通购买记录。
 *
 * ★ v1.13.156 修复跨账号读取（原实现 `WHERE store_name = ?` **完全没有 user_id 过滤**）：
 *   只要两个账号存在同名门店，就会读到**别人**的购买画像 —— 违反「严格不跨用户」底线。
 *   生产里这个洞是"有用但没授权"的：集团 owner 名下没有购买记录，却能靠它拿到
 *   子公司的画像（表现上预测能跑通）。因此**不能简单收窄为只看自己**，
 *   那会让集团侧的销售预测当场退化。
 *   ⇒ 正确口径 = 「我的可见域」：普通账号 = 只有自己（漏洞关闭）；
 *      集团 owner = 自己 + 允许被拉取的子公司（能力保留且**转为显式授权**）；
 *      平台 admin = 传 null 保持全局语义（与同文件既有的 `isAdmin ? '1=1'` 一致）。
 */
function profileScopeIds(db, req, isAdmin) {
  if (isAdmin) return null
  return readableUserIds(db, req.user.id)
}

function storeProfileVector(db, storeName, userIds = null, opts = {}) {
  // 显式空数组 = 无可见范围 ⇒ 直接判无权，绝不退化成"不过滤"
  if (Array.isArray(userIds) && userIds.length === 0) return null
  const scopeSql = Array.isArray(userIds) ? `AND user_id IN (${placeholders(userIds.length)})` : ''
  // v1.13.494（P2）：回测 as-of 月 ⇒ 只认 city_month ≤ 截止月的购买快照（⛔ 借用未来月份画像）
  const asOf = normalizeCityMonth(opts.asOfMonth)
  const asOfSql = asOf ? `AND city_month IS NOT NULL AND city_month != '' AND city_month <= ?` : ''
  const orderSql = asOf ? `ORDER BY city_month DESC, id DESC` : `ORDER BY id DESC`
  const row = db.prepare(
    `SELECT result_data FROM purchases WHERE store_name = ? ${scopeSql} AND ${excludeDistrictSql('')} AND result_data IS NOT NULL AND result_data != '' ${asOfSql} ${orderSql} LIMIT 1`
  ).get(storeName, ...(Array.isArray(userIds) ? userIds : []), ...(asOf ? [asOf] : []))
  if (!row || !row.result_data) return null
  try {
    const d = JSON.parse(row.result_data)
    const api = (d && d.apiResult) || d
    if (!api || typeof api !== 'object') return null
    const p1001 = api['1001'] || {}
    const pop = Number(p1001.pall_sum) || 0
    const male = Number(p1001.male2_sum) || 0
    const female = Number(p1001.female2_sum) || 0
    // 消费力：1013 消费（结构不定，尽量取总数值字段）
    let spend = 0
    const p1013 = api['1013']
    if (p1013 && typeof p1013 === 'object') {
      const vals = Object.values(p1013).filter(v => typeof v === 'number' && !isNaN(v))
      spend = vals.length ? vals.reduce((a, b) => a + b, 0) : 0
    }
    if (pop === 0 && spend === 0) return null
    return [pop, male, female, spend]
  } catch (e) {
    return null
  }
}

function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

// ===================== 联通画像向量（L3 训练特征用，7 维） =====================
// 从 purchases.result_data 提取：[人口, 男, 女, 客流, 富裕, 消费, hasUnicom]
// 服务码：1001 人口(结构固定 pall_sum/male2_sum/female2_sum) / 1005 客流 / 1009 富裕 / 1013 消费 / 1015 资产（后4者结构不定→数值字段求和）
function parseUnicomVector(resultData) {
  if (!resultData) return null
  try {
    const d = JSON.parse(resultData)
    const api = (d && d.apiResult) || d
    if (!api || typeof api !== 'object') return null
    const sumNumeric = (code) => {
      const p = api[code]
      if (!p || typeof p !== 'object') return 0
      const vals = Object.values(p).filter(v => typeof v === 'number' && !isNaN(v) && isFinite(v))
      return vals.length ? vals.reduce((a, b) => a + b, 0) : 0
    }
    const p1001 = api['1001'] || {}
    const pop = Number(p1001.pall_sum) || 0
    const male = Number(p1001.male2_sum) || 0
    const female = Number(p1001.female2_sum) || 0
    const guest = sumNumeric('1005')
    const rich = sumNumeric('1009')
    const spend = sumNumeric('1013') + sumNumeric('1015')
    if (pop === 0 && male === 0 && female === 0 && guest === 0 && rich === 0 && spend === 0) return null
    return [pop, male, female, guest, rich, spend]
  } catch (e) {
    return null
  }
}
// 单店查库版（候选店/参照店特征用）
// ★ v1.13.156 同 storeProfileVector：补上可见域过滤，关闭「按门店名跨账号读」的洞。
function unicomVector(db, storeName, userIds = null, opts = {}) {
  if (Array.isArray(userIds) && userIds.length === 0) return null
  const scopeSql = Array.isArray(userIds) ? `AND user_id IN (${placeholders(userIds.length)})` : ''
  // v1.13.494（P2）：同 storeProfileVector —— 回测按目标年度末回放月度快照
  const asOf = normalizeCityMonth(opts.asOfMonth)
  const asOfSql = asOf ? `AND city_month IS NOT NULL AND city_month != '' AND city_month <= ?` : ''
  const orderSql = asOf ? `ORDER BY city_month DESC, id DESC` : `ORDER BY id DESC`
  const row = db.prepare(
    `SELECT result_data FROM purchases WHERE store_name = ? ${scopeSql} AND ${excludeDistrictSql('')} AND result_data IS NOT NULL AND result_data != '' ${asOfSql} ${orderSql} LIMIT 1`
  ).get(storeName, ...(Array.isArray(userIds) ? userIds : []), ...(asOf ? [asOf] : []))
  return row ? parseUnicomVector(row.result_data) : null
}

// ===================== 参照池 =====================
// ===================== 半径常住人口（免费网格数据 1/3/5km） =====================
const POP_GEO_TTL = 10 * 60 * 1000
const POP_RESULT_TTL = 5 * 60 * 1000
// v1.13.107 S3：改文件持久化缓存——重启后首查仍命中，避免重解析人口网格 GeoJSON、重跑 turf 相交
const popGeoCache = new PersistentCache('sales-pop-geo', { ttl: POP_GEO_TTL, maxSize: 5 })
const popResultCache = new PersistentCache('sales-pop-result', { ttl: POP_RESULT_TTL, maxSize: 500 })
// 定位城市人口网格（category='population'，name 含城市名）
// v1.13.494（P2）：加 opts.asOfYear ⇒ 按该城网格入库年份回放当时可得版本；
//   目标年早于所有版本时回落最早可用版本（近似），详见 utils/popSnapshot.js::pickGridRow。
//   ⛔ 在线 /predict 不传 asOfYear ⇒ 取最近上传版本（原行为）。
function getPopShapefile(db, city, opts = {}) {
  const name = String(city || '').replace(/市$/, '')
  if (!name) return null
  const rows = db.prepare(
    `SELECT id, name, created_at FROM shapefiles WHERE category = 'population' AND name LIKE ? ORDER BY id ASC`
  ).all(`%${name}%`)
  const picked = pickGridRow(rows, opts.asOfYear)
  return picked ? picked.row : null
}
// 计算点位 1km/3km/5km 半径内常住人口（turf 圆 + 面积加权，与 /api/shapefiles/calculate-population 同款）
function calcRadiusPopulation(db, lat, lng, city, opts = {}) {
  const radii = [1000, 3000, 5000]
  const out = {}
  if (!lat || !lng) return out
  const sf = getPopShapefile(db, city, opts)
  if (!sf) return out
  let geojson = null
  const cached = popGeoCache.get(sf.id)
  if (cached) {
    geojson = cached.v
  } else {
    // v1.13.143：geojson 已外置到文件（models/geoStore.js）。
    // 这里刻意保留 popGeoCache —— 预测路径会在一次请求内对每个门店反复取样，
    // 每轮都重解析 30MB 人口网格会拖垮响应；该缓存 maxSize=5 + 10min TTL 是有界行为。
    geojson = getGeoObject(sf.id)
    if (geojson) popGeoCache.set(sf.id, geojson)
  }
  if (!geojson || !geojson.features) return out
  for (const radius of radii) {
    const ck = `${sf.id}_${lat}_${lng}_${radius}`
    const rc = popResultCache.get(ck)
    if (rc) { out[radius] = rc.v; continue }
    const circle = turf.circle([lng, lat], radius / 1000, { steps: 64, units: 'kilometers' })
    const circleBbox = turf.bbox(circle)
    let total = 0
    for (const feature of geojson.features) {
      const props = feature.properties || {}
      const val = parseFloat(props['常住人口'])
      if (isNaN(val) || val <= 0) continue
      try {
        const fBbox = turf.bbox(feature)
        if (fBbox[0] > circleBbox[2] || fBbox[2] < circleBbox[0] || fBbox[1] > circleBbox[3] || fBbox[3] < circleBbox[1]) continue
      } catch (e) { /* 包围盒失败，回退完整计算 */ }
      const geom = feature.geometry
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue
      try {
        if (geom.type === 'Polygon') {
          const inter = turf.intersect(turf.featureCollection([turf.polygon(geom.coordinates), circle]))
          if (!inter) continue
          const polyArea = turf.area(feature)
          const interArea = turf.area(inter)
          total += val * Math.min(interArea / polyArea, 1)
        } else {
          for (const coords of geom.coordinates) {
            try {
              const sub = turf.polygon(coords)
              const subInter = turf.intersect(turf.featureCollection([sub, circle]))
              if (!subInter) continue
              const subArea = turf.area(sub)
              const subInterArea = turf.area(subInter)
              total += val * Math.min(subInterArea / subArea, 1)
            } catch (e) { /* 单子多边形失败跳过 */ }
          }
        }
      } catch (e) { /* 相交失败跳过 */ }
    }
    out[radius] = Math.round(total)
    popResultCache.set(ck, out[radius])
  }
  return out
}
function popVector(pop) {
  return [pop[1000] || 0, pop[3000] || 0, pop[5000] || 0]
}

// ===================== 半径点位信息（竞品/门店 DB + 高德 POI） =====================
const POI_TTL = 24 * 60 * 60 * 1000
// v1.13.107 S3：持久化——高德 POI 属付费 + QPS 限频调用，重启后应继续命中而非重烧
const poiCache = new PersistentCache('sales-poi', { ttl: POI_TTL, maxSize: 2000 })
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
// 高德周边检索（带 24h 缓存 + 串行 300ms 防 QPS 超限 + 独立降级）
async function amapCount(lng, lat, radius, kw) {
  const key = `${kw}_${radius}_${lat.toFixed(4)}_${lng.toFixed(4)}`
  const hit = poiCache.get(key)
  if (hit) return hit.v
  try {
    const amap = await aroundSearch(lng, lat, radius, kw)
    const count = (amap && amap.count) ? parseInt(amap.count) : 0
    poiCache.set(key, count)
    return count
  } catch (e) {
    console.error(`[sales-forecast] 高德检索失败 ${kw}@${radius}m:`, e.message)
    return null
  }
}
// 半径点位信息：竞品/我的门店（DB 快算）+ 写字楼/大学/医院/地铁/购物中心（高德）
// 🔴 v1.13.436：竞品数**必须**按本店品牌的竞品映射收窄（训练与推理同口径），
//    DB 侧计数统一走 utils/forecastNearby.js::countNearby —— ⛔ 这里不许再写一份 SELECT。
async function calcRadiusPoints(db, lat, lng, userId, isAdmin, myBrand) {
  const out = { competitors500: 0, myStores500: 0, compScope: 'all', myScope: 'all', scopeBrand: null, offices: {}, universities: {}, hospitals: {}, metro500: null, malls500: null }
  if (!lat || !lng) return out
  const nb = countNearby(db, lat, lng, 500, userId, isAdmin, myBrand)
  out.competitors500 = nb.comp
  out.myStores500 = nb.my
  out.compScope = nb.scoped ? 'mapped' : 'all'
  // v1.13.451：自有门店已按同品牌收窄（前端据此把「我的门店500m」换成「同品牌500m」）
  out.myScope = nb.myScoped ? 'brand' : 'all'
  out.scopeBrand = nb.scoped ? String(myBrand || '').trim() : null
  // 高德 POI（串行 + 300ms 间隔防 QPS 超限）
  try {
    for (const r of [500, 1000, 3000]) {
      out.offices[r] = await amapCount(lng, lat, r, '写字楼')
      await sleep(300)
    }
    for (const r of [1000, 3000]) {
      out.universities[r] = await amapCount(lng, lat, r, '大学')
      await sleep(300)
      out.hospitals[r] = await amapCount(lng, lat, r, '医院')
      await sleep(300)
    }
    out.metro500 = await amapCount(lng, lat, 500, '地铁站')
    await sleep(300)
    out.malls500 = await amapCount(lng, lat, 500, '购物中心')
  } catch (e) {
    console.error('[sales-forecast] 高德点位统计失败:', e.message)
  }
  return out
}

function getReferenceStores(db, userId, isAdmin, excludeStoreId = null) {
  const curYear = new Date().getFullYear()
  const targetYear = curYear - 1 // 最近完整年份
  const ms = db.prepare(
    isAdmin ? `SELECT * FROM markers WHERE merged_into IS NULL` : `SELECT * FROM markers WHERE user_id = ? AND merged_into IS NULL`
  ).all(...(isAdmin ? [] : [userId]))
  // 已开业门店（非候选）；v1.13.493（I7）：回测时整店剔除目标店，防自身当参照
  const open = ms.filter(m => m.store_type === '已开业' && (excludeStoreId == null || Number(m.id) !== Number(excludeStoreId)))
  if (open.length === 0) return []
  const sales = db.prepare(`SELECT * FROM store_sales WHERE month = 0`).all()
  const refs = []
  for (const m of open) {
    const recs = sales.filter(s => s.store_id === m.id)
    if (recs.length === 0) continue
    // 最近完整年份优先，无则最新
    const sorted = [...recs].sort((a, b) => b.year - a.year)
    const rec = sorted.find(s => s.year === targetYear) || sorted[0]
    const area = rec.store_area || m.store_area || m.area || null
    if (!area || area <= 0 || !rec.sales_amount || rec.sales_amount <= 0) continue
    const d = findDistrict(m.latitude, m.longitude)
    refs.push({
      storeId: m.id,
      name: m.name,
      brand: m.brand,
      city: m.city,
      mallType: m.mall_type,
      tradeAreaType: m.trade_area_type,
      storeCategory: m.store_category,
      lat: m.latitude,
      lng: m.longitude,
      area,
      year: rec.year,
      salesAmount: rec.sales_amount,
      deliveryRatio: rec.delivery_ratio != null ? Number(rec.delivery_ratio) : null,
      district: d,
      districtProfile: districtProfileVector(d)
    })
  }
  return refs
}

// 三类型匹配打分（已填维度参与，返回匹配字段数）
function typeMatchScore(cand, ref) {
  let score = 0
  if (cand.mallType && ref.mallType && cand.mallType === ref.mallType) score++
  if (cand.tradeAreaType && ref.tradeAreaType && cand.tradeAreaType === ref.tradeAreaType) score++
  if (cand.storeCategory && ref.storeCategory && cand.storeCategory === ref.storeCategory) score++
  return score
}

// 参照坪效（综合 + 有效）
function refPingxiao(r) {
  const comp = r.salesAmount / r.area // 综合坪效（元/㎡/年）
  let eff = comp
  if (r.deliveryRatio != null && r.deliveryRatio >= 0) {
    eff = r.salesAmount * (1 - r.deliveryRatio / 100) / r.area
  }
  return { comp, eff }
}

// ===================== 候选门店列表 =====================
router.get('/candidates', authenticate, requireVip, (req, res) => {
  try {
    const db = getDb()
    const isAdmin = req.user.role === 'admin'
    const ms = db.prepare(
      isAdmin ? `SELECT * FROM markers WHERE merged_into IS NULL` : `SELECT * FROM markers WHERE user_id = ? AND merged_into IS NULL`
    ).all(...(isAdmin ? [] : [req.user.id]))
    const cands = ms.filter(m => m.store_type === '重点候选' || m.store_type === '一般候选')
    // 已购联通数据：门店名 → 半径列表（多个半径逗号展示）
    const boughtRows = db.prepare(
      `SELECT store_name, radius FROM purchases WHERE ${isAdmin ? '1=1' : 'user_id = ?'} AND ${excludeDistrictSql('')} AND status = 'active' AND result_data IS NOT NULL AND result_data != ''`
    ).all(...(isAdmin ? [] : [req.user.id]))
    const boughtMap = {}
    for (const b of boughtRows) {
      let rs = []
      try { rs = JSON.parse(b.radius || '[]') } catch (e) { rs = [] }
      if (!Array.isArray(rs)) rs = [rs]
      rs = rs.map(Number).filter(n => n > 0 && !isNaN(n))
      if (rs.length === 0) continue
      if (!boughtMap[b.store_name]) boughtMap[b.store_name] = []
      boughtMap[b.store_name] = [...new Set([...boughtMap[b.store_name], ...rs])].sort((a, b) => a - b)
    }
    const list = cands.map(m => ({
      id: m.id,
      storeCode: m.store_code,
      name: m.name,
      brand: m.brand,
      city: m.city,
      district: m.district,
      storeType: m.store_type,
      storeArea: m.store_area || m.area || null,
      mallType: m.mall_type,
      tradeAreaType: m.trade_area_type,
      storeCategory: m.store_category,
      hasProfile: !!boughtMap[m.name] && boughtMap[m.name].length > 0,
      radii: boughtMap[m.name] || []
    }))
    res.json({ success: true, candidates: list })
  } catch (e) {
    console.error('[sales-forecast] candidates 失败:', e.message)
    res.status(500).json({ message: '获取候选门店失败' })
  }
})

// ===================== 预测 =====================
// ===================== L2 回归（Ridge · log坪效 · LOOCV） =====================
// 品牌 → 默认外卖占比：唯一来源在 utils/deliveryRatio.js（v1.13.357 抽出）
// 🔴 原先这里内嵌了一份字面量，与前端 storeBrand.js 构成两份副本 ⇒ 已删。
//    ⛔ 不要在本文件重新写表；tests/storeSimGuard.test.js 断言两侧逐字一致。
// 半径内竞品/我的门店数：**已抽到 utils/forecastNearby.js**（v1.13.436）
// 🔴 原先这里有一份内嵌实现（按 user_id 全量取竞品，绕过了品牌竞品映射）。
//    440 批次把映射口径全面收窄后，只剩销售预测这一处还是全量 ⇒ 训练与推理都掺了
//    别家品牌的竞品。现在统一走 countNearby(db, lat, lng, radius, userId, isAdmin, myBrand)，
//    ⛔ 不要在本文件重新写 IN (brand) 或第二个 SELECT competitors。
// 特征行（训练样本与候选店同构）：[log面积, 外卖占比, 商圈4维, 半径人口3档, 竞品500, 我的门店500, 年份码, 商场类型码, 商圈类型码, 联通画像6维, 有无联通]
function buildX(store, area, dr, dv, pop, nearby, year, mallCode, tradeCode, unicom) {
  const uni = unicom && unicom.length === 6 ? [...unicom, 1] : [0, 0, 0, 0, 0, 0, 0]
  return [
    Math.log(area), dr,
    dv[0] || 0, dv[1] || 0, dv[2] || 0, dv[3] || 0,
    pop[1000] || 0, pop[3000] || 0, pop[5000] || 0,
    nearby.comp, nearby.my,
    year - 2020,
    mallCode, tradeCode,
    ...uni
  ]
}
// 构建训练集：该用户已开业店 × 有销售记录的年份（年度记录 month=0 + 月度按年聚合），不跨用户
// v1.13.494（P2）：opts.asOfYear/asOfMonth ⇒ 回测回放（网格人口按入库年版本、联通画像按 ≤ 目标年度末月度快照）
function buildTrainingSet(db, userId, isAdmin, excludeStoreId = null, opts = {}) {
  const asOfMonth = normalizeCityMonth(opts.asOfMonth)
  const popOpts = opts.asOfYear != null ? { asOfYear: opts.asOfYear } : undefined
  // v1.13.283：排除已合并的重复门店行 —— 否则同一家店会被当成两个样本，把训练集撑大
  const ms = db.prepare(isAdmin ? `SELECT * FROM markers WHERE merged_into IS NULL` : `SELECT * FROM markers WHERE user_id = ? AND merged_into IS NULL`).all(...(isAdmin ? [] : [userId]))
  // v1.13.493（I7）：回测时整店剔除目标店（所有年度样本），防止训练集泄漏自身
  const open = ms.filter(m => m.store_type === '已开业' && (excludeStoreId == null || Number(m.id) !== Number(excludeStoreId)))
  const annual = db.prepare(`SELECT store_id, year, SUM(sales_amount) AS amount, MAX(delivery_ratio) AS dr, AVG(store_area) AS area FROM store_sales WHERE month > 0 GROUP BY store_id, year`).all()
  const y0 = db.prepare(`SELECT * FROM store_sales WHERE month = 0`).all()
  const mallSet = new Set(), tradeSet = new Set()
  const cands = []
  for (const m of open) {
    if (!m.latitude || !m.longitude) continue
    const baseArea = m.store_area || m.area
    if (!baseArea || baseArea <= 0) continue
    const recs = []
    const recYears = new Set()
    y0.filter(s => s.store_id === m.id).forEach(r => {
      recYears.add(r.year)
      recs.push({ year: r.year, amount: r.sales_amount, dr: r.delivery_ratio, area: r.store_area || baseArea })
    })
    // v1.13.493（I7）：同店同年已有年度记录时不再叠加月度按年聚合（原先双计，样本被撑大）
    annual.filter(s => s.store_id === m.id).forEach(r => {
      if (recYears.has(r.year)) return
      recYears.add(r.year)
      recs.push({ year: r.year, amount: r.amount, dr: r.dr, area: r.area || baseArea })
    })
    for (const rec of recs) {
      if (!rec.amount || rec.amount <= 0 || rec.area <= 0) continue
      cands.push({ store: m, rec })
      if (m.mall_type) mallSet.add(m.mall_type)
      if (m.trade_area_type) tradeSet.add(m.trade_area_type)
    }
  }
  const MALL_CODES = new Map([...mallSet].map((v, i) => [v, i + 1]))
  const TRADE_CODES = new Map([...tradeSet].map((v, i) => [v, i + 1]))
  // 联通画像向量预取（一次查库，按用户隔离；仅该用户已购联通的门店有向量）
  // 🔴 v1.13.494：回放时只取 city_month ≤ 年度末的月度快照（⛔ 未来月份）；并显式排序避免「首行随机」
  const uniMap = new Map()
  const asOfSql = asOfMonth ? `AND city_month IS NOT NULL AND city_month != '' AND city_month <= ?` : ''
  const orderSql = asOfMonth ? `ORDER BY city_month DESC, id DESC` : `ORDER BY id DESC`
  const unRows = db.prepare(
    `SELECT store_name, result_data FROM purchases WHERE ${isAdmin ? '1=1' : 'user_id = ?'} AND ${excludeDistrictSql('')} AND result_data IS NOT NULL AND result_data != '' ${asOfSql} ${orderSql}`
  ).all(...(isAdmin ? [] : [userId]), ...(asOfMonth ? [asOfMonth] : []))
  for (const u of unRows) {
    if (!uniMap.has(u.store_name)) uniMap.set(u.store_name, parseUnicomVector(u.result_data))
  }
  const rows = []
  for (const { store: m, rec } of cands) {
    const d = findDistrict(m.latitude, m.longitude)
    const dv = d ? districtProfileVector(d) : [0, 0, 0, 0]
    const pop = calcRadiusPopulation(db, m.latitude, m.longitude, m.city, popOpts)
    // 🔴 v1.13.436：**训练口径 = 这家样本店自己的品牌**。
    //    ⛔ 不能传账号级并集：一家滨寿司店的 comp500 里混进食其家的竞品，
    //    等于给「竞争密度 → 坪效」这条关系灌噪声（训练与推理必须同口径）。
    // 🔴 v1.13.451：自有门店（my500）同样按同品牌收窄，并**排除自身** ——
    //    原先每家店都把自己算进 my500（0m ≤ 500m 恒成立），每家白送一个 +1。
    const nearby = countNearby(db, m.latitude, m.longitude, 500, userId, isAdmin, m.brand, { excludeStoreId: m.id })
    const dr = rec.dr != null && rec.dr !== '' ? Number(rec.dr) : (DELIVERY_RATIO_MAP[m.brand] ?? DELIVERY_RATIO_FALLBACK)
    rows.push({
      store: m, year: rec.year, area: rec.area, salesAmount: rec.amount, deliveryRatio: dr,
      X: buildX(m, rec.area, dr, dv, pop, nearby, rec.year, MALL_CODES.get(m.mall_type) || 0, TRADE_CODES.get(m.trade_area_type) || 0, uniMap.get(m.name) || null),
      y: Math.log(rec.amount / rec.area)
    })
  }
  return rows
}
// ===== 矩阵运算 / Ridge / 交叉验证 =====
// 🔴 v1.13.290：`ridgeFitStd` 与 `loocvL2` 已抽到 utils/forecastCv.js ——
//   ① loocvL2 改为**按门店分组留一**（原逐行留一会让同店多年样本双向泄漏）；
//   ② 抽成纯函数模块后单测才能覆盖（本文件 import 了 turf/geoStore，测试不宜直接引）。
import { ridgeFitStd, loocvL2 } from '../utils/forecastCv.js'

// ===================== L3 机器学习（Python FastAPI + LightGBM） =====================
import http from 'http'
const L3_URL = 'http://127.0.0.1:9000'
const L3_MIN = 150          // L3 触发样本门槛（开发期按客户 150 行数据量；正式值可调）
// 🔴 v1.13.491：行数门槛会被「同店多年」放大 —— 同一家门店录了 3 年就是 3 行，
//    于是「十来家店 × 多年」也能凑满 150 行，L3 名义达标、实际是在十几家店上学出来的。
//    必须同时要求**独立门店数** ≥ L3_MIN_STORES（150 行 ÷ 2 年/店 ≈ 75 家）才启用 L3。
const L3_MIN_STORES = 75
// 引擎说明（结果卡/口径卡展示；「L1 是经验类比、不是统计模型」必须说清楚）
const ENGINE_DESC = {
  L1: '经验类比（取相似参照店的坪效中位数 × 面积），非回归/机器学习模型，无验证误差',
  L2: 'Ridge 岭回归（按门店分组留一交叉验证）',
  L3: 'LightGBM 机器学习（按门店分组交叉验证，要求不劣于 L2）'
}
const L3_CACHE = new Map()  // `u{user}_n{samples}` -> { mape, n, importance }
const FEATURE_NAMES = ['logArea', 'deliveryRatio', 'dLive', 'dWork', 'dVisit', 'dRich', 'pop1km', 'pop3km', 'pop5km', 'comp500', 'my500', 'yearCode', 'mallCode', 'tradeCode', 'uniPop', 'uniMale', 'uniFemale', 'uniGuest', 'uniRich', 'uniSpend', 'hasUnicom']
function postJsonOnce(url, payload, timeout) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout }, (res) => {
      let data = ''
      res.on('data', c => data += c)
      res.on('end', () => { try { resolve(JSON.parse(data)) } catch (e) { reject(e) } })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}
// 偶发 socket hang up 重试 1 次
async function postJson(url, payload, timeout = 60000) {
  try {
    return await postJsonOnce(url, payload, timeout)
  } catch (e) {
    await new Promise(r => setTimeout(r, 500))
    return postJsonOnce(url, payload, timeout)
  }
}
function haversineDist(lat1, lng1, lat2, lng2) {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
// 参照店特征（与训练样本同构，供影响模拟）
function buildXForRef(db, ref, userId, isAdmin, profileIds = null, opts = {}) {
  const dv = ref.district ? districtProfileVector(ref.district) : [0, 0, 0, 0]
  const pop = calcRadiusPopulation(db, ref.lat, ref.lng, ref.city, opts)
  // 🔴 v1.13.436：与 buildTrainingSet 同一口径 —— 用**该参照店自己的品牌**
  // 🔴 v1.13.451：同品牌 + 排除自身（ref.storeId = markers.id），与训练样本逐字节同构
  const nearby = countNearby(db, ref.lat, ref.lng, 500, userId, isAdmin, ref.brand, { excludeStoreId: ref.storeId })
  const dr = ref.deliveryRatio != null ? ref.deliveryRatio : (DELIVERY_RATIO_MAP[ref.brand] ?? DELIVERY_RATIO_FALLBACK)
  return buildX(ref, ref.area, dr, dv, pop, nearby, ref.year, 0, 0, unicomVector(db, ref.name, profileIds, opts))
}

// 样本统计（前端提示用）：样本行数 + **有销售样本的门店数** + 覆盖城市 + 最新年份 + L2/L3 门槛
router.get('/stats', authenticate, requireVip, (req, res) => {
  try {
    const db = getDb()
    const isAdmin = req.user.role === 'admin'
    const st = sampleComposition(db, { userId: req.user.id, isAdmin })
    const l2 = 50, l3 = L3_MIN, l3MinStores = L3_MIN_STORES
    res.json({
      success: true,
      // ⚠️ stores / openStores 是「已开业门店总数」（分母），⛔ 不是有样本的门店数；
      //    前端展示样本量必须用 sampleStores（v1.13.491 修正 2,817 vs 8 行的误读）。
      stores: st.openStores,
      openStores: st.openStores,
      sampleStores: st.sampleStores,
      sampleCities: st.sampleCities,
      latestYear: st.latestYear,
      samples: st.samples,
      bandSamples: st.bandSamples,
      l2, l3, l3MinStores,
      l2Gap: Math.max(l2 - st.samples, 0),
      l3Gap: Math.max(l3 - st.samples, 0),
      l3StoreGap: Math.max(l3MinStores - st.sampleStores, 0)
    })
  } catch (e) {
    console.error('[sales-forecast] stats 失败:', e.message)
    res.status(500).json({ message: '样本统计失败' })
  }
})

// ===================== 参照店圈定（可选精调，双轨：不圈定=全自动） =====================
// 返回全量参照池 + 系统自动推荐列表（供前端圈定面板默认勾选）
router.get('/ref-stores', authenticate, requireVip, (req, res) => {
  try {
    const db = getDb()
    const storeId = Number(req.query.storeId)
    const isAdmin = req.user.role === 'admin'
    const profileIds = profileScopeIds(db, req, isAdmin)
    const refs = getReferenceStores(db, req.user.id, isAdmin)
    if (refs.length === 0) return res.json({ success: true, pool: [], auto: [] })

    // 已购联通画像门店名（轻量一次查询，避免逐店 JSON.parse）
    const boughtNames = new Set(
      db.prepare(
        `SELECT store_name FROM purchases WHERE ${isAdmin ? '1=1' : 'user_id = ?'} AND ${excludeDistrictSql('')} AND status = 'active' AND result_data IS NOT NULL AND result_data != ''`
      ).all(...(isAdmin ? [] : [req.user.id])).map(x => x.store_name)
    )

    // 候选店上下文（选填：传了才计算自动推荐分；未选候选店时全池展示无推荐）
    let candRef = null, candDistrict = null, candProfile = null, candPop = null
    if (storeId) {
      const cand = db.prepare(
        isAdmin ? `SELECT * FROM markers WHERE id = ?` : `SELECT * FROM markers WHERE id = ? AND user_id = ?`
      ).get(storeId, ...(isAdmin ? [] : [req.user.id]))
      if (cand) {
        candDistrict = findDistrict(cand.latitude, cand.longitude)
        candProfile = storeProfileVector(db, cand.name, profileIds)
        candPop = calcRadiusPopulation(db, cand.latitude, cand.longitude, cand.city)
        candRef = { city: cand.city, mallType: cand.mall_type, tradeAreaType: cand.trade_area_type, storeCategory: cand.store_category }
      }
    }

    const pool = refs.map(r => {
      let score = 0
      if (candRef) {
        // 与 predict 降级链同权重：级3 同商圈+同类型 > 级4 同城同类型 > 级6 同城 > 级1/2/5 画像相似
        if (r.district && candDistrict && r.district.name === candDistrict.name && typeMatchScore(candRef, r) > 0) score += 30
        if (r.city === candRef.city && typeMatchScore(candRef, r) > 0) score += 20
        if (r.city === candRef.city) score += 10
        score += typeMatchScore(candRef, r) * 3
        if (candProfile) {
          const sp = storeProfileVector(db, r.name, profileIds)
          if (sp && cosineSimilarity(candProfile, sp) > 0.5) score += 15
        }
        if (candPop && (candPop[1000] || candPop[3000] || candPop[5000])) {
          const rPop = calcRadiusPopulation(db, r.lat, r.lng, r.city)
          if ((rPop[1000] || rPop[3000] || rPop[5000]) && cosineSimilarity(popVector(candPop), popVector(rPop)) > 0.5) score += 10
        }
        if (candDistrict && r.districtProfile && cosineSimilarity(districtProfileVector(candDistrict), r.districtProfile) > 0.3) score += 5
      }
      const { comp } = refPingxiao(r)
      return {
        storeId: r.storeId, name: r.name, brand: r.brand, city: r.city,
        area: r.area, year: r.year, salesAmount: r.salesAmount,
        pingxiao: Math.round(comp),
        hasProfile: boughtNames.has(r.name),
        autoScore: score
      }
    }).sort((a, b) => b.autoScore - a.autoScore)

    const auto = candRef ? pool.filter(p => p.autoScore > 0).slice(0, 10).map(p => p.storeId) : []
    res.json({ success: true, pool, auto })
  } catch (e) {
    console.error('[sales-forecast] ref-stores 失败:', e.message)
    res.status(500).json({ message: '获取参照店失败' })
  }
})

/**
 * 预测核心：单店预测（在线候选店 / 投后回测共用，v1.13.493 从 POST /predict 抽出）
 *
 * 在线候选店：excludeStoreId=null、year=当前年、withPoints=true（结果卡要点位环境）。
 * 投后回测：目标为已开业门店，excludeStoreId=目标店 id（训练集/参照池整店剔除）、
 *   year=实际年度、withPoints=false（省高德调用，特征不含点位环境）。
 * @param {object} db
 * @param {{userId:number, isAdmin:boolean, profileIds:?Array<number>, target:object, candArea:number,
 *          refSelection?:number[], withPoints?:boolean, excludeStoreId?:?number, year?:?number}} opts
 */
async function predictCore(db, opts) {
  const {
    userId, isAdmin, profileIds,
    target: cand, candArea,
    refSelection = [],
    withPoints = true,
    excludeStoreId = null
  } = opts
  const yearForX = opts.year != null ? Number(opts.year) : new Date().getFullYear()
  // 🔴 v1.13.494（P2）：历史人口快照回放 —— 仅 /backtest 传 popAsOfYear；
  //   /predict 不传 ⇒ replayYear=null ⇒ 所有 opts 为 undefined，行为与 493 完全一致。
  //   回放时训练集/参照店/目标店都用同一「目标年度末」快照重建（整链回放，不混年份快照）。
  const replayYear = opts.popAsOfYear != null ? Number(opts.popAsOfYear) : null
  const replayAsOfMonth = asOfMonthForYear(replayYear)
  const popOpts = replayYear != null ? { asOfYear: replayYear } : undefined
  const uniOpts = replayAsOfMonth ? { asOfMonth: replayAsOfMonth } : undefined
  const replayOpts = replayYear != null ? { asOfYear: replayYear, asOfMonth: replayAsOfMonth } : undefined
  const candDistrict = findDistrict(cand.latitude, cand.longitude)
  const candProfile = storeProfileVector(db, cand.name, profileIds, uniOpts)

  const refsAll = getReferenceStores(db, userId, isAdmin, excludeStoreId)
  if (refsAll.length === 0) {
    return { success: true, status: 'insufficient', message: '暂无参照门店（需要已开业门店录入年度销售数据）' }
  }
  // 参照店圈定（可选）：用户在圈定集内类比，降级链自动补足；未圈定则全自动（双轨默认）
  let refs = refsAll
  if (refSelection.length) {
    refs = refsAll.filter(r => refSelection.includes(r.storeId))
    if (refs.length === 0) {
      return { success: true, status: 'insufficient', message: '圈定的参照门店均无有效销售数据，请重新圈定（或恢复系统自动）' }
    }
  }

  // 候选店半径常住人口（免费网格 1/3/5km，结果卡片展示 + 降级链第 2 级画像匹配）
  // v1.13.494（P2）：回测时 popOpts.asOfYear ⇒ 用目标年度可得版本的网格快照
  const candPop = calcRadiusPopulation(db, cand.latitude, cand.longitude, cand.city, popOpts)
  // 候选店半径点位信息（竞品/我的门店 DB + 写字楼/大学/医院/地铁/购物中心 高德 POI）
  // 🔴 竞品数按**候选店自己的品牌**收窄（推理口径），与训练集同口径
  // 回测时不复算（只做展示元数据，特征里不含它；省掉每家店 ~14 次高德调用）
  const candPoints = withPoints
    ? await calcRadiusPoints(db, cand.latitude, cand.longitude, userId, isAdmin, cand.brand)
    : null

  const candRef = {
    brand: cand.brand,
    city: cand.city,
    mallType: cand.mall_type,
    tradeAreaType: cand.trade_area_type,
    storeCategory: cand.store_category,
    districtName: candDistrict ? candDistrict.name : null,
    districtCity: candDistrict ? candDistrict.city : null
  }

  // ===== 训练集（L2/L3 共用，只构建一次；回测剔除目标店整店） =====
  let trainSet = []
  try { trainSet = buildTrainingSet(db, userId, isAdmin, excludeStoreId, replayOpts) } catch (e) { console.error('[sales-forecast] buildTrainingSet 失败:', e.message) }

    // ===== 朴素基线（v1.13.491）：同店「去年值」+ 新店「同城同类型中位数」+ 候选店参照中位数 =====
    // 随结果一起下发，让「MAPE 12%」不再是一个孤立数字 —— 有基线才知道模型是不是真的有用。
    let baseline = null
    if (trainSet.length) {
      try {
        baseline = summarizeBaseline(trainSet, refs, { city: cand.city, storeCategory: cand.store_category, area: candArea })
      } catch (e) { console.error('[sales-forecast] baseline 失败:', e.message) }
    }

    // ===== L3 机器学习（LightGBM：样本 ≥ L3_MIN 且外卖占比完整率 ≥80%，验证集 MAPE 优于 L2 才启用） =====
    try {
      const drFill = trainSet.length ? trainSet.filter(r => r.deliveryRatio != null).length / trainSet.length : 0
      const nStores = new Set(trainSet.map(r => (r.store && r.store.id) || 0)).size
      console.log('[sales-forecast] L3 trainSet =', trainSet.length, 'stores =', nStores, 'drFill =', drFill.toFixed(2))
      if (trainSet.length >= L3_MIN && nStores >= L3_MIN_STORES && drFill >= 0.8) {
        // 🔴 v1.13.290：L2 侧改为按门店分组留一（不再逐行），同一份 trainSet 的分组键也传给 L3，
        //   让 Python 侧用 GroupShuffleSplit 切验证集 —— 否则两端各留一个口径，
        //   同一份样本会给出两个都不诚实的 MAPE。
        const storeIds = trainSet.map(r => (r.store && r.store.id) || 0)
        const cvL2 = loocvL2(trainSet, 1)
        // 🔴 v1.13.436：key 必须含**品牌竞品口径指纹** —— 用户改了映射后样本数与特征数都不变，
        //    原来的 key 会命中旧模型：训练集按新口径重建、推理却用旧权重，口径悄悄分叉且无报错。
        const scopeFp = fingerprintBrandScopes(db, userId, trainSet.map(r => (r.store && r.store.brand) || ''))
        // 🔴 v1.13.493（I7）：key 还要含**剔除的目标店** —— 回测时两家店样本数恰好相同（如都 2 年）
        //    会让排除 A 训练出的模型被排除 B 复用（模型在训练集里见过 B ⇒ 泄漏）。在线为 '' 与旧行为等价。
        // v1.13.494（P2）：回放快照年也进 key —— 同一店同一年度，在线快照与 as-of 快照训练出的模型不可复用
        const cacheKey = 'u' + userId + '_n' + trainSet.length + '_g' + nStores + '_d' + FEATURE_NAMES.length + '_s' + scopeFp + (excludeStoreId != null ? '_x' + excludeStoreId : '') + (replayYear != null ? '_p' + replayYear : '')
        let l3m = L3_CACHE.get(cacheKey)
        if (!l3m) {
          const tr = await postJson(L3_URL + '/train', { X: trainSet.map(r => r.X), y: trainSet.map(r => r.y), features: FEATURE_NAMES, groups: storeIds })
          if (tr && tr.success) {
            l3m = { mape: tr.mape, n: trainSet.length, cvMode: tr.cvMode || 'row', importance: tr.importance || [] }
            L3_CACHE.set(cacheKey, l3m)
            if (L3_CACHE.size > 5) L3_CACHE.delete(L3_CACHE.keys().next().value)
          }
        }
        console.log('[sales-forecast] L3 mape =', l3m ? l3m.mape.toFixed(3) : 'N/A', 'cvMode =', l3m ? l3m.cvMode : '-', '| L2 mape =', cvL2.mape.toFixed(3), 'groups =', cvL2.groups)
        // L3 功能更全（影响模拟/归因），同等精度优先 L3；仅当明显差于 L2（>0.5pp）才回退防回归
        // 🔴 v1.13.290 三条新增：① 分组数 <2 时 L2 指标无意义（Infinity），不允许拿它当基准；
        //   ② Python 侧必须真的按门店分组切验证集（cvMode==='group'），否则它的 MAPE 同样偏乐观；
        //   ③ 组数不足时 Python 会回退逐行切分 ⇒ 该情形一律不启用 L3。
        const l3Use = !!(l3m && l3m.cvMode === 'group' && cvL2.groups >= 2 &&
          l3m.mape < 0.35 && l3m.mape <= cvL2.mape + 0.005)
        console.log('[sales-forecast] L3 cond:', l3m ? 'model mape=' + l3m.mape.toFixed(3) + ' cvMode=' + l3m.cvMode : 'NO-MODEL', 'cvL2=' + cvL2.mape.toFixed(3), 'groups=' + cvL2.groups, '=>', l3Use)
        if (l3Use) {
          const dv = candDistrict ? districtProfileVector(candDistrict) : [0, 0, 0, 0]
          // 🔴 推理口径：候选店品牌（与训练集的「样本店品牌」同源）
          // v1.13.451：候选点位**不传 excludeStoreId**（excludeStoreId=null ⇒ 0 家门店不在 markers 里，
          //   「周边已有同品牌店」正是要数的东西）；v1.13.493（I7）：回测目标是已开业门店，
          //   excludeStoreId=目标店 id ⇒ 排除自身（否则自己恒算 1 家，口径与训练不一致）。
          const nearbyOpts = excludeStoreId != null ? { excludeStoreId } : undefined
          const nearby = countNearby(db, cand.latitude, cand.longitude, 500, userId, isAdmin, cand.brand, nearbyOpts)
          const dr = DELIVERY_RATIO_MAP[cand.brand] ?? DELIVERY_RATIO_FALLBACK
          const candX = buildX(cand, candArea, dr, dv, candPop, nearby, yearForX, 0, 0, unicomVector(db, cand.name, profileIds, uniOpts))
          const nearRefs = refs.filter(r => haversineDist(cand.latitude, cand.longitude, r.lat, r.lng) <= 3000)
          const X_near = nearRefs.map(r => buildXForRef(db, r, userId, isAdmin, profileIds, replayOpts))
          const pr = await postJson(L3_URL + '/predict', { X_cand: candX, X_near })
          if (pr && pr.success) {
            const predictComp = Math.round(pr.predEff * candArea)
            const predictEff = predictComp
            // 参照解释层（特征相似样本）：圈定集内取最相似样本；未圈定或圈定集无样本则全量
            const refSet = new Set(refSelection)
            const top5pool = refSelection.length ? trainSet.filter(r => refSet.has(r.store.id)) : trainSet
            const top5 = (top5pool.length ? top5pool : trainSet)
              .map(r => ({ ref: r, d2: r.X.reduce((s, v, j) => s + (v - candX[j]) ** 2, 0) }))
              .sort((a, b) => a.d2 - b.d2)
              .slice(0, 5)
            const refList = top5.map(({ ref }) => ({
              name: ref.store.name, brand: ref.store.brand, city: ref.store.city,
              area: ref.area, year: ref.year, salesAmount: ref.salesAmount,
              pingxiao: Math.round(ref.salesAmount / ref.area), sim: null
            }))
            const confPct = Math.max(10, Math.min(Math.round(l3m.mape * 100), 50))
            const impacts = (pr.impacts || []).map((im, i) => ({
              name: nearRefs[i] ? nearRefs[i].name : '', brand: nearRefs[i] ? nearRefs[i].brand : '',
              origEff: Math.round(im.origEff), newEff: Math.round(im.newEff), dropPct: Math.round(im.dropPct * 100)
            }))
            return {
            success: true, status: 'ok', level: 9, engine: 'L3',
            levelName: 'L3 机器学习（LightGBM，基于 ' + trainSet.length + ' 条门店×年样本 / ' + nStores + ' 家独立门店，验证集 MAPE ' + (l3m.mape * 100).toFixed(1) + '%）',
            engineDesc: ENGINE_DESC.L3,
            modelMape: l3m.mape,
            beatsBaseline: beatsBaseline(l3m.mape, baseline),
            baseline,
              candName: cand.name, candArea,
              radiusPopulation: candPop, radiusPoints: candPoints,
              predictComp, predictEff,
              predictCompWan: (predictComp / 10000).toFixed(1),
              predictEffWan: (predictEff / 10000).toFixed(1),
              conf: confPct,
              rangeWan: [Math.round(predictComp / 10000 * (1 - confPct / 100)), Math.round(predictComp / 10000 * (1 + confPct / 100))],
              refCount: top5.length, refs: refList,
              impacts, importance: l3m.importance,
              candDistrict: candDistrict ? { city: candDistrict.city, name: candDistrict.name } : null
            }
          }
        }
      }
    } catch (e) { console.error('[sales-forecast] L3 失败回退:', e.message) }

    // ===== L2 回归（样本 ≥ 50 且**按门店分组**留一 MAPE 优于 L1 经验 35%，否则回退 L1） =====
    try {
      console.log('[sales-forecast] L2 trainSet =', trainSet.length)
      if (trainSet.length >= 50) {
        const cv = loocvL2(trainSet, 1)
        console.log('[sales-forecast] L2 GroupCV mape =', String(cv.mape).slice(0, 8), 'residStd =', String(cv.residStd).slice(0, 8), 'groups =', cv.groups, 'folds =', cv.folds)
        if (cv.mape < 0.35) {
          const model = ridgeFitStd(trainSet.map(r => r.X), trainSet.map(r => r.y), 1)
          const dv = candDistrict ? districtProfileVector(candDistrict) : [0, 0, 0, 0]
          // v1.13.451：同 L3 推理 —— 候选点位不排自身（见上方说明）；v1.13.493 回测传 excludes 排除自身
          const nearbyOpts = excludeStoreId != null ? { excludeStoreId } : undefined
          const nearby = countNearby(db, cand.latitude, cand.longitude, 500, userId, isAdmin, cand.brand, nearbyOpts)
          const dr = DELIVERY_RATIO_MAP[cand.brand] ?? DELIVERY_RATIO_FALLBACK
          const candX = buildX(cand, candArea, dr, dv, candPop, nearby, yearForX, 0, 0, unicomVector(db, cand.name, profileIds, uniOpts))
          const predLog = model.predictRaw(candX)
          const predictComp = Math.round(Math.exp(predLog) * candArea)
          const predictEff = predictComp
          const cs = candX.map((v, j) => (v - model.mean[j]) / model.std[j])
          // 参照解释层：圈定集内取最相似样本；未圈定或圈定集无样本则全量
          const refSet = new Set(refSelection)
          const top5pool = refSelection.length ? trainSet.filter(r => refSet.has(r.store.id)) : trainSet
          const top5 = (top5pool.length ? top5pool : trainSet)
            .map(r => ({ ref: r, d2: r.X.reduce((s, v, j) => s + ((v - model.mean[j]) / model.std[j] - cs[j]) ** 2, 0) }))
            .sort((a, b) => a.d2 - b.d2)
            .slice(0, 5)
          const refList = top5.map(({ ref }) => ({
            name: ref.store.name, brand: ref.store.brand, city: ref.store.city,
            area: ref.area, year: ref.year, salesAmount: ref.salesAmount,
            pingxiao: Math.round(ref.salesAmount / ref.area), sim: null
          }))
          const confPct = Math.max(10, Math.min(Math.round(cv.residStd * 100), 50))
          return {
            success: true, status: 'ok', level: 8, engine: 'L2',
            // 🔴 v1.13.290：文案必须说清是**按门店分组**留一（GroupKFold），
            //    写「LOOCV」会让人以为是逐行留一 —— 那个口径的 MAPE 严重偏乐观
            levelName: 'L2 回归模型（基于 ' + trainSet.length + ' 条门店×年样本 / ' + cv.groups + ' 家门店，按门店留一 MAPE ' + (cv.mape * 100).toFixed(1) + '%）',
            engineDesc: ENGINE_DESC.L2,
            modelMape: cv.mape,
            beatsBaseline: beatsBaseline(cv.mape, baseline),
            baseline,
            candName: cand.name, candArea,
            radiusPopulation: candPop, radiusPoints: candPoints,
            predictComp, predictEff,
            predictCompWan: (predictComp / 10000).toFixed(1),
            predictEffWan: (predictEff / 10000).toFixed(1),
            conf: confPct,
            rangeWan: [Math.round(predictComp / 10000 * (1 - confPct / 100)), Math.round(predictComp / 10000 * (1 + confPct / 100))],
            refCount: top5.length, refs: refList,
            candDistrict: candDistrict ? { city: candDistrict.city, name: candDistrict.name } : null
          }
        }
      }
    } catch (e) {
      console.error('[sales-forecast] L2 失败回退 L1:', e.message)
    }

    // ===== 6 级降级链匹配 =====
    const MIN_REFS = 3
    let matched = [] // { ref, level }
    let level = 0
    let levelName = ''

    // L1 门店画像相似度（双方购联通数据）
    if (candProfile) {
      const scored = refs
        .map(r => ({ r, sim: cosineSimilarity(candProfile, storeProfileVector(db, r.name, profileIds, uniOpts)) }))
        .filter(x => x.sim > 0.5)
        .sort((a, b) => b.sim - a.sim)
      if (scored.length >= MIN_REFS) {
        matched = scored.slice(0, 10).map(x => ({ ref: x.r, sim: x.sim }))
        level = 1
        levelName = `门店画像相似度（基于 ${matched.length} 家购联通数据门店）`
      }
    }

    // L2 半径人口画像相似度（免费网格常住人口 1/3/5km，联通数据少时的免费替代画像）
    if (level === 0 && (candPop[1000] || candPop[3000] || candPop[5000])) {
      const scored = []
      for (const r of refs) {
        const rPop = calcRadiusPopulation(db, r.lat, r.lng, r.city, popOpts)
        if (!(rPop[1000] || rPop[3000] || rPop[5000])) continue
        const sim = cosineSimilarity(popVector(candPop), popVector(rPop))
        if (sim > 0.5) scored.push({ ref: r, sim })
      }
      scored.sort((a, b) => b.sim - a.sim)
      if (scored.length >= MIN_REFS) {
        matched = scored.slice(0, 10)
        level = 2
        levelName = `半径人口画像相似度（基于 ${matched.length} 家，1/3/5km 常住人口）`
      }
    }

    // L3 同商圈 + 同类型
    if (level === 0 && candDistrict) {
      const hits = refs.filter(r => r.district && r.district.name === candDistrict.name && typeMatchScore(candRef, r) > 0)
      if (hits.length >= MIN_REFS) {
        const scored = hits.map(r => ({ ref: r, sim: typeMatchScore(candRef, r) })).sort((a, b) => b.sim - a.sim)
        matched = scored.slice(0, 10)
        level = 3
        levelName = `同商圈「${candDistrict.name}」+ 同类型门店（基于 ${matched.length} 家）`
      }
    }

    // L4 同类型（同城跨商圈）
    if (level === 0) {
      const hits = refs.filter(r => r.city === candRef.city && typeMatchScore(candRef, r) > 0)
      if (hits.length >= MIN_REFS) {
        const scored = hits.map(r => ({ ref: r, sim: typeMatchScore(candRef, r) })).sort((a, b) => b.sim - a.sim)
        matched = scored.slice(0, 10)
        level = 4
        levelName = `同城同类型门店（${candRef.city}，基于 ${matched.length} 家）`
      }
    }

    // L4 商圈画像相似度 Top-N
    if (level === 0) {
      const withDp = refs.filter(r => r.districtProfile)
      if (withDp.length >= MIN_REFS) {
        const cdp = candDistrict ? districtProfileVector(candDistrict) : null
        if (cdp) {
          const scored = withDp
            .map(r => ({ ref: r, sim: cosineSimilarity(cdp, r.districtProfile) }))
            .filter(x => x.sim > 0.3)
            .sort((a, b) => b.sim - a.sim)
          if (scored.length >= MIN_REFS) {
            matched = scored.slice(0, 10)
            level = 5
            levelName = `商圈画像相似度（基于 ${matched.length} 家，跨商圈匹配）`
          }
        }
      }
    }

    // L6 同城市
    if (level === 0) {
      const hits = refs.filter(r => r.city === candRef.city)
      if (hits.length >= MIN_REFS) {
        matched = hits.slice(0, 10).map(r => ({ ref: r }))
        level = 6
        levelName = `同城市「${candRef.city}」门店（基于 ${matched.length} 家）`
      }
    }

    // L7 全国兜底
    if (level === 0) {
      matched = refs.slice(0, 10).map(r => ({ ref: r }))
      level = 7
      // 🔴 v1.13.294：原文案写「全国同业态门店」是**错的** —— 这里就是 refs.slice(0,10)，
      //    既没按 store_category、也没按商圈筛过。写成「同业态」会让客户以为参照店同类，
      //    进而高估这个数字的可信度。如实说明「未按类型筛选」。
      levelName = `全国范围（未按门店类型筛选，基于 ${matched.length} 家，数据有限）`
    }

    if (matched.length === 0) {
      return { success: true, status: 'insufficient', message: '无可用参照门店' }
    }

    // ===== 坪效预测 =====
    const pingxiaos = matched.map(({ ref }) => {
      const { comp, eff } = refPingxiao(ref)
      // 候选店模式未知（无销售记录），默认用综合坪效；未来可传外卖模式
      return { comp, eff }
    })
    const compValues = pingxiaos.map(p => p.comp).sort((a, b) => a - b)
    const effValues = pingxiaos.map(p => p.eff).sort((a, b) => a - b)
    const median = (arr) => arr.length ? arr[Math.floor(arr.length / 2)] : 0
    const compMedian = median(compValues)
    const effMedian = median(effValues)
    // 综合坪效预测（含外卖）+ 有效坪效预测（堂食口径）
    const predictComp = Math.round(compMedian * candArea)
    const predictEff = Math.round(effMedian * candArea)

    // 置信度（按匹配级 + 样本数）
    const confByLevel = { 1: 0.15, 2: 0.2, 3: 0.25, 4: 0.3, 5: 0.35, 6: 0.4, 7: 0.45 }
    let conf = confByLevel[level] || 0.4
    if (matched.length < 5) conf = Math.min(conf + 0.1, 0.5)

    const refList = matched.map(({ ref, sim }) => ({
      name: ref.name,
      brand: ref.brand,
      city: ref.city,
      area: ref.area,
      year: ref.year,
      salesAmount: ref.salesAmount,
      pingxiao: Math.round(refPingxiao(ref).comp),
      sim: sim != null ? Math.round(sim * 100) : null
    }))

    return {
      success: true,
      status: 'ok',
      engine: 'L1',
      level,
      levelName,
      // v1.13.491：L1 是经验类比而非统计模型 —— engineDesc 与 modelMape:null 让前端如实展示
      engineDesc: ENGINE_DESC.L1,
      modelMape: null,
      beatsBaseline: null,
      baseline,
      candName: cand.name,
      candArea,
      radiusPopulation: candPop,
      radiusPoints: candPoints,
      predictComp,   // 预测年销售额（元，综合口径含外卖）
      predictEff,    // 预测年销售额（元，堂食有效口径）
      predictCompWan: (predictComp / 10000).toFixed(1),
      predictEffWan: (predictEff / 10000).toFixed(1),
      conf: Math.round(conf * 100),
      rangeWan: [Math.round(predictComp / 10000 * (1 - conf)), Math.round(predictComp / 10000 * (1 + conf))],
      refCount: matched.length,
      refs: refList,
      candDistrict: candDistrict ? { city: candDistrict.city, name: candDistrict.name } : null
    }
}

// ===================== 预测（在线候选店） =====================
router.post('/predict', authenticate, requireVip, async (req, res) => {
  try {
    const db = getDb()
    const storeId = Number(req.body.storeId)
    if (!storeId) return res.status(400).json({ message: '缺少 storeId' })
    const isAdmin = req.user.role === 'admin'
    const profileIds = profileScopeIds(db, req, isAdmin)
    const cand = db.prepare(
      isAdmin ? `SELECT * FROM markers WHERE id = ?` : `SELECT * FROM markers WHERE id = ? AND user_id = ?`
    ).get(storeId, ...(isAdmin ? [] : [req.user.id]))
    if (!cand) return res.status(404).json({ message: '门店不存在' })
    if (cand.store_type !== '重点候选' && cand.store_type !== '一般候选') {
      return res.status(400).json({ message: '仅支持对候选门店（重点候选/一般候选）预测' })
    }
    const candArea = cand.store_area || cand.area
    if (!candArea || candArea <= 0) {
      return res.json({ success: true, status: 'insufficient', message: '该候选门店缺少营业面积，无法预测（请在「我的门店」编辑补充面积）' })
    }
    // 参照店圈定（可选）：用户在圈定集内类比，降级链自动补足；未圈定则全自动（双轨默认）
    const refSelection = Array.isArray(req.body.refSelection)
      ? [...new Set(req.body.refSelection.map(Number).filter(n => n > 0 && !isNaN(n)))]
      : []
    const out = await predictCore(db, {
      userId: req.user.id, isAdmin, profileIds,
      target: cand, candArea,
      refSelection,
      withPoints: true,
      excludeStoreId: null,
      year: null
    })
    res.json(out)
  } catch (e) {
    console.error('[sales-forecast] predict 失败:', e.message)
    res.status(500).json({ message: '预测失败：' + e.message })
  }
})

// ===================== 投后回测（I7 / v1.13.493；v1.13.494 加历史人口快照回放） =====================
// 口径与纯函数见 utils/forecastBacktest.js / utils/popSnapshot.js；本段只做取数、逐店调用 predictCore、缓存与权限收窄。
const BACKTEST_CACHE = new Map()
const BACKTEST_TTL = 10 * 60 * 1000
const BACKTEST_CACHE_MAX = 50

/**
 * 单店人口快照标注（v1.13.494 回放口径；仅聚合信息，不含金额/画像明细）
 * · 网格：该城 category='population' 行里按入库年 → as-of 版本（pickGridRow）
 * · 联通：该店 purchases 行里按 city_month ≤ 目标年度末取最近月度快照（pickUnicomSnapshot）
 */
function popSnapshotForStore(db, city, storeName, asOfYear, profileIds) {
  const name = String(city || '').replace(/市$/, '')
  let grid = null
  if (name) {
    const rows = db.prepare(
      `SELECT id, name, created_at FROM shapefiles WHERE category = 'population' AND name LIKE ? ORDER BY id ASC`
    ).all(`%${name}%`)
    grid = pickGridRow(rows, asOfYear)
  }
  const asOfMonth = asOfMonthForYear(asOfYear)
  let uni = null
  if (storeName && !(Array.isArray(profileIds) && profileIds.length === 0)) {
    const scopeSql = Array.isArray(profileIds) ? `AND user_id IN (${placeholders(profileIds.length)})` : ''
    const rows = db.prepare(
      `SELECT id, city_month, result_data FROM purchases WHERE store_name = ? ${scopeSql} AND ${excludeDistrictSql('')} AND result_data IS NOT NULL AND result_data != '' ORDER BY id DESC`
    ).all(storeName, ...(Array.isArray(profileIds) ? profileIds : []))
    uni = pickUnicomSnapshot(rows, asOfMonth)
  }
  const snap = {
    gridYear: grid && grid.year != null ? grid.year : null,
    gridExact: grid ? !!grid.exact : false,
    uniMonth: uni && uni.month ? uni.month : null
  }
  snap.label = popSnapLabel(snap)
  return snap
}

/** 数据指纹：销售行数/金额合计/最近更新时间 + 门店行数与最大 id + 人口快照版本（防改了数据仍命中旧缓存） */
function backtestFingerprint(db, userId, isAdmin) {
  const sales = isAdmin
    ? db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(updated_at), '') t, COALESCE(SUM(sales_amount), 0) s FROM store_sales`).get()
    : db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(updated_at), '') t, COALESCE(SUM(sales_amount), 0) s FROM store_sales WHERE user_id = ?`).get(userId)
  const mk = isAdmin
    ? db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(id), 0) i FROM markers WHERE merged_into IS NULL`).get()
    : db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(id), 0) i FROM markers WHERE user_id = ? AND merged_into IS NULL`).get(userId)
  // v1.13.494：人口快照变了（新购月度画像 / 新上传网格）⇒ 缓存失效
  const pop = db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(city_month), '') m, COALESCE(MAX(id), 0) i FROM purchases WHERE ${excludeDistrictSql('')}`).get()
  const grid = db.prepare(`SELECT COUNT(*) c, COALESCE(MAX(id), 0) i FROM shapefiles WHERE category = 'population'`).get()
  return [sales.c, Math.round(Number(sales.s) || 0), sales.t || '', mk.c, mk.i, 'r1', pop.c, pop.m || '', pop.i, grid.c, grid.i].join('|')
}
function readBacktestCache(key) {
  const hit = BACKTEST_CACHE.get(key)
  if (!hit) return null
  if (hit.exp <= Date.now()) { BACKTEST_CACHE.delete(key); return null }
  return { ...hit.v, cached: true }
}
function writeBacktestCache(key, value) {
  if (BACKTEST_CACHE.size >= BACKTEST_CACHE_MAX) BACKTEST_CACHE.delete(BACKTEST_CACHE.keys().next().value)
  BACKTEST_CACHE.set(key, { v: value, exp: Date.now() + BACKTEST_TTL })
}

router.get('/backtest', authenticate, requireVip, async (req, res) => {
  try {
    const db = getDb()
    const isAdmin = req.user.role === 'admin'
    const userId = req.user.id
    const limit = Math.max(1, Math.min(Number(req.query.limit) || BACKTEST_LIMIT_MAX, BACKTEST_LIMIT_MAX))
    const refresh = req.query.refresh === '1'
    const fp = backtestFingerprint(db, userId, isAdmin)
    const cacheKey = `${isAdmin ? 'a' : 'u'}${userId}|${limit}|${fp}`
    if (!refresh) {
      const cached = readBacktestCache(cacheKey)
      if (cached) return res.json(cached)
    }

    const profileIds = profileScopeIds(db, req, isAdmin)
    const markers = db.prepare(
      isAdmin ? `SELECT * FROM markers WHERE merged_into IS NULL` : `SELECT * FROM markers WHERE user_id = ? AND merged_into IS NULL`
    ).all(...(isAdmin ? [] : [userId]))
    // 🔴 非 admin 只读本人销售行；admin 仅用于聚合（toAdminBacktest 收窄，不出任何金额/明细）
    const salesRows = db.prepare(
      isAdmin
        ? `SELECT store_id, year, month, sales_amount, store_area, delivery_ratio, sales_band FROM store_sales`
        : `SELECT store_id, year, month, sales_amount, store_area, delivery_ratio, sales_band FROM store_sales WHERE user_id = ?`
    ).all(...(isAdmin ? [] : [userId]))
    const agg = aggregateActuals(salesRows)
    const { targets, excluded: selEx, eligibleStores } = selectBacktestTargets(markers, agg.byStore, { limit })
    const notes = [
      '回算口径：对每家已开业且有完整年度销售的门店，整店从训练集与参照池剔除后用现有预测链重算预测值，再与实际对比；不是开业当时的真实预测留痕',
      '实际营收：年度记录（month=0 精确值）优先（视为完整年度）；无年度记录则取满 12 个月的月度精确合计；未满 12 个月的月度行与「档位估值」行不计入',
      '预测与实际均为含外卖口径的年销售额；外卖占比按品牌默认（不使用实际外卖占比）',
      '人口快照回放（按目标年度末 12 月）：联通画像只取 city_month ≤ 目标年度 12 月的最近月度快照（无则按无画像回填，不借用未来月份）；1km 网格取入库年 ≤ 目标年度的最近版本，无更早版本时回落最早可用版本并标「近似」；训练集/参照店/目标店整链同一口径；商圈/POI 仍为当前快照，无历史版本',
      '汇总按每店最新完整年度 1 行（独立门店口径）；历史年度仅明细展示；单次最多回测 20 家，结果缓存 10 分钟（可刷新重算）'
    ]
    const excluded = {
      noSales: selEx.noSales, noArea: selEx.noArea, noCoord: selEx.noCoord, overLimit: selEx.overLimit,
      bandYears: agg.bandYears, partialYears: agg.partialYears, skipped: []
    }
    const base = {
      success: true, threshold: BACKTEST_HIT_THRESHOLD, eligibleStores, excluded, notes,
      popReplay: null,
      generatedAt: new Date().toISOString()
    }
    let out
    if (!targets.length) {
      out = {
        ...base, status: 'insufficient', reason: 'no_sales',
        message: '暂无可回测门店：需要已开业门店录入完整年度销售（年度记录，或满 12 个月的月度记录）',
        summary: null, items: [], groups: null, topOver: [], topUnder: []
      }
    } else {
      const items = []
      for (const t of targets) {
        try {
          const pred = await predictCore(db, {
            userId, isAdmin, profileIds,
            target: t.store, candArea: t.area,
            refSelection: [],
            withPoints: false,
            excludeStoreId: t.store.id,
            year: t.actual.year,
            // v1.13.494（P2）：按目标实际年度末回放历史人口快照（整链同口径）
            popAsOfYear: t.actual.year
          })
          if (!pred || pred.status !== 'ok') {
            excluded.skipped.push({ storeId: t.store.id, name: t.store.name, reason: pred?.message || 'insufficient' })
            continue
          }
          const item = buildBacktestItem(t, pred, { threshold: BACKTEST_HIT_THRESHOLD })
          if (item) {
            item.popSnap = popSnapshotForStore(db, t.store.city, t.store.name, t.actual.year, profileIds)
            items.push(item)
          } else excluded.skipped.push({ storeId: t.store.id, name: t.store.name, reason: '预测值或实际值无效' })
        } catch (e) {
          console.error('[sales-forecast] backtest 单店失败 store=' + t.store.id + ':', e.message)
          excluded.skipped.push({ storeId: t.store.id, name: t.store.name, reason: e.message })
        }
      }
      const sample = computeMetrics(items, { threshold: BACKTEST_HIT_THRESHOLD })
      if (items.length < 2) {
        out = {
          ...base, status: 'insufficient', reason: 'too_few',
          message: `可完成回测的门店仅 ${items.length} 家，至少需要 2 家（剔除自身后才有可类比参照店）；请先补录其他已开业门店的完整年度销售`,
          summary: { ...sample, warning: null }, items: [], groups: null, topOver: [], topUnder: []
        }
      } else {
        const groups = groupDeviations(items)
        const { over, under } = topDeviations(items, 3)
        const engines = { L1: 0, L2: 0, L3: 0 }
        for (const it of items) if (engines[it.engine] != null) engines[it.engine]++
        const warning = items.length < 3 ? `样本仅 ${items.length} 家，汇总指标仅供参考` : null
        // v1.13.494（P2）：人口快照回放汇总（逐店 popSnap 的聚合计数，不含金额）
        const popReplay = {
          asOfRule: '目标年度末（YYYY-12）',
          years: [...new Set(items.map(i => i.year))].sort(),
          summary: summarizePopSnaps(items.map(i => i.popSnap)),
          note: '联通画像按 city_month ≤ 目标年度末取最近月度快照（无则无画像）；1km 网格按入库年版本，缺更早版本时回落并标「近似」'
        }
        out = {
          ...base, status: 'ok', reason: null, message: '',
          summary: { ...sample, warning },
          engines,
          popReplay,
          items, groups, topOver: over, topUnder: under
        }
      }
    }
    if (isAdmin) out = toAdminBacktest(out)
    writeBacktestCache(cacheKey, out)
    res.json(out)
  } catch (e) {
    console.error('[sales-forecast] backtest 失败:', e.message)
    res.status(500).json({ message: '投后回测失败：' + e.message })
  }
})

export default router
