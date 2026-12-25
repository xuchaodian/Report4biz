/**
 * 跨月卖历史库存 —— 有货判定（v1.13.526）
 * ----------------------------------------------------------------------------
 * 业主口径（2026-12-25 16:05）：
 *   · 可售来源一期**只认 `legacy_reports`**（旧系统 1001 库存）；purchases / smartsteps_cache 不接入。
 *   · 历史月选项**只在「当前圆（点位 + 半径）确有库存」时才出现**（无货不显示、不让选）。
 *   · 判定口径与成交一致：同 radius、同 city_month、距离 ≤ 1km（覆盖几何容差严格命中与 1km 候补确认）。
 *   · 历史月绝不调上游；未命中（兜底）回 `history_no_inventory`，0 扣费。
 *
 * 本模块只做查询/判定（不扣费、不调上游、不读 req）。
 */
import { CONFIRM_SCAN_M, metersBetween } from './nearbyReuse.js'
import { cityMonthLabel, normalizeCityMonth } from './unicomMonth.js'

/** 历史库存只含「人口数量及基础属性」一个服务码（legacy 数据本身只有 1001） */
export const HISTORY_ONLY_CODES = Object.freeze(['1001'])

/** 有货判定扫描半径：与 1km 候补确认同口径（严格命中 + 候补可成交都算「有货」） */
export const HISTORY_SCAN_M = CONFIRM_SCAN_M

/** 粗筛矩形（1° 纬度 ≈ 111.32km；经度按纬度余弦收窄；留 ~1m 余量） */
function scanBox(lng, lat, dist) {
  const dLat = dist / 111320 + 1e-5
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  const dLng = dist / (111320 * cosLat) + 1e-5
  return { latMin: lat - dLat, latMax: lat + dLat, lngMin: lng - dLng, lngMax: lng + dLng }
}

/** 归一化半径列表：支持数组或逗号字符串；过滤非正数 */
export function normalizeRadii(input) {
  const arr = Array.isArray(input)
    ? input
    : String(input ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return Array.from(new Set(arr.map(Number).filter((n) => Number.isFinite(n) && n > 0)))
}

/**
 * 该月是否存在「有坐标的 legacy 行」（即是否属于历史库存月）。
 * 注意：这只回答「这个月是不是库存月」，**不回答该点附近有没有货**（后者用 hasHistoryInventoryNear）。
 * @param {object} db
 * @param {string} month YYYYMM / YYYY-MM
 * @returns {boolean}
 */
export function isLegacyInventoryMonth(db, month) {
  const m = normalizeCityMonth(month)
  if (!m) return false
  try {
    const row = db.prepare(`
      SELECT 1 AS x FROM legacy_reports
       WHERE city_month = ? AND center_lng IS NOT NULL AND center_lat IS NOT NULL
       LIMIT 1
    `).get(m)
    return !!row
  } catch (e) {
    console.error('[historyInventory] 判定库存月失败:', e.message)
    return false
  }
}

/**
 * 该点位 + 该批半径附近（同半径、≤1km）有 legacy 库存的月份集合。
 * @param {object} db
 * @param {{lng:number, lat:number, radii:number[]|string}} opts
 * @returns {Array<{value:string, label:string, radii:number[]}>} 按月倒序；无货返回 []
 */
export function historyMonthsNear(db, opts = {}) {
  const x = Number(opts.lng)
  const y = Number(opts.lat)
  const radii = normalizeRadii(opts.radii)
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0) || !radii.length) return []

  const box = scanBox(x, y, HISTORY_SCAN_M)
  const byMonth = new Map()
  for (const radius of radii) {
    let rows = []
    try {
      rows = db.prepare(`
        SELECT city_month, center_lng, center_lat, radius
          FROM legacy_reports
         WHERE radius = ? AND city_month IS NOT NULL
           AND center_lng IS NOT NULL AND center_lat IS NOT NULL
           AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
      `).all(radius, box.latMin, box.latMax, box.lngMin, box.lngMax) || []
    } catch (e) {
      console.error('[historyInventory] 查询附近库存月份失败:', e.message)
      continue
    }
    for (const row of rows) {
      if (Number(row.radius) !== radius) continue
      const d = metersBetween(x, y, row.center_lng, row.center_lat)
      if (!(d <= HISTORY_SCAN_M)) continue
      const m = String(row.city_month)
      if (!byMonth.has(m)) byMonth.set(m, new Set())
      byMonth.get(m).add(radius)
    }
  }
  return [...byMonth.entries()]
    .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    .map(([value, set]) => ({
      value,
      label: cityMonthLabel(value),
      radii: [...set].sort((a, b) => a - b)
    }))
}

/**
 * 该点位 + 该半径 + 该月附近（≤1km）是否有 legacy 库存（单月判定，比 historyMonthsNear 更省）。
 * @param {object} db
 * @param {{lng:number, lat:number, radius:number, cityMonth:string}} opts
 * @returns {boolean}
 */
export function hasHistoryInventoryNear(db, opts = {}) {
  const x = Number(opts.lng)
  const y = Number(opts.lat)
  const radius = Number(opts.radius)
  const month = normalizeCityMonth(opts.cityMonth)
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return false
  if (!Number.isFinite(radius) || radius <= 0 || !month) return false
  try {
    const box = scanBox(x, y, HISTORY_SCAN_M)
    const rows = db.prepare(`
      SELECT center_lng, center_lat, radius
        FROM legacy_reports
       WHERE city_month = ? AND radius = ?
         AND center_lng IS NOT NULL AND center_lat IS NOT NULL
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
    `).all(month, radius, box.latMin, box.latMax, box.lngMin, box.lngMax) || []
    for (const row of rows) {
      if (Number(row.radius) !== radius) continue
      const d = metersBetween(x, y, row.center_lng, row.center_lat)
      if (d <= HISTORY_SCAN_M) return true
    }
    return false
  } catch (e) {
    console.error('[historyInventory] 判定附近库存失败:', e.message)
    return false
  }
}
