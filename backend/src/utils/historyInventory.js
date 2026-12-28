/**
 * 跨月卖历史库存 —— 有货判定 / 可选服务码（v1.13.526 初版；v1.13.529 扩全来源）
 * ----------------------------------------------------------------------------
 * 业主口径（2026-12-26 10:16 拍板 B+C）：
 *   · **三张表都算历史库存**：`legacy_reports`（旧系统报表，仅 1001）+ `purchases`（活跃履历）
 *     + `smartsteps_cache`（结果缓存）；窗口外月份在该点位/半径的几何容差内只要有其一有货，即可选。
 *   · **历史月放开多码**：不再限制只卖 1001 —— 按该点该月附近「存档内容」交付，能给的码都给
 *     （legacy 只有 1001，现网购买档案有 14/22 码，见 historyServicePlanNear）。
 *   · 历史月选项**只在「当前圆（点位 + 半径）确有库存」时才出现**（无货不显示、不让选）。
 *   · **已购买过的库存不再对本人显示**：`viewerOwnsHistoryRow` 判定的归属行（本人；或 zensho 系
 *     账号之间互认）一律不计入可售库存（/months 不列、/query 与 /population 兜底不放行）。
 *   · 历史月绝不调上游；未命中（兜底）回 `history_no_inventory`，0 扣费。
 *
 * 本模块只做查询/判定（不扣费、不调上游、不读 req）。
 *
 * ── v1.13.533 保守口径收紧（业主 2026-12-28 确认；宁愿不复用也不要错误复用）──
 *   · 库存行必须含「有效服务数据」（extractServiceData 可解析，且至少有一个 10xx 服务码）；
 *     错误结果/空结果/非法 JSON 一律不算库存（不显示、不放行）；
 *   · purchases 多半径存档一律跳过（无法确定该行实际取数圆 ⇒ 宁可少认不猜）。
 *
 * ── v1.13.534 命中范围收紧为几何容差（业主 2026-12-28 选 A）──
 *   · 历史库存的「有货 / 可选 / 可交付 / 可成交」**全部只认几何容差**：
 *     `nearReuseToleranceMeters(row.radius)`（= min(250m, 半径×10%)，如 500m→50m、1km→100m、4km→250m）；
 *   · ⛔ 不再用 1km 扫描窗口（展示/下拉/成交都用同一容差）；500m 店名锚点、500m AOI/POI 锚点、
 *     1km 候补确认这三条实时月旧规则**不适用于历史月**（见 nearbyReuse::strictToleranceOnly）；
 *   · 一致性的理由：若展示按 1km、成交按容差，用户会选到「看得见买不了」的记录；反之亦然。
 */
import {
  metersBetween,
  viewerOwnsHistoryRow,
  extractServiceData,
  serviceCodesOf
} from './nearbyReuse.js'
import { cityMonthLabel, normalizeCityMonth } from './unicomMonth.js'
import { parseRadii, nearReuseToleranceMeters, NEAR_REUSE_MAX_TOL_M } from './reuseKey.js'
import { excludeDistrictSql } from './purchaseScope.js'

/** 历史库存来源（v1.13.529 起三张表全开；B+C 口径） */
export const HISTORY_SOURCES = Object.freeze(['legacy', 'purchases', 'cache'])

/**
 * 历史库存可能命中的最大距离（米）—— 各半径档容差的上限（=250m，由 reuseKey 定义）。
 * ⚠️ v1.13.534 起**不再有固定 1km 扫描窗**：每个候选行按「自身半径的容差」判定（见 collectHistoryRows）。
 */
export const HISTORY_SCAN_M = NEAR_REUSE_MAX_TOL_M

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
 * 该月是否存在「历史库存」（三张表任一：legacy / purchases(active，非商圈) / smartsteps_cache）。
 * 注意：这只回答「这个月是不是库存月」，**不回答该点附近有没有货**（后者用 hasHistoryInventoryNear）。
 * @param {object} db
 * @param {string} month YYYYMM / YYYY-MM
 * @returns {boolean}
 */
export function isHistoryInventoryMonth(db, month) {
  const m = normalizeCityMonth(month)
  if (!m) return false
  try {
    const legacy = db.prepare(`
      SELECT 1 AS x FROM legacy_reports
       WHERE city_month = ? AND center_lng IS NOT NULL AND center_lat IS NOT NULL
       LIMIT 1
    `).get(m)
    if (legacy) return true
    const pur = db.prepare(`
      SELECT 1 AS x FROM purchases
       WHERE city_month = ? AND status = 'active' AND result_data IS NOT NULL
         AND center_lng IS NOT NULL AND center_lat IS NOT NULL
         AND ${excludeDistrictSql('')}
       LIMIT 1
    `).get(m)
    if (pur) return true
    const cache = db.prepare(`
      SELECT 1 AS x FROM smartsteps_cache
       WHERE city_month = ? AND result_data IS NOT NULL
       LIMIT 1
    `).get(m)
    return !!cache
  } catch (e) {
    console.error('[historyInventory] 判定库存月失败:', e.message)
    return false
  }
}

/** 兼容 v1.13.526 旧导入名（语义已扩为三张表） */
export const isLegacyInventoryMonth = isHistoryInventoryMonth

/**
 * 收集当前圆（点位 + 半径）**几何容差内**（v1.13.534 起；原 1km）、同月（可选）的所有历史库存行（三张表）。
 *   · 已归属当前账号的库存行（`viewerOwnsHistoryRow`）直接跳过 —— 不参与「有货」判定、不对外卖；
 *   · `needCodes=true` 时解析 result_data 取出该行包含的服务码（用于历史月交付范围裁剪）。
 *
 * @returns {Array<{table:'legacy'|'purchases'|'cache', id:number, month:string, distanceMeters:number, codes:Set<string>|null}>}
 */
/**
 * v1.13.533：库存行必须含「可交付的有效服务数据」才计入有货/可售。
 *   · 非 JSON、error、空对象、refunded 结果（extractServiceData 返回 null）⇒ 跳过；
 *   · 解析成功但一个 10xx 服务码都没有 ⇒ 也算不可交付，跳过；
 *   · 宁可少认库存，也不把坏行/空行当库存展示或成交。
 * @returns {Set<string>|null}
 */
function validServiceCodes(resultData) {
  const data = extractServiceData(resultData)
  if (!data) return null
  const codes = serviceCodesOf(data)
  return codes.size ? codes : null
}

function collectHistoryRows(db, { lng, lat, radius, anyRadius = false, cityMonth = '', viewer = null, needCodes = false } = {}) {
  const x = Number(lng)
  const y = Number(lat)
  const r = Number(radius)
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return []
  if (!anyRadius && (!Number.isFinite(r) || r <= 0)) return []
  const month = cityMonth ? normalizeCityMonth(cityMonth) : ''
  // v1.13.534：命中范围 = 几何容差（不再 1km 扫描）
  //   · 固定半径：容差由请求半径决定（行半径与请求半径严格相等）；
  //   · anyRadius（offers）：每行按自身半径的容差判定，粗筛矩形取容差上限（250m）。
  const fixedTol = anyRadius ? NEAR_REUSE_MAX_TOL_M : nearReuseToleranceMeters(r)
  if (!(fixedTol > 0)) return []
  const box = scanBox(x, y, fixedTol)
  const out = []

  // ① legacy_reports（旧系统报表，只有 1001）
  try {
    const rows = db.prepare(`
      SELECT id, city_month, center_lng, center_lat, radius, source_user, data
        FROM legacy_reports
       WHERE center_lng IS NOT NULL AND center_lat IS NOT NULL
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
         ${month ? 'AND city_month = ?' : (anyRadius ? '' : 'AND radius = ?')}
    `).all(...(month
      ? [box.latMin, box.latMax, box.lngMin, box.lngMax, month]
      : (anyRadius ? [box.latMin, box.latMax, box.lngMin, box.lngMax]
        : [box.latMin, box.latMax, box.lngMin, box.lngMax, r]))) || []
    for (const row of rows) {
      const rowRadius = Number(row.radius)
      if (!anyRadius && rowRadius !== r) continue
      if (!Number.isFinite(rowRadius) || rowRadius <= 0) continue
      if (month && normalizeCityMonth(row.city_month) !== month) continue
      const d = metersBetween(x, y, row.center_lng, row.center_lat)
      // v1.13.534：只认几何容差（≤ min(250m, 半径×10%)）
      if (!(d <= nearReuseToleranceMeters(rowRadius))) continue
      if (viewer && viewerOwnsHistoryRow({ table: 'legacy', source_user: row.source_user }, viewer)) continue
      const codes = validServiceCodes(row.data)
      if (!codes) continue
      out.push({ table: 'legacy', id: Number(row.id), month: String(row.city_month), distanceMeters: d, codes: needCodes ? codes : null, radii: [rowRadius] })
    }
  } catch (e) {
    console.error('[historyInventory] 查询 legacy 库存失败:', e.message)
  }

  // ② purchases（活跃履历；半径是 JSON 数组，逐行用 radiusIncludes 判）
  try {
    const rows = db.prepare(`
      SELECT p.id, p.user_id, p.city_month, p.center_lng, p.center_lat, p.radius, p.result_data,
             u.username AS owner_username
        FROM purchases p LEFT JOIN users u ON u.id = p.user_id
       WHERE p.status = 'active' AND p.result_data IS NOT NULL
         AND p.center_lng IS NOT NULL AND p.center_lat IS NOT NULL
         AND ${excludeDistrictSql('p')}
         AND p.center_lat BETWEEN ? AND ? AND p.center_lng BETWEEN ? AND ?
         ${month ? 'AND p.city_month = ?' : ''}
    `).all(...(month
      ? [box.latMin, box.latMax, box.lngMin, box.lngMax, month]
      : [box.latMin, box.latMax, box.lngMin, box.lngMax])) || []
    for (const row of rows) {
      const rowRadii = parseRadii(row.radius)
      // v1.13.533：历史库存只认单半径存档（旧数据若写了多档，无法确定实际取数圆 ⇒ 跳过）
      if (rowRadii.length !== 1) continue
      if (!anyRadius && !rowRadii.includes(r)) continue
      const d = metersBetween(x, y, row.center_lng, row.center_lat)
      // v1.13.534：只认几何容差（purchases 已限定单半径 ⇒ rowRadii[0] 即实际取数圆）
      if (!(d <= nearReuseToleranceMeters(rowRadii[0]))) continue
      if (viewer && viewerOwnsHistoryRow({
        table: 'purchases', owner_id: row.user_id, owner_username: row.owner_username
      }, viewer)) continue
      const codes = validServiceCodes(row.result_data)
      if (!codes) continue
      out.push({ table: 'purchases', id: Number(row.id), month: String(row.city_month), distanceMeters: d, codes: needCodes ? codes : null, radii: rowRadii })
    }
  } catch (e) {
    console.error('[historyInventory] 查询 purchases 库存失败:', e.message)
  }

  // ③ smartsteps_cache（结果缓存；可能含 user_id=0 的转售遗留行）
  try {
    const rows = db.prepare(`
      SELECT c.id, c.user_id, c.city_month, c.center_lng, c.center_lat, c.radius, c.result_data,
             u.username AS owner_username
        FROM smartsteps_cache c LEFT JOIN users u ON u.id = c.user_id
       WHERE ${anyRadius ? '' : 'c.radius = ? AND '}c.center_lng IS NOT NULL AND c.center_lat IS NOT NULL
         AND c.center_lat BETWEEN ? AND ? AND c.center_lng BETWEEN ? AND ?
         ${month ? 'AND c.city_month = ?' : ''}
    `).all(...([
      ...(anyRadius ? [] : [r]),
      ...(month
        ? [box.latMin, box.latMax, box.lngMin, box.lngMax, month]
        : [box.latMin, box.latMax, box.lngMin, box.lngMax])
    ])) || []
    for (const row of rows) {
      const rowRadius = Number(row.radius)
      if (!Number.isFinite(rowRadius) || rowRadius <= 0) continue
      if (!anyRadius && rowRadius !== r) continue
      if (month && normalizeCityMonth(row.city_month) !== month) continue
      const d = metersBetween(x, y, row.center_lng, row.center_lat)
      // v1.13.534：只认几何容差
      if (!(d <= nearReuseToleranceMeters(rowRadius))) continue
      if (viewer && viewerOwnsHistoryRow({
        table: 'cache', owner_id: row.user_id, owner_username: row.owner_username
      }, viewer)) continue
      const codes = validServiceCodes(row.result_data)
      if (!codes) continue
      out.push({ table: 'cache', id: Number(row.id), month: String(row.city_month), distanceMeters: d, codes: needCodes ? codes : null, radii: [rowRadius] })
    }
  } catch (e) {
    console.error('[historyInventory] 查询 cache 库存失败:', e.message)
  }

  return out
}

/**
 * 该点位 + 该批半径附近（同半径、**几何容差内**）有历史库存的月份集合（三张表并集；
 * 已归属当前账号的库存行不计入 —— 已买过的不再显示让其选择）。
 * @param {object} db
 * @param {{lng:number, lat:number, radii:number[]|string, viewer?:{id?:number, username?:string}}} opts
 * @returns {Array<{value:string, label:string, radii:number[]}>} 按月倒序；无货返回 []
 */
export function historyMonthsNear(db, opts = {}) {
  const x = Number(opts.lng)
  const y = Number(opts.lat)
  const radii = normalizeRadii(opts.radii)
  const viewer = opts.viewer || null
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0) || !radii.length) return []

  const byMonth = new Map()
  for (const radius of radii) {
    const rows = collectHistoryRows(db, { lng: x, lat: y, radius, viewer, needCodes: false })
    for (const row of rows) {
      const m = normalizeCityMonth(row.month) || String(row.month)
      if (!m) continue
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
 * 该点位「所有半径档」在其各自几何容差内的历史库存月份（v1.13.530，供前端「过往年月」下拉列库存记录）。
 *   · 不看当前填的半径 —— 返回该点附近任意半径档可售的历史月及其可用半径列表；
 *   · 同样跳过 `viewerOwnsHistoryRow` 的归属行（已买过的不提示）；
 *   · 调用方自行按 live 月/当前可选月过滤后展示，绝不改变同半径严格匹配的成交规则。
 * @param {object} db
 * @param {{lng:number, lat:number, viewer?:{id?:number, username?:string}}} opts
 * @returns {Array<{value:string, label:string, radii:number[]}>} 按月倒序；无货返回 []
 */
export function historyOffersNear(db, opts = {}) {
  const x = Number(opts.lng)
  const y = Number(opts.lat)
  if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) return []
  const rows = collectHistoryRows(db, {
    lng: x,
    lat: y,
    anyRadius: true,
    viewer: opts.viewer || null,
    needCodes: false
  })
  const byMonth = new Map()
  for (const row of rows) {
    const m = normalizeCityMonth(row.month) || String(row.month)
    if (!m) continue
    if (!byMonth.has(m)) byMonth.set(m, new Set())
    for (const r of row.radii || []) {
      if (Number.isFinite(r) && r > 0) byMonth.get(m).add(r)
    }
  }
  return [...byMonth.entries()]
    .filter(([, set]) => set.size > 0)
    .sort((a, b) => String(b[0]).localeCompare(String(a[0])))
    .map(([value, set]) => ({
      value,
      label: cityMonthLabel(value),
      radii: [...set].sort((a, b) => a - b)
    }))
}

/**
 * 该点位 + 该半径 + 该月附近（**几何容差内**）是否有可售历史库存（三张表任一行，排除已归属当前账号的行）。
 * @param {object} db
 * @param {{lng:number, lat:number, radius:number, cityMonth:string, viewer?:{id?:number, username?:string}}} opts
 * @returns {boolean}
 */
export function hasHistoryInventoryNear(db, opts = {}) {
  const month = normalizeCityMonth(opts.cityMonth)
  if (!month) return false
  const rows = collectHistoryRows(db, {
    lng: opts.lng,
    lat: opts.lat,
    radius: opts.radius,
    cityMonth: month,
    viewer: opts.viewer || null,
    needCodes: false
  })
  return rows.length > 0
}

/**
 * 历史月「可交付服务码」—— 取当前圆该月附近**最合适的一条存档**所含的服务码集合：
 *   命中请求服务码最多的优先（同等时距离近者优先）。
 * 调用方拿它与本次请求的 services 求交集：交集非空 ⇒ 按交集去匹配/交付；交集为空 ⇒ 该点该月
 * 没有用户要的服务（`history_no_service`，0 扣费、0 上游）。
 * 这样 legacy（只有 1001）与现网购买档案（14/22 码）可在同一套历史月流程里共存：
 *   · 附近只有 legacy ⇒ 可交付 ['1001']；
 *   · 附近有 14 码购买档案 ⇒ 交付其中的 14 码；
 *   · 两者都有、用户请求全码 ⇒ 取覆盖更多的购买档案。
 *
 * @param {object} db
 * @param {{lng:number, lat:number, radius:number, cityMonth:string, viewer?:object, wantCodes?:string[]}} opts
 * @returns {{codes:string[], totalRows:number, table:string|null}}
 */
export function historyServicePlanNear(db, opts = {}) {
  const month = normalizeCityMonth(opts.cityMonth)
  if (!month) return { codes: [], totalRows: 0, table: null }
  const want = Array.from(new Set((opts.wantCodes || []).map(String).filter(Boolean)))
  const rows = collectHistoryRows(db, {
    lng: opts.lng,
    lat: opts.lat,
    radius: opts.radius,
    cityMonth: month,
    viewer: opts.viewer || null,
    needCodes: true
  })
  if (!rows.length) return { codes: [], totalRows: 0, table: null }

  let best = null
  for (const row of rows) {
    const codes = row.codes ? Array.from(row.codes) : []
    const hit = want.length ? want.filter((c) => row.codes && row.codes.has(c)).length : codes.length
    if (!best) { best = { row, codes, hit }; continue }
    if (hit > best.hit) { best = { row, codes, hit }; continue }
    if (hit === best.hit && row.distanceMeters < best.row.distanceMeters - 1e-6) best = { row, codes, hit }
  }
  return { codes: best ? best.codes : [], totalRows: rows.length, table: best?.row?.table || null }
}
