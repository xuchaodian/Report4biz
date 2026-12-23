/**
 * 跨账号「邻近复用」匹配（v1.13.506）
 * ----------------------------------------------------------------------------
 * 业务目标（业主 2026-12-23）：A 用户购买过的位置与月份，B 用户在容差内请求时
 * 不再向联通重复请求，把 A 已购数据「重复销售」给 B —— 平台省一次上游成本，
 * B 照扣 1 次用户配额 ⇒ 销量与利润增长。
 *
 * ── 规则（业主拍板）────────────────────────────────────────────────────────
 *   · 跨账号（A ≠ B）；同账号仍走既有 10m 免费复用，不在此列
 *   · 同 city_month（同一数据月份）
 *   · 同半径（联通返回整圆汇总、无子网格，半径不同 = 另一个圆，⛔ 不可混用）
 *   · 距离 ≤ nearReuseToleranceMeters(radius)（按半径缩放，上限 250m）
 *   · 服务码覆盖：A 买过的服务码 ⊇ B 本次请求的服务码（只回 B 要的字段）
 *   · 候选来源：`smartsteps_cache`（任何归属）+ `purchases`（active，非商圈行）
 *     —— 生产 purchases 1500+ 条而缓存仅百余条，只看缓存会漏掉绝大多数历史购买
 *
 * ── 费用口径（调用方负责）──────────────────────────────────────────────────
 *   命中后调用方仍按 1 次扣 B 的用户配额；**不扣平台 admin_quota 上游池**
 *   （本次没调上游）；池=0 时也允许成交（只校验 B 自己的授权额度）。
 *
 * ── 静默复用 ───────────────────────────────────────────────────────────────
 *   B 看到的是「自己的」取数结果：不返回 A 的账号/门店/点位，也不新增任何标记字段。
 *
 * ⚠️ 本文件不 import 路由；只做纯查询与数据裁剪，便于两个取数入口共用同一份判据。
 */
import { radiusIncludes, nearReuseToleranceMeters } from './reuseKey.js'
import { unwrapApiResult } from './unicomPopulation.js'
import { excludeDistrictSql } from './purchaseScope.js'

const EARTH_RADIUS_M = 6371000
/** 服务码形态：四位且以 10 开头（1001~1023） */
const SERVICE_CODE_RE = /^10\d{2}$/

/** 球面距离（米） */
export function metersBetween(lng1, lat1, lng2, lat2) {
  const dLat = ((Number(lat2) - Number(lat1)) * Math.PI) / 180
  const dLng = ((Number(lng2) - Number(lng1)) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((Number(lat1) * Math.PI) / 180) *
      Math.cos((Number(lat2) * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, a)))
}

/**
 * 从各种落库形态中取出「服务码 → 数据」字典：
 *   · purchases.result_data：`{ querySuccess, apiResult: <apiData>, refunded }`
 *   · smartsteps_cache.result_data：`<apiData>`（可能再带一层 apiResult）
 * 解析失败 / 含 error / 非对象 ⇒ null
 */
export function extractServiceData(resultData) {
  if (resultData === null || resultData === undefined) return null
  let root = resultData
  if (typeof root === 'string') {
    try { root = JSON.parse(root) } catch { return null }
  }
  // 兜底：有的记录把 api 结果再包一层 apiResult（剥壳口径与全系统一致）
  let api = unwrapApiResult(root)
  if (api && typeof api === 'object' && !Array.isArray(api) && api.apiResult && typeof api.apiResult === 'object') {
    api = unwrapApiResult(api.apiResult)
  }
  if (!api || typeof api !== 'object' || Array.isArray(api)) return null
  if (api.error) return null
  return api
}

/** 数据字典里实际含有的服务码集合 */
export function serviceCodesOf(data) {
  const out = new Set()
  if (!data || typeof data !== 'object') return out
  for (const k of Object.keys(data)) {
    if (SERVICE_CODE_RE.test(k)) out.add(k)
  }
  return out
}

/** 只保留本次请求的服务码（返回新对象） */
export function pickServiceData(data, wanted) {
  const out = {}
  const set = new Set((wanted || []).map(String))
  for (const [k, v] of Object.entries(data || {})) {
    if (set.has(k)) out[k] = v
  }
  return out
}

/**
 * 查找可复用的邻近他人已购数据。
 *
 * @param {object} db
 * @param {object} opts
 * @param {number} opts.viewerId   请求者（B）user_id；其本人的行不参与邻近复用
 * @param {number} opts.lng        GCJ-02 经度
 * @param {number} opts.lat        GCJ-02 纬度
 * @param {number} opts.radius     半径（米）—— 必须与候选完全一致
 * @param {string} opts.cityMonth  账期 YYYYMM —— 必须一致；为空直接不匹配
 * @param {string[]} opts.wantCodes 本次请求的服务码（候选必须全部覆盖）
 * @returns {{ table:'cache'|'purchases', id:number, ownerId:number, purchaseId:number|null,
 *             distanceMeters:number, data:object, dataMonth:string } | null}
 */
export function findNearbyReuse(db, opts = {}) {
  const viewerId = Number(opts.viewerId)
  const lng = Number(opts.lng)
  const lat = Number(opts.lat)
  const radius = Number(opts.radius)
  const cityMonth = String(opts.cityMonth || '').trim()
  const want = Array.from(new Set((opts.wantCodes || []).map(String).filter(Boolean)))
  if (!viewerId || viewerId <= 0) return null
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(radius) || radius <= 0) return null
  if (!cityMonth || !want.length) return null

  const tol = nearReuseToleranceMeters(radius)
  if (!(tol > 0)) return null

  // 粗筛矩形：1° 纬度 ≈ 111.32km；经度按纬度余弦收窄；额外留 ~1m 余量
  const dLat = tol / 111320 + 1e-5
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  const dLng = tol / (111320 * cosLat) + 1e-5
  const latMin = lat - dLat, latMax = lat + dLat
  const lngMin = lng - dLng, lngMax = lng + dLng

  const candidates = []

  // ① smartsteps_cache（含他人 / 遗留 user_id=0 行）
  try {
    const rows = db.prepare(`
      SELECT id, user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id
        FROM smartsteps_cache
       WHERE radius = ? AND city_month = ? AND user_id != ?
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
    `).all(radius, cityMonth, viewerId, latMin, latMax, lngMin, lngMax) || []
    for (const row of rows) {
      const d = metersBetween(lng, lat, row.center_lng, row.center_lat)
      if (!(d <= tol)) continue
      const data = extractServiceData(row.result_data)
      if (!data) continue
      const codes = serviceCodesOf(data)
      if (!want.every((c) => codes.has(c))) continue
      candidates.push({
        table: 'cache',
        id: Number(row.id),
        ownerId: Number(row.user_id) || 0,
        purchaseId: row.purchase_id == null ? null : Number(row.purchase_id),
        distanceMeters: d,
        data: pickServiceData(data, want),
        dataMonth: row.city_month
      })
    }
  } catch (e) {
    console.error('[nearbyReuse] 查询缓存候选失败:', e.message)
  }

  // ② purchases（历史购买；半径是 JSON 数组，逐行用 radiusIncludes 判）
  try {
    const rows = db.prepare(`
      SELECT id, user_id, center_lng, center_lat, radius, city_month, result_data
        FROM purchases
       WHERE status = 'active' AND city_month = ? AND user_id != ?
         AND result_data IS NOT NULL
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
         AND ${excludeDistrictSql('')}
    `).all(cityMonth, viewerId, latMin, latMax, lngMin, lngMax) || []
    for (const row of rows) {
      if (!radiusIncludes(row.radius, radius)) continue
      const d = metersBetween(lng, lat, row.center_lng, row.center_lat)
      if (!(d <= tol)) continue
      const data = extractServiceData(row.result_data)
      if (!data) continue
      const codes = serviceCodesOf(data)
      if (!want.every((c) => codes.has(c))) continue
      candidates.push({
        table: 'purchases',
        id: Number(row.id),
        ownerId: Number(row.user_id) || 0,
        purchaseId: Number(row.id),
        distanceMeters: d,
        data: pickServiceData(data, want),
        dataMonth: row.city_month
      })
    }
  } catch (e) {
    console.error('[nearbyReuse] 查询履历候选失败:', e.message)
  }

  if (!candidates.length) return null
  // 取最近；距离相同优先 purchases（原始购买行），再按 id 小者
  candidates.sort((a, b) => {
    if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters
    if (a.table !== b.table) return a.table === 'purchases' ? -1 : 1
    return a.id - b.id
  })
  return candidates[0]
}
