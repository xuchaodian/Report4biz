/**
 * 跨账号「邻近复用」匹配（v1.13.506；v1.13.520 店名锚点；v1.13.521 AOI/POI 锚点 + P1 探针确认；
 * v1.13.524 legacy_reports 旧报表库存来源）
 * ----------------------------------------------------------------------------
 * 业务目标（业主 2026-12-23）：A 用户购买过的位置与月份，B 用户在容差内请求时
 * 不再向联通重复请求，把 A 已购数据「重复销售」给 B —— 平台省一次上游成本，
 * B 照扣 1 次用户配额 ⇒ 销量与利润增长。
 *
 * ── 规则（业主拍板）────────────────────────────────────────────────────────
 *   · 跨账号（A ≠ B）；同账号仍走既有 10m 免费复用，不在此列
 *   · 同 city_month（同一数据月份）
 *   · 同半径（联通返回整圆汇总、无子网格，半径不同 = 另一个圆，⛔ 不可混用）
 *   · 服务码覆盖：A 买过的服务码 ⊇ B 本次请求的服务码（只回 B 要的字段）
 *   · 候选来源：`smartsteps_cache`（任何归属）+ `purchases`（active，非商圈行）
 *     + `legacy_reports`（v1.13.524 旧系统历史报表库存，**只有 1001**，无 user_id）
 *     —— 生产 purchases 1500+ 条而缓存仅百余条，只看缓存会漏掉绝大多数历史购买
 *
 * ── 费用口径（调用方负责）──────────────────────────────────────────────────
 *   命中后调用方仍按 1 次扣 B 的用户配额；**不扣平台 admin_quota 上游池**
 *   （本次没调上游）；池=0 时也允许成交（只校验 B 自己的授权额度）。
 *
 * ── 静默复用 ───────────────────────────────────────────────────────────────
 *   B 看到的是「自己的」取数结果：不返回 A 的账号/门店/点位，也不新增任何标记字段。
 *
 * ── 三级「自动命中」锚点（满足任一即成交，原硬约束一条不放宽）────────────────
 *   ① 几何容差（v1.13.506）：距离 ≤ nearReuseToleranceMeters(radius)
 *      （按半径缩放，上限 250m：320→32m、500→50m、2000→200m、≥2500→250m）
 *   ② 店名锚点（v1.13.520）：距离 ≤ 500m 且 店名相似度 ≥ 0.45（归一化后 2-gram Jaccard）
 *      实测：同商场/同店不同落点常差 40~110m；「龙湖天街吴泾店」vs「吴泾龙湖天街店」= 0.50 ✅
 *   ③ AOI/POI 锚点（v1.13.521）：距离 ≤ 500m 且 高德 AOI id 或 POI id 相同
 *      名字完全不同也能认；未配置高德 key / 查询失败 ⇒ 自动跳过（fail-open）
 *   名称/AOI「只是加分项不是必要条件」：几何容差内命中照旧（不管名字/地标）；
 *   同名或同地标但 > 500m 一律不命中（防同名错店/脏坐标）。
 *   候选带 store_name 的（`purchases`、`legacy_reports`）才走店名/AOI 锚点；
 *   `smartsteps_cache` 没有 store_name / 地标，仍只走几何容差。
 *   ⚠️ 边界：所有锚点都只在 `radiusIncludes`（同半径）成立时才生效 ——
 *      半径是整圆汇总，不同半径仍是两份数据。
 *
 * ── legacy_reports 历史库存（v1.13.524，业主 2026-12-25 拍板接入）────────────
 *   · 旧系统报表导入的 1001 库存（2392 圆，14 个无坐标圆 `center_lng/lat IS NULL` 跳过）；
 *   · 该表**只有 1001** ⇒ 请求服务码含其它码（如整套报告 14 码）自然不命中；
 *   · 该表**没有 user_id**（不归属任何现网账号）⇒ 恒为跨账号，`ownerId: 0`、`purchaseId: null`；
 *   · 其余判据与 purchases 完全一致：同 city_month、同 radius、几何容差 / 店名锚点 / AOI-POI 锚点 /
 *     1km 候补确认；命中后调用方照扣 B 1 次、不扣平台池、写 `reuse_source='legacy'`。
 *   ⚠️ 跨月闸门未动：只有「当前可选的账期」里能被查到（如 202609/202610 共 202 圆）。
 *
 * ── P1 探针提示确认（v1.13.521，业主 2026-12-25 拍板）────────────────────────
 *   四个锚点都没命中、但 **1km 内**有同月同半径同服务覆盖的存档时：
 *     · **不静默成交**（圆心偏移可能大于容差/跨店，数据口径差得多，必须用户知情）；
 *     · `findNearbyReuseDetailed` 返回 `{ match:null, candidate:{distanceMeters,radius,cityMonth} }`；
 *     · 调用方（`/query`）在请求带 `allowNearReuseConfirm` 且未带 `acceptNearReuse` 时
 *       回 `code:'near_reuse_confirm'`（不扣费、不写库、不调上游）；
 *     · 用户确认后前端带 `acceptNearReuse:true` 重发 ⇒ 调用方以 `acceptConfirm:true`
 *       再次匹配，按「候补」成交（`matchType:'confirm'`，照扣 1 次、不扣池、写 reuse_source='near'）。
 *   ⚠️ 演示/接口兼容：未显式声明 `allowNearReuseConfirm` 的调用方（旧前端 / 批量 / 测试）
 *      完全按原行为 —— 不命中就走上游，绝不会收到 `near_reuse_confirm`。
 *
 * ⚠️ v1.13.533（历史库存保守口径，业主 2026-12-28）：
 *   · legacy 空 `source_user` 对 zensho 系账号视为已购（隐藏/不放行），其他账号照常；
 *   · `singleRadiusOnly`：历史月跳过 purchases 多半径行（无法判定实际取数圆）。
 *
 * ⚠️ v1.13.534（历史月再收紧，业主 2026-12-28「选 A，一起修」）：
 *   · `strictToleranceOnly`（历史月专用）：**只认几何容差**（≤近邻容差 nearReuseToleranceMeters）——
 *     ⛔ 店名锚点（≤500m）、⛔ AOI/POI 锚点（≤500m，也不再发高德请求）、⛔ 1km 候补确认
 *     （`candidate` 恒 null、`acceptConfirm` 无效）；扫描窗收缩到 tol 本身。
 *   · 实时月（不传该选项）行为完全不变。
 *   · `/query` 与 `fetchPointPopulation` 两处对实时月也改传 `excludeViewerOwned:true` +
 *     `viewer`：本人 / zensho 系互认的库存行在**实时月**同样不得被邻近复用命中
 *     （否则「已购不卖」只覆盖历史月；实时月会落回上游重新取数，不交付自己的旧存档）。
 *
 * ⚠️ 本文件不 import 路由；只做纯查询与数据裁剪，便于两个取数入口共用同一份判据。
 */
import { parseRadii, radiusIncludes, nearReuseToleranceMeters } from './reuseKey.js'
import { unwrapApiResult } from './unicomPopulation.js'
import { excludeDistrictSql } from './purchaseScope.js'
import { getPlaceAnchor } from './placeAnchor.js'

const EARTH_RADIUS_M = 6371000
/** 服务码形态：四位且以 10 开头（1001~1023） */
const SERVICE_CODE_RE = /^10\d{2}$/

/**
 * 店名锚点常量（v1.13.520，业主 2026-12-25 拍板 P0）
 *   · 距离上限 500m：覆盖「同商场/同店不同落点」的实测偏移（常见 40~110m），
 *     同时充当「同城」约束（500m 内不可能跨城）。
 *   · 相似度阈值 0.45：实测词序调换 0.50、缺前缀 0.78~0.80 可过；
 *     不同分店（××路店 / 虹桥店）0.30~0.33 不过。
 */
export const NAME_ANCHOR_MAX_DIST_M = 500
export const NAME_SIM_THRESHOLD = 0.45

/** AOI/POI 锚点最大圆心距（v1.13.521，与店名锚点同口径：500m 兼作同城/同商圈约束） */
export const ANCHOR_MAX_DIST_M = 500
/** P1 探针提示确认的扫描半径：1km 内同月同半径存档可提示用户确认（不静默成交） */
export const CONFIRM_SCAN_M = 1000
/** 单次匹配最多对几个候选查高德地标（控成本/时延；按距离取最近几个） */
const ANCHOR_MAX_CANDIDATES = 3
/** 整组高德地标查询的总超时（超时按未命中继续走原链路） */
const ANCHOR_TOTAL_TIMEOUT_MS = 2500

/**
 * 门店名归一化：NFKC（全半角统一）→ 小写 → 去掉空白、标点、括号、符号。
 * ⚠️ 只做「格式归一」，不做词序重排 / 城市前缀剥离 —— 词序差异靠 2-gram 相似度吃。
 */
export function normalizeStoreName(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 字符 2-gram 集合（Array.from 保代理对安全） */
function nameBigrams(s) {
  const chars = Array.from(s)
  const set = new Set()
  for (let i = 0; i < chars.length - 1; i++) set.add(chars[i] + chars[i + 1])
  return set
}

/**
 * 门店名相似度（字符 2-gram Jaccard，0~1）：
 *   · 归一化后任一为空 ⇒ 0
 *   · 归一化后完全相等 ⇒ 1
 *   · 单字符名（无 2-gram）：相等才 1，否则 0
 * 🔴 不用字符集合 Jaccard：会把「龙湖天街吴泾店」和「龙湖天街虹桥店」判成 0.56（误配）。
 */
export function storeNameSimilarity(a, b) {
  const x = normalizeStoreName(a)
  const y = normalizeStoreName(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const A = nameBigrams(x)
  const B = nameBigrams(y)
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter)
}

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

/** Promise 加总超时（超时 ⇒ null；不中断底层 promise，仅不再等待） */
function withTimeout(promise, ms) {
  const p = Promise.resolve(promise).catch(() => null)
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
    timer.unref?.()
  })
  return Promise.race([p, timeout]).finally(() => { if (timer) clearTimeout(timer) })
}

/** 坐标去重 key（4 位小数） */
function coordKey(lng, lat) {
  return `${Number(lng).toFixed(4)},${Number(lat).toFixed(4)}`
}

/**
 * 历史库存归属判定（v1.13.529，业主 2026-12-26 10:16）：
 * 「已经购买过的历史库存」不再对本人显示/售卖。判据：
 *   · legacy_reports：`source_user` 等于本人用户名；或本人是 zensho 系账号（用户名 zensho*）且
 *     来源账号也是 zensho 系（旧报表就是 zensho 各公司下的订单，同系统互认「已买过」）；
 *   · purchases / smartsteps_cache：`user_id` 是本人；或本人 zensho 系且归属账号也是 zensho 系。
 * viewer: `{ id, username }`（username 大小写不敏感；缺失时只按 id 判）。
 */
export function viewerOwnsHistoryRow(row, viewer) {
  if (!row || !viewer) return false
  const vid = Number(viewer.id) || 0
  const uname = String(viewer.username || '').trim().toLowerCase()
  const viewerZensho = uname.startsWith('zensho')
  if (row.table === 'legacy') {
    const su = String(row.source_user || '').trim().toLowerCase()
    // v1.13.533：空 source_user（旧系统导入未填归属）对 zensho 系账号按「可能属于 zensho 旧订单」保守隐藏
    if (!su) return viewerZensho
    if (uname && su === uname) return true
    return viewerZensho && su.startsWith('zensho')
  }
  const ownerId = Number(row.owner_id) || 0
  const ownerName = String(row.owner_username || '').trim().toLowerCase()
  if (vid && ownerId === vid) return true
  return viewerZensho && ownerName.startsWith('zensho')
}

/** 统一对外输出（不透出内部坐标/店名） */
function toMatch(x, matchType) {
  return {
    table: x.table,
    id: x.id,
    ownerId: x.ownerId,
    purchaseId: x.purchaseId,
    distanceMeters: x.distanceMeters,
    data: x.data,
    dataMonth: x.dataMonth,
    matchType: matchType || x.matchType
  }
}

/**
 * 详细匹配结果：`{ match, candidate }`
 *   · `match`     —— 自动命中（nearby / storeName / aoi / poi）或确认后命中（confirm），
 *                    格式同 v1.13.520；未命中为 null
 *   · `candidate` —— 未自动命中、但 1km 内有同月同半径同服务覆盖的存档时的「最近候选」摘要
 *                    `{ distanceMeters, radius, cityMonth }`（**不含数据本身、不含来源账号/门店**）
 *                    ⚠️ 仅在无 `match` 时给；用于探针提示，不能直接当成交结果用
 *
 * @param {object} opts 同 findNearbyReuse
 * @param {boolean} [opts.acceptConfirm]  用户已确认使用 1km 内候补 ⇒ 允许以 matchType:'confirm' 成交
 * @param {boolean} [opts.singleRadiusOnly] 历史月保守口径：purchases 多半径行一律跳过（v1.13.533）
 * @param {boolean} [opts.strictToleranceOnly] 历史月 v1.13.534：只认几何容差（无店名/AOI-POI/1km 候补）
 * @param {Function} [opts.resolveAnchor] 测试可注入 `(lng,lat)=>Promise<{aoi,poi}|null>`；默认高德
 */
export async function findNearbyReuseDetailed(db, opts = {}) {
  const viewerId = Number(opts.viewerId)
  const lng = Number(opts.lng)
  const lat = Number(opts.lat)
  const radius = Number(opts.radius)
  const cityMonth = String(opts.cityMonth || '').trim()
  const want = Array.from(new Set((opts.wantCodes || []).map(String).filter(Boolean)))
  // v1.13.526：可限定候选来源（历史月只认 legacy_reports ⇒ 传 ['legacy']；
  //   不传 ⇒ 全部来源，现网同窗口行为不变）
  const sourcesOpt = Array.isArray(opts.sources) ? opts.sources.map(String) : null
  const useCache = !sourcesOpt || sourcesOpt.includes('cache')
  const usePurchases = !sourcesOpt || sourcesOpt.includes('purchases')
  const useLegacy = !sourcesOpt || sourcesOpt.includes('legacy')
  // v1.13.529：历史月排除「已归属当前账号」的库存行（本人 / zensho 系互认），
  //   与 historyInventory 的可售库存口径一致；非历史月路径不传这两个选项 ⇒ 行为不变。
  const excludeOwned = opts.excludeViewerOwned === true
  const viewer = opts.viewer && typeof opts.viewer === 'object' ? opts.viewer : null
  if (!viewerId || viewerId <= 0) return { match: null, candidate: null }
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(radius) || radius <= 0) {
    return { match: null, candidate: null }
  }
  if (!cityMonth || !want.length) return { match: null, candidate: null }

  const tol = nearReuseToleranceMeters(radius)
  if (!(tol > 0)) return { match: null, candidate: null }

  const viewerName = String(opts.storeName ?? '').trim().slice(0, 100)
  const hasName = !!normalizeStoreName(viewerName)
  // v1.13.534：历史月只认几何容差 ⇒ 忽略确认、扫描窗收缩到 tol、不走店名/AOI-POI 锚点、不出候补
  const strictTolOnly = opts.strictToleranceOnly === true
  const acceptConfirm = !strictTolOnly && opts.acceptConfirm === true
  // v1.13.533：历史月只接受单半径存档（多半径行无法判定实际取数圆，宁可跳过不猜）
  const singleRadiusOnly = opts.singleRadiusOnly === true
  const resolveAnchor = typeof opts.resolveAnchor === 'function' ? opts.resolveAnchor : getPlaceAnchor

  // v1.13.521：扫描窗一律 1km —— 严格命中只需 ≤tol / ≤500m，1km 内其余候选留给 P1 探针确认
  // v1.13.534：历史月（strictTolOnly）扫描窗 = tol，窗口外（容差外）的行完全不参与判定
  const scanDist = strictTolOnly ? tol : Math.max(CONFIRM_SCAN_M, tol)

  // 粗筛矩形：1° 纬度 ≈ 111.32km；经度按纬度余弦收窄；额外留 ~1m 余量
  const box = (dist) => {
    const dLat = dist / 111320 + 1e-5
    const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
    const dLng = dist / (111320 * cosLat) + 1e-5
    return { latMin: lat - dLat, latMax: lat + dLat, lngMin: lng - dLng, lngMax: lng + dLng }
  }
  const scanBox = box(scanDist)

  const strict = []
  const loose = []
  const aoiQueue = []

  // ① smartsteps_cache（含他人 / 遗留 user_id=0 行）—— 该表没有 store_name/地标，只走几何容差
  if (useCache) try {
    const rows = db.prepare(`
      SELECT c.id, c.user_id, c.center_lng, c.center_lat, c.radius, c.city_month, c.services, c.result_data, c.purchase_id,
             u.username AS owner_username
        FROM smartsteps_cache c LEFT JOIN users u ON u.id = c.user_id
       WHERE c.radius = ? AND c.city_month = ? AND c.user_id != ?
         AND c.center_lat BETWEEN ? AND ? AND c.center_lng BETWEEN ? AND ?
    `).all(radius, cityMonth, viewerId, scanBox.latMin, scanBox.latMax, scanBox.lngMin, scanBox.lngMax) || []
    for (const row of rows) {
      const d = metersBetween(lng, lat, row.center_lng, row.center_lat)
      if (!(d <= scanDist)) continue
      if (excludeOwned && viewer && viewerOwnsHistoryRow(
        { table: 'cache', owner_id: row.user_id, owner_username: row.owner_username }, viewer)) continue
      const data = extractServiceData(row.result_data)
      if (!data) continue
      const codes = serviceCodesOf(data)
      if (!want.every((c) => codes.has(c))) continue
      const entry = {
        table: 'cache',
        id: Number(row.id),
        ownerId: Number(row.user_id) || 0,
        purchaseId: row.purchase_id == null ? null : Number(row.purchase_id),
        distanceMeters: d,
        data: pickServiceData(data, want),
        dataMonth: row.city_month
      }
      if (d <= tol) strict.push({ ...entry, matchType: 'nearby' })
      else loose.push(entry)
    }
  } catch (e) {
    console.error('[nearbyReuse] 查询缓存候选失败:', e.message)
  }

  // ② purchases（历史购买；半径是 JSON 数组，逐行用 radiusIncludes 判）
  if (usePurchases) try {
    const rows = db.prepare(`
      SELECT p.id, p.user_id, p.center_lng, p.center_lat, p.radius, p.city_month, p.store_name, p.result_data,
             u.username AS owner_username
        FROM purchases p LEFT JOIN users u ON u.id = p.user_id
       WHERE p.status = 'active' AND p.city_month = ? AND p.user_id != ?
         AND p.result_data IS NOT NULL
         AND p.center_lat BETWEEN ? AND ? AND p.center_lng BETWEEN ? AND ?
         AND ${excludeDistrictSql('p')}
    `).all(cityMonth, viewerId, scanBox.latMin, scanBox.latMax, scanBox.lngMin, scanBox.lngMax) || []
    for (const row of rows) {
      if (singleRadiusOnly && parseRadii(row.radius).length !== 1) continue
      if (!radiusIncludes(row.radius, radius)) continue
      const d = metersBetween(lng, lat, row.center_lng, row.center_lat)
      if (!(d <= scanDist)) continue
      if (excludeOwned && viewer && viewerOwnsHistoryRow(
        { table: 'purchases', owner_id: row.user_id, owner_username: row.owner_username }, viewer)) continue
      // v1.13.520：几何容差内 → nearby；超容差再看「同名门店锚点」（≤500m + 相似度 ≥0.45）
      // v1.13.534：历史月（strictTolOnly）⛔ 不走店名锚点（容差外一律不命中）
      let matchType = ''
      if (d <= tol) matchType = 'nearby'
      else if (!strictTolOnly && hasName && d <= NAME_ANCHOR_MAX_DIST_M
        && storeNameSimilarity(viewerName, row.store_name) >= NAME_SIM_THRESHOLD) matchType = 'storeName'
      const data = extractServiceData(row.result_data)
      if (!data) continue
      const codes = serviceCodesOf(data)
      if (!want.every((c) => codes.has(c))) continue
      const entry = {
        table: 'purchases',
        id: Number(row.id),
        ownerId: Number(row.user_id) || 0,
        purchaseId: Number(row.id),
        distanceMeters: d,
        data: pickServiceData(data, want),
        dataMonth: row.city_month,
        // 以下为内部字段（锚点匹配用；toMatch 不透出）
        lng: Number(row.center_lng),
        lat: Number(row.center_lat)
      }
      if (matchType) strict.push({ ...entry, matchType })
      else if (!strictTolOnly) {
        loose.push(entry)
        if (d <= ANCHOR_MAX_DIST_M) aoiQueue.push(entry)
      }
    }
  } catch (e) {
    console.error('[nearbyReuse] 查询履历候选失败:', e.message)
  }

  // ③ legacy_reports（v1.13.524）：旧系统报表 1001 库存 —— 无 user_id（恒跨账号）、无坐标行跳过。
  //   走同一套锚点：容差内 → nearby；超容差 ≤500m 同名 → storeName；否则进 loose / aoiQueue。
  if (useLegacy) try {
    const rows = db.prepare(`
      SELECT id, center_lng, center_lat, radius, city_month, store_name, source_user, data
        FROM legacy_reports
       WHERE city_month = ? AND radius = ?
         AND center_lng IS NOT NULL AND center_lat IS NOT NULL
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
    `).all(cityMonth, radius, scanBox.latMin, scanBox.latMax, scanBox.lngMin, scanBox.lngMax) || []
    for (const row of rows) {
      if (Number(row.radius) !== radius) continue
      const d = metersBetween(lng, lat, row.center_lng, row.center_lat)
      if (!(d <= scanDist)) continue
      if (excludeOwned && viewer && viewerOwnsHistoryRow(
        { table: 'legacy', source_user: row.source_user }, viewer)) continue
      // v1.13.534：历史月（strictTolOnly）⛔ 不走店名锚点
      let matchType = ''
      if (d <= tol) matchType = 'nearby'
      else if (!strictTolOnly && hasName && d <= NAME_ANCHOR_MAX_DIST_M
        && storeNameSimilarity(viewerName, row.store_name) >= NAME_SIM_THRESHOLD) matchType = 'storeName'
      const data = extractServiceData(row.data)
      if (!data) continue
      const codes = serviceCodesOf(data)
      if (!want.every((c) => codes.has(c))) continue
      const entry = {
        table: 'legacy',
        id: Number(row.id),
        ownerId: 0,
        purchaseId: null,
        distanceMeters: d,
        data: pickServiceData(data, want),
        dataMonth: row.city_month,
        // 内部字段（锚点匹配用；toMatch 不透出）
        lng: Number(row.center_lng),
        lat: Number(row.center_lat)
      }
      if (matchType) strict.push({ ...entry, matchType })
      else if (!strictTolOnly) {
        loose.push(entry)
        if (d <= ANCHOR_MAX_DIST_M) aoiQueue.push(entry)
      }
    }
  } catch (e) {
    console.error('[nearbyReuse] 查询历史库存候选失败:', e.message)
  }

  // ④ AOI/POI 锚点（v1.13.521）：仅对「未命中 + 距 ≤500m」的 purchases / legacy 候选查高德地标，最多 3 个点
  if (aoiQueue.length) {
    const picked = []
    const seen = new Set()
    aoiQueue.sort((a, b) => a.distanceMeters - b.distanceMeters)
    for (const c of aoiQueue) {
      const k = coordKey(c.lng, c.lat)
      if (seen.has(k)) continue
      seen.add(k)
      picked.push(c)
      if (picked.length >= ANCHOR_MAX_CANDIDATES) break
    }
    const safeAnchor = async (x, y) => {
      try { return await resolveAnchor(x, y) } catch { return null }
    }
    const anchors = await withTimeout((async () => {
      const b = await safeAnchor(lng, lat)
      if (!b) return null
      const out = []
      for (const c of picked) {
        const a = await safeAnchor(c.lng, c.lat)
        if (a) out.push({ c, a })
      }
      return { b, out }
    })(), ANCHOR_TOTAL_TIMEOUT_MS)
    if (anchors && anchors.b) {
      for (const { c, a } of anchors.out) {
        let mt = ''
        const bAoi = anchors.b.aoi && anchors.b.aoi.id ? String(anchors.b.aoi.id) : ''
        const cAoi = a.aoi && a.aoi.id ? String(a.aoi.id) : ''
        const bPoi = anchors.b.poi && anchors.b.poi.id ? String(anchors.b.poi.id) : ''
        const cPoi = a.poi && a.poi.id ? String(a.poi.id) : ''
        if (bAoi && cAoi && bAoi === cAoi) mt = 'aoi'
        else if (bPoi && cPoi && bPoi === cPoi) mt = 'poi'
        if (!mt) continue
        const idx = loose.indexOf(c)
        if (idx >= 0) loose.splice(idx, 1)
        const { lng: _l, lat: _a, ...rest } = c
        strict.push({ ...rest, matchType: mt })
      }
    }
  }

  // 排序：距离近者优先 → 真实履历(purchases) > 历史库存(legacy) > 缓存(cache) → id 小者
  const tableOrder = (t) => (t === 'purchases' ? 0 : t === 'legacy' ? 1 : 2)
  const byNearest = (a, b) => {
    if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters
    const ta = tableOrder(a.table)
    const tb = tableOrder(b.table)
    if (ta !== tb) return ta - tb
    return a.id - b.id
  }

  if (strict.length) {
    strict.sort(byNearest)
    return { match: toMatch(strict[0]), candidate: null }
  }

  if (!loose.length) return { match: null, candidate: null }
  loose.sort(byNearest)
  const nearest = loose[0]
  const candidate = {
    distanceMeters: nearest.distanceMeters,
    radius,
    cityMonth
  }
  if (acceptConfirm) {
    return { match: toMatch(nearest, 'confirm'), candidate }
  }
  return { match: null, candidate }
}

/**
 * 兼容入口（v1.13.506~520 的调用方/测试）：只返回自动命中（或 acceptConfirm 后的确认命中）
 *
 * @param {object} opts 见 findNearbyReuseDetailed；另：
 * @param {string} [opts.storeName] B 的门店名（店名锚点用；空则只走几何/AOI/POI 锚点）
 * @returns {Promise<{ table:'cache'|'purchases'|'legacy', id:number, ownerId:number, purchaseId:number|null,
 *             distanceMeters:number, data:object, dataMonth:string,
 *             matchType:'nearby'|'storeName'|'aoi'|'poi'|'confirm' } | null>}
 */
export async function findNearbyReuse(db, opts = {}) {
  const { match } = await findNearbyReuseDetailed(db, opts)
  return match
}
