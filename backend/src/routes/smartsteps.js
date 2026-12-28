import express from 'express'
import NodeCache from 'node-cache'
import { getDb } from '../models/database.js'
import { authenticate } from '../middleware/auth.js'
import { SMARTSTEPS_API_KEY } from '../config.js'
import { fetchWithTimeout, DEFAULT_HTTP_TIMEOUT_MS, SLOW_HTTP_TIMEOUT_MS } from '../utils/httpTimeout.js'
import { checkQuota, buildGateError } from '../utils/quotaGate.js'
import { parsePopulation1001 } from '../utils/unicomPopulation.js'
import { checkIfDataIsEmpty } from '../utils/unicomEmpty.js'
import { UNICOM_REPORT_RADII } from '../utils/siteSelectConfig.js'
// 🔴 v1.13.457：账期只能问上游（免费探测），⛔ 别再在这里写「当前月 − N」的日历推算
import { resolveLatestCityMonth, fetchCityMonths, checkCityMonth, cityMonthLabel, normalizeCityMonth } from '../utils/unicomMonth.js'
// 🔴 v1.13.464：同账号付费取数串行队列（业主 12-07 拍板 A 口径）
import { runExclusive, userQueueKey } from '../utils/userQueue.js'
// v1.13.506：跨账号邻近复用（同月+同半径+按半径缩放容差+服务码覆盖；静默复用）
// v1.13.521：加 AOI/POI 锚点（findNearbyReuse）与 1km 候补探针（findNearbyReuseDetailed）
import { findNearbyReuseDetailed } from '../utils/nearbyReuse.js'
// v1.13.526：跨月卖历史库存（只认 legacy_reports）—— 有货判定/月份选项/历史月兜底
import {
  historyMonthsNear,
  historyOffersNear,
  isHistoryInventoryMonth,
  hasHistoryInventoryNear,
  historyServicePlanNear,
  normalizeRadii
} from '../utils/historyInventory.js'

/** v1.13.529：历史库存归属判定用的调用者身份（username 缺失时回查 users 表，兼容旧 token） */
function historyViewerOf(req) {
  const id = Number(req.user?.id) || 0
  let username = String(req.user?.username || '').trim()
  if (!username && id) {
    try {
      username = String(getDb().prepare('SELECT username FROM users WHERE id = ?').get(id)?.username || '')
    } catch { /* 忽略 */ }
  }
  return { id, username }
}

/**
 * v1.13.533：账期闸门的“历史月候选”判定（/query 与 /population 共用）。
 *   · 探测成功且 wanted 在联通实测月列表里 ⇒ 实时月（candidate=false）；
 *   · wanted 不在实测月列表（含 ok:false 的明确拒绝）⇒ candidate=true；
 *   · 探测失败 fail-open（ok:true 但 months 为空/不含 wanted）且 wanted 是库存月 ⇒ candidate=true：
 *     ⛔ 不允许把历史月混进实时月路径（否则可能误调上游、且漏掉已购库存排除）。
 *   · wanted 为空 ⇒ 不进入（沿用补最新月原逻辑）。
 */
function historyMonthCandidate(monthCheck, rawMonth) {
  const wanted = normalizeCityMonth(rawMonth)
  if (!wanted) return { wanted: '', candidate: false }
  const months = Array.isArray(monthCheck?.months) ? monthCheck.months : []
  const inLiveList = months.some((m) => String(m?.value ?? m) === wanted)
  if (monthCheck?.ok !== false) {
    if (inLiveList) return { wanted, candidate: false }
    // 探测失败 fail-open：仅“确实配置了联通 Key”的环境才把库存月强制走历史月
    // （未配 Key 的本地/单测环境保持原有 fail-open，不改变既有调用方行为）
    return { wanted, candidate: !!SMARTSTEPS_API_KEY }
  }
  return { wanted, candidate: true }
}

const router = express.Router()

// 智慧足迹API配置
const SMARTSTEPS_CONFIG = {
  baseUrl: 'https://jm-odp.smartsteps.com/febs',
  apiKey: SMARTSTEPS_API_KEY,
  // 费用60元/次
  costPerQuery: 60
}

// Token缓存（10分钟有效期）
const tokenCache = new NodeCache({ stdTTL: 600, checkperiod: 120 })

/**
 * 初始化缓存表（v1.13.463：加 user_id / purchase_id，UNIQUE 带上归属）
 *
 * 🔴 缓存行的归属 = **当初谁付费调了上游产生这一行**：
 *    · 命中 `user_id = 我` ⇒ 自己付过钱 ⇒ 0 扣费（见 /query、fetchPointPopulation）
 *    · 命中别人的行（含 user_id=0）⇒ 别人的数据 ⇒ 照扣 1 次
 *    · `user_id = 0` 专门表示「对外 API(api_keys) 或 463 之前的遗留行」，
 *      ⛔ 不能用 NULL：SQLite 的唯一约束不把 NULL 当相等（NULL ≠ NULL），
 *      `INSERT OR REPLACE` 会每次都新增一行 ⇒ resale 每调一次上游表就长一行。
 *
 * ⚠️ 已有旧库的结构迁移在 `models/database.js::migrateSmartstepsCacheOwner()`（启动时跑）。
 *    这里的 `CREATE TABLE IF NOT EXISTS` 只负责「新库直接建对」，改不了已存在的旧表
 *    （SQLite 改不了 UNIQUE）；索引创建若失败由 catch 兜住，不影响请求路径。
 */
export function initCacheTable(db) {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS smartsteps_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL DEFAULT 0,
        center_lng REAL NOT NULL,
        center_lat REAL NOT NULL,
        radius INTEGER NOT NULL,
        city_month TEXT,
        services TEXT NOT NULL,
        result_data TEXT NOT NULL,
        purchase_id INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, center_lng, center_lat, radius, city_month, services)
      )
    `)
    // 创建索引
    db.exec(`CREATE INDEX IF NOT EXISTS idx_cache_lookup ON smartsteps_cache(user_id, center_lng, center_lat, radius, city_month, services)`)
  } catch (err) {
    console.error('初始化缓存表失败:', err)
  }
}

/** 坐标归一（5 位小数 ≈ 1 米）—— findCache / saveToCache / findAnyCache 必须同规则 */
function cacheKey(centerLng, centerLat, radius, cityMonth, services) {
  const precision = 100000
  return {
    lngKey: Math.round(Number(centerLng) * precision) / precision,
    latKey: Math.round(Number(centerLat) * precision) / precision,
    radius,
    cityMonth,
    servicesStr: Array.isArray(services) ? [...services].sort().join(',') : services
  }
}

/**
 * 查找**本人的**缓存行（含 purchase_id，供导出/跳履历）
 * @returns {{data:object, purchaseId:number|null}|null}
 */
export function findCacheRow(db, centerLng, centerLat, radius, cityMonth, services, userId) {
  try {
    const k = cacheKey(centerLng, centerLat, radius, cityMonth, services)
    const row = db.prepare(`
      SELECT result_data, purchase_id FROM smartsteps_cache
       WHERE user_id = ? AND center_lng = ? AND center_lat = ? AND radius = ?
         AND (city_month = ? OR (city_month IS NULL AND ? IS NULL))
         AND services = ?
    `).get(Number(userId) || 0, k.lngKey, k.latKey, radius, cityMonth, cityMonth, k.servicesStr)
    if (!row) return null
    // purchase_id 是"产生这行缓存的那笔购买"。履历可能被删（或迁移时为空）⇒
    // 必须校验存活，否则前端拿着死 id 去 /purchase/:id 会 404、导出也会失败。
    let pid = Number(row.purchase_id) || null
    if (pid) {
      // ⚠️ 必须带 excludeDistrictSql：商圈刷新写的行（store_type='district'、radius=NULL）
      //   不是"门店购买履历"，跳过去也是空页；顺带满足"店门口径读点必须排除商圈行"的守卫。
      const alive = db.prepare(`SELECT 1 AS x FROM purchases WHERE id = ? AND ${excludeDistrictSql('')}`).get(pid)
      if (!alive) pid = null
    }
    return { data: JSON.parse(row.result_data), purchaseId: pid }
  } catch (err) {
    console.error('查找本人缓存失败:', err)
    return null
  }
}

/**
 * 查找缓存数据（**只查本人的行**；兼容旧返回形状 = 纯 data）
 */
export function findCache(db, centerLng, centerLat, radius, cityMonth, services, userId) {
  const row = findCacheRow(db, centerLng, centerLat, radius, cityMonth, services, userId)
  return row ? row.data : null
}

/**
 * 查找**任意归属**的缓存行 —— 跨 owner 命中时省掉上游调用（但照样向当前用户计费 1 次）。
 * @returns {{data:object, ownerId:number}|null}
 */
export function findAnyCache(db, centerLng, centerLat, radius, cityMonth, services) {
  try {
    const k = cacheKey(centerLng, centerLat, radius, cityMonth, services)
    const row = db.prepare(`
      SELECT result_data, user_id FROM smartsteps_cache
       WHERE center_lng = ? AND center_lat = ? AND radius = ?
         AND (city_month = ? OR (city_month IS NULL AND ? IS NULL))
         AND services = ?
       ORDER BY user_id DESC
       LIMIT 1
    `).get(k.lngKey, k.latKey, radius, cityMonth, cityMonth, k.servicesStr)
    if (!row) return null
    return { data: JSON.parse(row.result_data), ownerId: Number(row.user_id) || 0 }
  } catch (err) {
    console.error('查找任意缓存失败:', err)
    return null
  }
}

/**
 * 保存数据到缓存
 * @param {number} userId    归属用户（0 = 对外 API / 遗留）
 * @param {number|null} purchaseId 产生这行的 purchases.id
 */
export function saveToCache(db, centerLng, centerLat, radius, cityMonth, services, resultData, userId = 0, purchaseId = null) {
  try {
    const k = cacheKey(centerLng, centerLat, radius, cityMonth, services)
    db.prepare(`
      INSERT OR REPLACE INTO smartsteps_cache
        (user_id, center_lng, center_lat, radius, city_month, services, result_data, purchase_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(Number(userId) || 0, k.lngKey, k.latKey, radius, cityMonth || null, k.servicesStr,
           JSON.stringify(resultData), purchaseId == null ? null : Number(purchaseId))

    console.log('数据已缓存')
  } catch (err) {
    console.error('保存缓存失败:', err)
  }
}

/**
 * 获取授权Token
 */
export async function getAuthorization() {
  // 先检查缓存
  const cachedToken = tokenCache.get('smartsteps_token')
  if (cachedToken) {
    return cachedToken
  }

  const url = `${SMARTSTEPS_CONFIG.baseUrl}/server/openApi/getAuthorization?key=${SMARTSTEPS_CONFIG.apiKey}`
  
  try {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json'
      }
    }, DEFAULT_HTTP_TIMEOUT_MS)

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`获取Token失败: ${response.status} ${errorText}`)
    }

    const data = await response.json()
    
    // 文档返回格式: { code: 200, data: "eyJhbGciOiJIUkZkJiQmJRd...." }
    if (data.code === 200 && data.data) {
      const token = data.data
      // JWT token 有效期约10分钟，提前1分钟过期
      tokenCache.set('smartsteps_token', token, 540)
      return token
    }
    
    throw new Error('Token响应异常: ' + JSON.stringify(data))
  } catch (error) {
    console.error('智慧足迹获取Token失败:', error)
    throw error
  }
}

/**
 * 转换坐标：GCJ-02 -> WGS84
 * @param {number} lng - GCJ-02 经度
 * @param {number} lat - GCJ-02 纬度
 * @returns {{lng: number, lat: number}} WGS84坐标
 */
function gcj02ToWgs84(lng, lat) {
  const PI = 3.1415926535897932384626
  const a = 6378245.0
  const ee = 0.00669342162296594323
  
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  
  const radLat = lat / 180.0 * PI
  let magic = Math.sin(radLat)
  magic = 1 - ee * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  
  dLat = (dLat * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * PI)
  dLng = (dLng * 180.0) / (a / sqrtMagic * Math.cos(radLat) * PI)
  
  const wgsLat = lat - dLat
  const wgsLng = lng - dLng
  
  return {
    lng: Math.round(wgsLng * 1000000) / 1000000,
    lat: Math.round(wgsLat * 1000000) / 1000000
  }
}

function transformLat(x, y) {
  const PI = 3.1415926535897932384626
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(y * PI) + 40.0 * Math.sin(y / 3.0 * PI)) * 2.0 / 3.0
  ret += (160.0 * Math.sin(y / 12.0 * PI) + 320 * Math.sin(y * PI / 30.0)) * 2.0 / 3.0
  return ret
}

function transformLng(x, y) {
  const PI = 3.1415926535897932384626
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += (20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0 / 3.0
  ret += (20.0 * Math.sin(x * PI) + 40.0 * Math.sin(x / 3.0 * PI)) * 2.0 / 3.0
  ret += (150.0 * Math.sin(x / 12.0 * PI) + 300.0 * Math.sin(x / 30.0 * PI)) * 2.0 / 3.0
  return ret
}

/**
 * 构建WKT格式
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @param {number} radius - 半径（米）
 */
export function buildCircleWkt(lng, lat, radius) {
  // 转换为WGS84
  const wgs = gcj02ToWgs84(lng, lat)
  // 智慧足迹使用 point(经度 纬度) 格式（空格分隔）
  return `point(${wgs.lng} ${wgs.lat})`
}

/**
 * 空数据判据已抽到 `utils/unicomEmpty.js`（v1.13.416）—— 与 `routes/resale.js` 共用同一份实现。
 *
 * 历史教训（改这里之前先读 unicomEmpty.js 的注释）：
 *   · 旧实现 `if (data.error) return false` ⇒ 上游 code=200 但带 error 时被判「有数据」⇒ 扣了配额没数据；
 *   · 旧实现把 `hour`/`day_type`/`date` 这类序号/日期字段当数据 ⇒ `{1005:[{hour:1,visit:0}]}` 也扣费。
 * ⛔ 不要在本文件再写一份：两份漂移的后果是「一个入口退款、另一个入口照扣」。
 */
export { checkIfDataIsEmpty }

/**
 * 获取Token（诊断用）
 *
 * 🔴 v1.13.438：**必须登录**。原先无鉴权 ⇒ 任何人 `curl /api/smartsteps/token`
 *   就能拿到真实联通 token，再直接拿去调上游 —— 等于把我们的付费额度公开出去。
 *   本项目**没有任何调用方**（前端/脚本都不用它），加 authenticate 零影响；
 *   留着是为了接正式 Key 时手动验通（`curl -H "Authorization: Bearer …"`）。
 *   ⛔ 不要把 token 打印进日志（本文件另有 `console.log('获取到Token:', …slice(0,20))`，
 *      只截前 20 字符，可接受；⛔ 别整串打）。
 */
router.get('/token', authenticate, async (req, res) => {
  try {
    const token = await getAuthorization()
    res.json({ token, cached: tokenCache.has('smartsteps_token') })
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
})

/**
 * 查询可用数据月份（免费，不占调用次数）
 * 联通 getData 数据通常滞后当前约2个月，正式查询前先用 getCityMonth 探测，
 * 避免选中无数据月份导致 60元/次 的无效调用。
 * 返回内部格式: [{ value: 'YYYYMM', label: 'YYYY年M月' }]，最新在前
 *
 * 🔴 v1.13.457：探测 + 归一化 + 6h 缓存全部下沉到 `utils/unicomMonth.js`。
 *    商圈刷新、精算兜底读的是**同一份缓存** —— 不会再出现
 *    「前端列表只有 9/10 月、后端却在查 11 月」这种前后不一致。
 */
router.get('/months', authenticate, async (req, res) => {
  try {
    const r = await fetchCityMonths({ force: req.query.force === '1' })
    if (!r.ok) throw new Error(r.error)
    // 🔴 v1.13.526：历史库存月（只认 legacy_reports）—— 只有传了点位 + 半径才返回，
    //    且**只列该点该半径 1km 内确有货、且不在上游可选月里的月份**（无货不出现、不让选）。
    //    不传点位（如选址精算）⇒ 恒为 []，不影响现有调用方。
    let historyMonths = []
    let historyOffers = []
    const withOffers = String(req.query.withOffers ?? '') === '1' || String(req.query.withOffers ?? '') === 'true'
    const lng = Number(req.query.lng)
    const lat = Number(req.query.lat)
    const radii = normalizeRadii(req.query.radii ?? req.query.radius ?? '')
    const pointOk = Number.isFinite(lng) && Number.isFinite(lat) && (lng !== 0 || lat !== 0)
    if (pointOk && (radii.length || withOffers)) {
      try {
        const live = new Set(r.months.map((m) => m.value))
        // v1.13.529：三张表并集 + 排除当前账号已购买过的库存（zensho 系互认）
        if (radii.length) {
          historyMonths = historyMonthsNear(getDb(), { lng, lat, radii, viewer: historyViewerOf(req) })
            .filter((m) => !live.has(m.value))
        }
        // v1.13.530：withOffers=1 时附带「任意半径档」的附近历史库存（仅用于提示，不改变同半径成交）
        if (withOffers) {
          historyOffers = historyOffersNear(getDb(), { lng, lat, viewer: historyViewerOf(req) })
            .filter((m) => !live.has(m.value))
        }
      } catch (e) {
        console.error('查询历史库存月份失败:', e.message)
      }
    }
    res.json({
      months: r.months,
      raw: r.raw,
      cached: r.cached,
      historyMonths,
      ...(withOffers ? { historyOffers } : {})
    })
  } catch (error) {
    console.error('获取数据月份失败:', error)
    res.status(500).json({ message: error.message })
  }
})

/**
 * 查询服务列表
 */
router.get('/services', (req, res) => {
  const services = [
    { code: '1001', name: '人口数量及基础属性', unit: '次', price: 0.1 },
    { code: '1002', name: '居住人口', unit: '次', price: 0.1 },
    { code: '1003', name: '工作人口', unit: '次', price: 0.1 },
    { code: '1004', name: '到访人口', unit: '次', price: 0.1 },
    { code: '1005', name: '每小时段人口流量', unit: '小时', price: 0.2 },
    { code: '1006', name: '人口属性分析', unit: '次', price: 0.15 },
    { code: '1007', name: '消费水平分布', unit: '次', price: 0.15 },
    { code: '1008', name: '年龄段分布', unit: '次', price: 0.1 },
    { code: '1009', name: '性别比例', unit: '次', price: 0.05 },
    { code: '1010', name: '收入水平分布', unit: '次', price: 0.15 },
    { code: '1011', name: '家庭状况分布', unit: '次', price: 0.1 },
    { code: '1012', name: '出行方式分布', unit: '次', price: 0.1 },
    { code: '1013', name: '居住地分布', unit: '次', price: 0.15 },
    { code: '1014', name: '工作地分布', unit: '次', price: 0.15 },
    { code: '1015', name: '工作日/周末对比', unit: '次', price: 0.2 },
    { code: '1016', name: '日均人流热度', unit: '次', price: 0.1 },
    { code: '1017', name: '月均人流热度', unit: '次', price: 0.15 },
    { code: '1018', name: '月到访频次', unit: '次', price: 0.1 },
    { code: '1019', name: '市外来源分布', unit: '次', price: 0.2 },
    { code: '1020', name: '省内来源分布', unit: '次', price: 0.15 },
    { code: '1021', name: '市内来源分布', unit: '次', price: 0.15 },
    { code: '1022', name: '停留时长分布', unit: '次', price: 0.1 },
    { code: '1023', name: '全量人口', unit: '次', price: 0.15 }
  ]
  
  res.json({ services })
})

/**
 * 生成模拟数据（用于测试，不消耗联通API配额）
 * 结构模仿真实智慧足迹API响应
 */
function generateMockData(services) {
  const mockDataSet = {
    '1001': { totalPopulation: Math.floor(Math.random() * 50000) + 5000 },
    '1003': { workingPopulation: Math.floor(Math.random() * 30000) + 3000 },
    '1005': { hourlyTraffic: Array.from({length: 24}, () => Math.floor(Math.random() * 2000) + 100) },
    '1006': { age_0_14: Math.floor(Math.random() * 5000) + 500, age_15_59: Math.floor(Math.random() * 20000) + 2000, age_60_plus: Math.floor(Math.random() * 3000) + 300 },
    '1007': { high: Math.floor(Math.random() * 3000) + 500, mid: Math.floor(Math.random() * 5000) + 1000, low: Math.floor(Math.random() * 2000) + 300 },
    '1008': { age_0_14: Math.floor(Math.random() * 5000) + 500, age_15_29: Math.floor(Math.random() * 8000) + 1000, age_30_44: Math.floor(Math.random() * 8000) + 1000, age_45_59: Math.floor(Math.random() * 5000) + 500, age_60_plus: Math.floor(Math.random() * 3000) + 300 },
    '1009': { male: Math.floor(Math.random() * 15000) + 2000, female: Math.floor(Math.random() * 15000) + 2000 },
    '1010': { high: Math.floor(Math.random() * 2000) + 200, mid_high: Math.floor(Math.random() * 3000) + 500, mid: Math.floor(Math.random() * 5000) + 1000, mid_low: Math.floor(Math.random() * 3000) + 500, low: Math.floor(Math.random() * 2000) + 200 },
    '1011': { single: Math.floor(Math.random() * 5000) + 500, couple: Math.floor(Math.random() * 5000) + 500, family_with_children: Math.floor(Math.random() * 8000) + 1000, family_elderly: Math.floor(Math.random() * 2000) + 200 },
    '1012': { car: Math.floor(Math.random() * 8000) + 1000, public_transport: Math.floor(Math.random() * 12000) + 2000, walk: Math.floor(Math.random() * 5000) + 500, bike: Math.floor(Math.random() * 3000) + 300 },
    '1013': { local: Math.floor(Math.random() * 20000) + 5000, other_city: Math.floor(Math.random() * 8000) + 1000, other_province: Math.floor(Math.random() * 5000) + 500 },
    '1014': { local: Math.floor(Math.random() * 20000) + 5000, other_city: Math.floor(Math.random() * 8000) + 1000, other_province: Math.floor(Math.random() * 5000) + 500 },
    '1015': { weekday: Math.floor(Math.random() * 30000) + 5000, weekend: Math.floor(Math.random() * 25000) + 4000 },
    '1016': { daily_avg: Math.floor(Math.random() * 3000) + 500 },
    '1017': { monthly_avg: Math.floor(Math.random() * 80000) + 10000 },
    '1018': { once: Math.floor(Math.random() * 5000) + 500, twice: Math.floor(Math.random() * 3000) + 300, three_plus: Math.floor(Math.random() * 2000) + 200 },
    '1019': { local: Math.floor(Math.random() * 15000) + 3000, other_city: Math.floor(Math.random() * 5000) + 500, other_province: Math.floor(Math.random() * 3000) + 300, other_country: Math.floor(Math.random() * 500) + 50 },
    '1020': { local: Math.floor(Math.random() * 15000) + 3000, other_city: Math.floor(Math.random() * 5000) + 500 },
    '1021': { local: Math.floor(Math.random() * 15000) + 3000, other_district: Math.floor(Math.random() * 5000) + 500 },
    '1022': { lt_30min: Math.floor(Math.random() * 5000) + 500, '30_60min': Math.floor(Math.random() * 4000) + 400, '1_2h': Math.floor(Math.random() * 3000) + 300, '2_4h': Math.floor(Math.random() * 2000) + 200, gt_4h: Math.floor(Math.random() * 1000) + 100 },
    '1023': { total: Math.floor(Math.random() * 100000) + 10000 }
  }

  const result = {}
  const codeList = Array.isArray(services) ? services : services.split(',')
  for (const code of codeList) {
    if (mockDataSet[code]) {
      result[code] = mockDataSet[code]
    }
  }
  return Object.keys(result).length > 0 ? result : mockDataSet['1001']
}

/**
 * 查询数据
 * 请求体: {
 *   centerLng: number,   // GCJ-02经度
 *   centerLat: number,  // GCJ-02纬度
 *   radius: number,      // 主要半径（米）—— **本次唯一真正取数的圆**
 *   radii: number[],     // 前端「4 个半径框填了哪些」的留痕；⛔ 不参与扣费、⛔ 不落库（v1.13.408）
 *   services: string[], // 服务编码数组，如 ['1001', '1005']
 *   cityMonth: string,  // 格式: '202403'，为空则用最新月份
 * }
 * 计费（v1.13.105 B1）：本次查询固定消耗 1 次上游 getData 调用。服务端自行计量，
 * 不接受客户端传入 quotaUsed（防改包 quotaUsed:0 绕过扣减），与 districts 硬编码 -1 对齐。
 */
router.post('/query', authenticate, async (req, res) => {
  // 从请求体获取参数（提到try外面供catch块访问）
  const {
    centerLng, centerLat, radius, radii, services, cityMonth, storeName, storeType, mock,
    // v1.13.521：P1 探针提示确认。allowNearReuseConfirm=true 表示前端支持「附近有存档」确认流程；
    //   acceptNearReuse=true 表示用户已确认（重发），允许以 1km 内候补成交。
    allowNearReuseConfirm, acceptNearReuse
  } = req.body

  // 数据库和配额变量（提到try外供catch访问）
  let db, available

  // 固定计费单位：1 次查询 = 1 次上游 getData 调用
  const QUOTA_UNIT = 1

  try {
    if (!centerLng || !centerLat || !radius) {
      return res.status(400).json({ message: '缺少必要参数: centerLng, centerLat, radius' })
    }
    
    if (!services || services.length === 0) {
      return res.status(400).json({ message: '请至少选择一个服务' })
    }
    
    // 面积校验（联通API要求 0.3~80 平方公里）
    const radiusKm = radius / 1000
    const area = Math.PI * radiusKm * radiusKm
    if (area < 0.3 || area > 80) {
      return res.status(400).json({
        message: `圆形面积 ${area.toFixed(2)} km² 超出允许范围（0.3~80 km²），请调整半径（建议 0.32~5.0 公里）`
      })
    }
    
    // 初始化数据库连接
    db = getDb()
    
    // 初始化缓存表（如果不存在）
    initCacheTable(db)
    
    // 🔴 v1.13.457：账期必须先过「联通实测月」这道闸（在缓存、配额之前）
    //    · 传空 ⇒ 补成最新实测月（前端「默认最新可用」才不是空话）
    //    · 传了上游没出数的月（如 202611）⇒ 400 直接挡掉，别白跑一趟上游
    //    · 探测失败 ⇒ fail-open 放行，不因免费接口故障挡死付费功能
    //
    // 🔴 v1.13.526：跨月卖历史库存（只认 legacy_reports，业主 16:05 拍板）
    //    · 上游可选月 → 原逻辑（实时月，不变）
    //    · 不在上游、但属于 legacy 库存月且该点该半径 1km 内确有货 → 历史月流程：
    //      sources 只查 legacy、仅允许 1001、绝不调上游；
    //    · 库存月但该点附近无货 → 400 history_no_inventory（0 扣费、0 写库、0 上游）
    //    · 其他 → 原 400 文案（联通暂无该月数据，可选…）
    const monthCheck = await checkCityMonth(cityMonth)
    let effectiveMonth = monthCheck.month
    let historyMonth = false
    let historyServices = null
    const historyViewer = historyViewerOf(req)
    // v1.13.533：探测失败 fail-open 时，只要 wanted 是库存月也必须走历史月（绝不当实时月/绝不调上游）
    const hmGate = historyMonthCandidate(monthCheck, cityMonth)
    if (hmGate.candidate) {
      if (!isHistoryInventoryMonth(db, hmGate.wanted)) {
        // 明确拒绝（联通实测月列表里没有）⇒ 原 400 文案；探测失败 fail-open 且非库存月 ⇒ 保持实时月放行
        if (!monthCheck.ok) {
          return res.status(400).json({ message: monthCheck.message, months: monthCheck.months })
        }
      } else {
        // v1.13.529：三张表（legacy / purchases / cache）都算历史库存；已归属当前账号的不算、不放行
        if (!hasHistoryInventoryNear(db, { lng: centerLng, lat: centerLat, radius, cityMonth: hmGate.wanted, viewer: historyViewer })) {
          return res.status(400).json({
            success: false,
            code: 'history_no_inventory',
            message: `该位置附近没有 ${cityMonthLabel(hmGate.wanted)}的历史库存，本次未消耗配额`,
            months: monthCheck.months
          })
        }
        effectiveMonth = hmGate.wanted
        historyMonth = true
      }
    }

    const serviceList = Array.isArray(services)
      ? services.map(String)
      : String(services).split(',').map((s) => s.trim()).filter(Boolean)

    // 🔴 v1.13.529（业主 2026-12-26 10:16 拍板 B+C）：历史月放开多码 ——
    //   按该点该月附近最合适的存档（legacy 仅 1001；purchases/cache 可含 14~22 码）裁剪交付范围：
    //     · 与 requested services 有交集 ⇒ 只交付交集内的码（绝不调上游）；
    //     · 交集为空 ⇒ 400 history_no_service（0 扣费、0 写库）。
    if (historyMonth) {
      const plan = historyServicePlanNear(db, {
        lng: centerLng, lat: centerLat, radius, cityMonth: effectiveMonth,
        viewer: historyViewer, wantCodes: serviceList
      })
      const eff = serviceList.filter((c) => plan.codes.includes(c))
      if (!eff.length) {
        return res.status(400).json({
          success: false,
          code: 'history_no_service',
          message: `该位置附近 ${cityMonthLabel(effectiveMonth)}的历史库存不含所选服务，本次未消耗配额`,
          months: monthCheck.months
        })
      }
      historyServices = eff
    }

    // 🔴 v1.13.464（A 口径）：同账号付费取数**串行**。
    //   缓存检查必须在队列**内部** —— 两人同店同半径并发时，先到的还没写缓存，
    //   后到的若在队列外查就照样 miss ⇒ 各调一次上游、各扣 1 次，
    //   而 saveToCache 是 INSERT OR REPLACE、唯一键含 user_id ⇒ 只留 1 行，付两次只得一份数据。
    return await runExclusive(userQueueKey(req.user), async () => {

      // ── 缓存（v1.13.463：先查本人，再查他人）────────────────────────────────
      // · 本人命中 ⇒ 这份数据是我付过钱取的 ⇒ **0 扣费**、不写新履历，
      //   并把产生它的 `purchases.id` 带回去（导出报表/跳履历要靠它）。
      // · 他人命中 ⇒ 省掉一次上游调用（省平台成本），但**照样扣 1 次**，
      //   在那个事务里写我自己的履历与缓存行 —— 下次我自己命中就是 0 扣费。
      // · 都没有 ⇒ 调上游（原链路）。
      // ⚠️ 与 v1.13.381 的关系：那条「缓存不是免单凭据」的口径被**收窄**为
      //   「别人的缓存不是免单凭据，自己的是」—— 业主 12-07 拍板 C 口径。
      const me = Number(req.user?.id) || 0
      const ownCache = findCacheRow(db, centerLng, centerLat, radius, effectiveMonth,
        historyMonth ? historyServices : services, me)
      if (ownCache) {
        console.log(`[cache] 命中本人 #${me} 的历史取数，0 扣费`)
        return res.json({
          success: true,
          fromCache: true,
          cacheOwner: 'self',
          wkt: buildCircleWkt(centerLng, centerLat, radius),
          centerWgs: gcj02ToWgs84(centerLng, centerLat),
          data: ownCache.data,
          quotaUsed: 0,
          remainingQuota: null,
          purchaseId: ownCache.purchaseId,
          message: '这是我的历史取数结果，本次不再消耗配额'
        })
      }
      // 别人（或遗留/对外 API）的行：只用来省上游调用，计费照旧
      // v1.13.506：跨账号「邻近复用」—— 同月 + 同半径 + 距离 ≤ 按半径缩放容差 + 服务码被覆盖。
      //   A 买过的位置/月份，B 在容差内取数时不再调联通；B 照扣 1 次用户配额、写自己的履历与缓存。
      //   静默复用：不向 B 暴露来源账号/点位。同账号仍在上面 ownCache 分支 0 扣费、不在此列。
      // v1.13.521：findNearbyReuseDetailed 同时返回严格命中(match)与 1km 内候补(candidate)；
      //   acceptNearReuse=true（用户已确认）时才允许把候补当成交结果。
      const nearReuseInfo = await findNearbyReuseDetailed(db, {
        viewerId: me,
        lng: centerLng,
        lat: centerLat,
        radius,
        cityMonth: effectiveMonth,
        // v1.13.529：历史月用裁剪后的服务码（放开多码）；实时月仍用完整请求服务码
        wantCodes: historyMonth ? historyServices : serviceList,
        storeName: storeName || '',
        acceptConfirm: acceptNearReuse === true,
        // v1.13.529：历史月三张表全开（sources 不限定），并排除已归属当前账号的库存行
        //   （本人 / zensho 系互认）；实时月不传这两个选项，行为与 526 前一致。
        excludeViewerOwned: historyMonth,
        viewer: historyMonth ? historyViewer : undefined,
        // v1.13.533：历史月跳过 purchases 多半径行（无法确定实际取数圆 ⇒ 宁可不用）
        singleRadiusOnly: historyMonth
      })
      const nearReuse = nearReuseInfo.match

      // 无缓存，继续检查配额（v0.9 P0：统一走授权闸门 —— 物理池 + 成员授权额度）
      // 🔴 v1.13.506：命中邻近复用时本次不打上游 ⇒ 不占物理池（池=0 仍可成交，业主拍板）；
      //    但 B 自己的授权余额照查、照扣（446 不许透支口径不变）。
      // 🔴 v1.13.529（业主 2026-12-26 10:16）：仅 admin 账号测试历史库存时免扣配额
      //   （仍写履历与缓存、quota_used=0；其他账号照扣 1 次、不扣平台池）
      const adminFreeHistory = historyMonth && req.user?.role === 'admin'
      const gate = adminFreeHistory
        ? checkQuota(db, req.user?.id, 0, { role: req.user?.role, skipPool: true })
        : checkQuota(db, req.user?.id, QUOTA_UNIT, { role: req.user?.role, skipPool: !!nearReuse })
      available = gate.pool

      if (!gate.ok) {
        const err = buildGateError(gate)
        return res.status(err.status).json(err.body)
      }
    
      // Mock 模式：跳过联通API调用，返回模拟数据（不消耗配额，方便测试）
      if (mock) {
        console.log('[Mock] 模式开启，返回模拟数据')
        const mockResult = generateMockData(services)
        return res.json({
          success: true,
          refunded: false,
          mock: true,
          wkt: buildCircleWkt(centerLng, centerLat, radius),
          centerWgs: gcj02ToWgs84(centerLng, centerLat),
          data: mockResult,
          quotaUsed: 0,
          remainingQuota: available,
          message: '模拟数据（测试模式，不消耗配额）'
        })
      }

      // v1.13.521（P1 探针提示确认）：没有自动命中任何锚点，但 1km 内有同月同半径同服务覆盖的存档
      //   ⇒ **不静默成交**（圆心偏移/跨店口径差异较大，必须用户知情）：不调上游、不扣费、不写库，
      //   回 near_reuse_confirm + 候选摘要（只含距离/半径/月份，⛔ 不含来源账号/门店/数据本身）。
      //   仅当调用方显式声明 allowNearReuseConfirm 才走这里（旧前端/批量/对外调用完全不受影响）；
      //   用户确认后前端带 acceptNearReuse:true 重发，会走上面的 nearReuse（matchType=confirm）。
      if (!nearReuse && !acceptNearReuse && allowNearReuseConfirm === true && nearReuseInfo.candidate) {
        const c = nearReuseInfo.candidate
        return res.json({
          success: false,
          code: 'near_reuse_confirm',
          // v1.13.525：业主拍板文案改为「附近有该月历史数据」（不再用「存档」字样，与历史库存口径统一）
          message: `附近有该月历史数据：该位置附近 ${Math.round(c.distanceMeters)} 米有 ${cityMonthLabel(c.cityMonth) || c.cityMonth}的数据（半径 ${c.radius} 米），使用它需消耗 1 次配额`,
          nearReuseCandidate: {
            distanceMeters: Math.round(c.distanceMeters),
            radius: c.radius,
            cityMonth: c.cityMonth
          },
          fromCache: false,
          quotaUsed: 0,
          remainingQuota: available
        })
      }

      // 🔴 v1.13.526：历史月绝不调上游 —— 未命中任何锚点（且未走上面的候补确认）⇒
      //   直接回 history_no_inventory，0 扣费、0 写库、0 上游（兜底；正常前端不会出现这种请求）。
      if (historyMonth && !nearReuse) {
        return res.status(400).json({
          success: false,
          code: 'history_no_inventory',
          message: `该位置附近没有 ${cityMonthLabel(effectiveMonth)}的历史库存，本次未消耗配额`,
          quotaUsed: 0,
          remainingQuota: available
        })
      }

      // 构建polygons参数（point格式：point(经度 纬度)）
      const wkt = buildCircleWkt(centerLng, centerLat, radius)

      let result = null
      let querySuccess = false

      if (nearReuse) {
        // v1.13.506：邻近复用（A 买过的位置/月份，B 命中容差内）—— 不打上游、省平台成本；
        // 下面事务照扣 B 1 次用户配额、写 B 自己的履历与缓存行；不扣 admin_quota 池。
        result = nearReuse.data
        querySuccess = true
        console.log(`[near-reuse] #${me} 复用附近已购 table=${nearReuse.table}#${nearReuse.id} dist=${nearReuse.distanceMeters.toFixed(1)}m match=${nearReuse.matchType || 'nearby'}`)
      } else {
        // 构建请求 - 根据联通API格式
        const requestBody = {
          codes: Array.isArray(services) ? services.join(',') : services,
          cityMonth: effectiveMonth,
          radius: radius,
          polygons: wkt  // 直接使用point格式
        }

        console.log('智慧足迹查询请求:', JSON.stringify(requestBody, null, 2))

        // 先获取授权Token
        const token = await getAuthorization()
        console.log('获取到Token:', token ? `${token.substring(0, 20)}...` : 'null')

        // 调用智慧足迹API（需带Token）
        const response = await fetchWithTimeout(`${SMARTSTEPS_CONFIG.baseUrl}/server/openApi/getData`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'authorization': token
          },
          body: JSON.stringify(requestBody)
        }, SLOW_HTTP_TIMEOUT_MS)

        if (!response.ok) {
          const errorText = await response.text()
          console.error('智慧足迹API错误:', response.status, errorText)
          result = { error: `API调用失败: ${response.status}` }
        } else {
          const apiResponse = await response.json()
          // 解析返回的数据结构
          if (apiResponse.code === 200) {
            result = apiResponse.data
            querySuccess = true
            console.log('智慧足迹查询成功')
          } else {
            result = { error: `API返回错误码: ${apiResponse.code}` }
            console.error('智慧足迹API返回错误:', apiResponse)
          }
        }
      }
    
      // 检测返回数据是否全为0/空（需要返还配额）
      const isEmptyData = !querySuccess ? true : checkIfDataIsEmpty(result)
    
      // 实际扣减的配额（查询失败或空数据时为0；v1.13.529：admin 测试历史库存免配额=0）
      let actualQuotaUsed = isEmptyData ? 0 : (adminFreeHistory ? 0 : QUOTA_UNIT)
    
      // 落库+扣配额+写缓存 → 事务化：三者要么全部生效，要么全部回滚，
      // 杜绝"有履历没扣配额 / 扣了配额没履历"的中间不一致状态（方案A, v1.13.86）
      let purchaseId = null
      try {
        db.beginTx()
        try {
          const recordStatus = (querySuccess && !isEmptyData) ? 'active' : 'failed'
          const insertResult = db.prepare(`
            INSERT INTO purchases (
              user_id, store_name, store_type, center_lng, center_lat, radius,
              city_month, quota_used, status, result_data, reuse_source
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            req.user.id,
            storeName || '',
            storeType || '',
            centerLng,
            centerLat,
            // 🔴 v1.13.408：**只写本次真正取数的那一个圆**。
            //   老实现写的是 `radii`（用户填的全部半径），但上游请求体只有一个 `radius`
            //   （见上面 requestBody）—— 记录写着「买了 500/1000/1500 三档」，
            //   实际只有 500 米那一份数据。两个后果都很硬：
            //     ① 履历半径列对不上账（显示多档、实际一档）；
            //     ② `/api/smartsteps/population` 的复用判据是「同半径」，
            //        按 1500 米做立项报告会被判「已购可复用」⇒ 拿 500 米的数据当 1500 米用
            //        （面积差 9 倍）。
            //   ⇒ 记录口径必须等于扣费口径：一个圆 = 一次配额 = 一行 purchases。
            JSON.stringify([radius]),
            effectiveMonth,
            actualQuotaUsed,
            recordStatus,
            JSON.stringify({ querySuccess, apiResult: result, refunded: isEmptyData }),
            // v1.13.507：留痕「这单是不是跨账号邻近复用」（管理端用户管理统计「复用次数」用）。
            //   NULL = 真调上游 / 失败单；'near' = 邻近复用成交（506）；
            //   'legacy' = 命中 legacy_reports 历史库存（v1.13.524；计数同样计入，另可单独审计）。静默复用的对外响应口径不变。
            nearReuse ? (nearReuse.table === 'legacy' ? 'legacy' : 'near') : null
          )
          purchaseId = insertResult.lastInsertRowid

          // 仅在查询成功且非空数据时扣减配额和缓存（与 INSERT 同事务，任一步失败整体回滚）
          if (querySuccess && !isEmptyData) {
            // 🔴 v1.13.464（B 口径）：**条件扣减**。原先是无条件 `- 1`，而闸门
            //   `checkQuota` 只读不占 —— 跨账号并发时两个都读到「剩 1」并放行，池被扣成负数，
            //   而池是与联通结算的**硬边界**（等于平台欠上游一次）。
            //   带上 `remaining_quota >= ?`：没扣到行（changes=0）就整笔回滚。
            //   ⚠️ 走到这里上游已经花掉一次（钱收不回），所以只可能发生在**跨账号**并发；
            //      同账号已被 v1.13.464 的串行队列挡住。
            // 🔴 v1.13.506：邻近复用命中（nearReuse）本次**没调上游 ⇒ 不扣池**（业主拍板），
            //   只扣 B 的用户配额（purchases.quota_used=1，闸门按 Σquota_used 计）；池=0 也可成交。
            if (!nearReuse) {
              const decremented = db.prepare(
                `UPDATE admin_quota SET remaining_quota = remaining_quota - ? WHERE id = 1 AND remaining_quota >= ?`
              ).run(QUOTA_UNIT, QUOTA_UNIT)
              if (!decremented.changes) {
                const raceErr = new Error('配额刚被其他操作用尽（并发），本次未扣费、未生成履历')
                raceErr.code = 'POOL_RACE'
                throw raceErr
              }
            }

            // 保存到缓存（自身内部失败仅记日志，不影响 purchases/配额一致性）。
            // v1.13.463：必须带**我的 user_id** 与本次 purchaseId —— 归属错了，
            // 下次自己命中就不免费、别人的命中反而免费（正好反过来）。
            saveToCache(db, centerLng, centerLat, radius, effectiveMonth,
              historyMonth ? historyServices : services, result, me, purchaseId)
          }
          db.commitTx()
        } catch (txError) {
          try { db.rollbackTx() } catch (rollbackError) {
            console.error('事务回滚失败:', rollbackError)
          }
          throw txError
        }
      } catch (dbError) {
        // 🔴 v1.13.464：条件扣减没扣到（跨账号并发把池用尽）⇒ 必须**如实拒绝**。
        //   若按下面的"未扣费"路径返回 200，就等于池已经空了还白送一份数据。
        //   兜底已经取回的上游数据只能丢弃 —— 这是池见底时唯一诚实的选择。
        if (dbError?.code === 'POOL_RACE') {
          console.error(`[POOL_RACE] 池在取数期间被用尽，本次不交付 store=${storeName || ''} radius=${radius}`)
          return res.status(409).json({
            success: false,
            code: 'pool_race',
            message: dbError.message,
            quotaUsed: 0,
            remainingQuota: 0
          })
        }
        // 事务整体失败：履历未写、配额未扣（已回滚），对外按"实际扣减0"返回，保持与购买履历/对账口径一致
        console.error(`记录配额使用失败(事务已回滚，未扣配额) store=${storeName || ''} radius=${radius}:`, dbError)
        purchaseId = null
        actualQuotaUsed = 0
      }
    
      // 返回结果（包含扣减后的配额，空数据时返还）
      res.json({
        success: querySuccess,
        refunded: isEmptyData,
        fromCache: false,                       // v1.13.463：只表示「未扣费」，跨 owner 复用不算
        // v1.13.508：产品要求 B 完全无感 ⇒ 邻近复用也返回 'fresh'（与真调上游逐字段一致）。
        //   ⛔ 不再返 'other'：前端「复用已有缓存 N 次（已计费 1 次/次）」提示因此不再出现，
        //   复用点归入「新取数」（扣费金额/次数仍正确：照扣 1 次、前端 paidCount 口径不变）。
        cacheOwner: 'fresh',
        wkt: wkt,
        centerWgs: gcj02ToWgs84(centerLng, centerLat),
        data: result,
        quotaUsed: actualQuotaUsed,
        // 🔴 v1.13.463：原先无条件返 `available`（= 扣费**前**的池值），成功时前端照抄会多显示 1 次。
        //   口径：没扣费（空数据/失败）才用扣前值，成功必须是扣后值。
        //   v1.13.508：邻近复用也按「扣后值」返回（与真调上游一致，B 无感）；真实池未扣（展示口径）。
        remainingQuota: isEmptyData
          ? available
          : Math.max(0, Number(available) - Number(actualQuotaUsed)),
        purchaseId: purchaseId || null  // 本次查询产生的记录ID（供导出报表使用）
      })
    })
  } catch (error) {
    console.error('智慧足迹查询失败:', error)
    res.status(500).json({ 
      message: error.message,
      // 🔴 v1.13.463：原先硬编码 `QUOTA_UNIT`。走到这里时代码几乎必然还没进扣费事务
      //   （扣费与落库同事务，异常在事务前/中 ⇒ 已回滚）⇒ 声明"消耗 1 次"是撒谎。
      //   前端三入口当前不读这个字段，但别让将来对账的人踩坑。
      quotaUsed: 0,
      remainingQuota: null  // 无法计算
    })
  }
})

/**
 * 转换坐标测试接口
 */
router.post('/convert', (req, res) => {
  const { lng, lat } = req.body
  if (!lng || !lat) {
    return res.status(400).json({ message: '缺少参数: lng, lat' })
  }
  
  const wgs = gcj02ToWgs84(lng, lat)
  res.json({
    input: { lng, lat, coord: 'GCJ-02' },
    output: { ...wgs, coord: 'WGS84' }
  })
})


// ============================================================================
// 报告用：按「点位 + 半径」取 1001 人口，**优先复用已购买数据**（v1.13.341）
// ----------------------------------------------------------------------------
// 业主 2026-11-09 定：报告人口改用收费的联通配额，且要与「我的门店」打通 ——
//   已为某个门店买过联通人口时，给同址点位做立项报告**不该重复付费**。
//
// ⚠️ 口径必须与「我的门店」一致：`point(lng lat)` + `radius`（圆），**不是**商圈面多边形。
//   两者 result_data 结构相同（都是 getData 返回的 `{ apiResult: { '1001': … } }`），
//   但覆盖范围完全不同 ⇒ ⛔ 绝不许拿半径数据冒充商圈面人口（报告里那栏叫"商圈人口"）。
//
// 取数优先级（v1.13.381 起 ② 不再是免费档）：
//   ① purchases        —— 同账号 + 同半径 + 坐标 10m 内 + status=active + 含 1001 ⇒ **0 费用**
//   ② smartsteps_cache —— 同坐标（5 位小数）+ 同半径 + services 含 1001
//                         ⇒ **照常扣 1 次，并写「本人」的 purchases**
//                         缓存只省平台的上游调用费，⛔ 不是免单凭据 ——
//                         否则 A 买过的点，B 落上去就能白拿数据（P3 实测发现，业主 11-19 拍板禁掉）
//   ③ 都没有 → 配额闸门 → 调联通（扣 1 次）→ 同事务写 purchases + cache
//
// 🔴 复用**不要求同月份**：已购数据就是那个月的事实，把 `dataMonth` 如实回传让用户自己判断
//   要不要刷新。强行要求同月等于"过期就重新收费"，那是坑用户。
// ============================================================================
// 🔴 v1.13.379：档位统一到 `siteSelectConfig.UNICOM_REPORT_RADII` —— 初步分析的
//    「升级取数」要按同一组档位做半径映射，两处各写一份必然漂移。
const REPORT_RADII = UNICOM_REPORT_RADII
// 🔴 `REUSE_TOL_M`（坐标容差 10m）与 `radiusIncludes`（purchases.radius 解析）已抽到
//    `utils/reuseKey.js` —— 批次 373 起 `routes/site-select.js::mergePurchasedPoints`
//    也要用同一份判据，且本模块在测试里会被整模块 mock：留在这里会变成 `undefined`
//    而静默失效（详见该文件头部注释）。这里 import 进来自己用，并原样 re-export
//    给历史调用方，避免任何 `from 'smartsteps.js'` 的老引用断掉。
import { REUSE_TOL_M, radiusIncludes } from '../utils/reuseKey.js'
export { REUSE_TOL_M, radiusIncludes }
// 🔴 v1.13.439：商圈刷新行（radius 为 NULL）不参与「已购点位复用」判定
import { excludeDistrictSql } from '../utils/purchaseScope.js'

/** 球面距离（米） */
function distMeters(lng1, lat1, lng2, lat2) {
  const R = 6371000
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

// 🔴 v1.13.457：这里原有的「本地推算最新月（当前月 − 1）」函数**已删除** —— 它算出的 202611
//    上游根本没有数据，智能选址「默认最新可用」会整轮跑空。
//    现在唯一口径是 `utils/unicomMonth.js::resolveLatestCityMonth()`：先问 getCityMonth，
//    问不到才回落「当前月 − 2」（与前端 recentLocalMonths 同口径）。

/**
 * 扣 1 次配额 + 写「本次请求账号」的 purchases —— 缓存命中与真调上游**共用同一段**。
 *
 * 🔴 为什么必须抽出来（v1.13.381）：`smartsteps_cache` 命中若照旧返回 `quotaUsed:0`，
 *    A 买过的位置 B 落上去就能白拿数据（P3 实测：B 探测 source=cache、不扣费、无履历）。
 *    业主 11-19 拍板：缓存只用来省平台的上游调用成本，**不是免单凭据**。
 *    ⚠️ v1.13.463 收窄：只对「别人的行」成立；自己的行由调用方直接 0 扣费返回，不经过这里。
 *    两处（缓存 / 上游）各写一遍「扣费 + 落库」必然漂移 —— 最怕漂成
 *    「扣了钱没写履历」或「写了履历没扣钱」，用户对不上账。
 *
 * @param {object} opts.gate     `checkQuota` 的成功结果（含 pool），必须在调用前拿到
 * @param {boolean} opts.cacheHit 数据来自**别人**的缓存 ⇒ 仍要给我自己写一份（v1.13.463 起）
 * @returns {{ok:true, remaining:number, purchaseId:number} | {ok:false, message:string}}
 *   🔴 v1.13.400 起回传 `purchaseId`：报告纸面的「查看全部标签」要跳「购买履历」中
 *      **本次真正用到的那条记录**（缓存/自购/复用三种来源各不相同，⛔ 不能按门店名猜）。
 */
function chargeAndRecord(db, user, opts = {}) {
  const { gate, lng, lat, radius, cityMonth, storeName, storeType, resultData, skipPool = false, reuseSource = null, quotaUsed = 1 } = opts
  // ⚠️ opts.cacheHit 保留在调用方签名里（历史语义），v1.13.463 起不再用它决定写不写缓存：
  //    无论数据来自别人的缓存还是上游，只要扣了我的钱，就必须给我自己留一份。
  // v1.13.506：skipPool=true ⇒ 邻近复用命中（本次没调上游）⇒ 不扣 admin_quota 池，只扣用户配额。
  const remaining = Number(gate?.pool) - (skipPool ? 0 : quotaUsed)
  let purchaseId = null
  db.beginTx()
  try {
    // 🔴 v1.13.464（B 口径）：条件扣减，与 /query 同一条铁律 —— 池是与联通结算的硬边界，
    //   `UPDATE` 必须自带 `remaining_quota >= 1`，否则跨账号并发会把池扣成负数。
    //   没扣到行 ⇒ 抛 POOL_RACE，由下面的 catch 转成 409（不交付数据、不写履历）。
    // 🔴 v1.13.506：skipPool（邻近复用）跳过池扣减，池=0 也能按 B 自己的额度成交。
    if (!skipPool) {
      const decremented = db.prepare(
        `UPDATE admin_quota SET remaining_quota = remaining_quota - 1 WHERE id = 1 AND remaining_quota >= 1`
      ).run()
      if (!decremented.changes) {
        const raceErr = new Error('配额刚被其他操作用尽（并发），本次未扣费、未生成履历')
        raceErr.code = 'POOL_RACE'
        throw raceErr
      }
    }
    const ins = db.prepare(`
      INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius,
                             city_month, quota_used, status, result_data, reuse_source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      user.id, String(storeName || '').slice(0, 100), storeType || 'report',
      lng, lat, JSON.stringify([radius]),
      cityMonth, quotaUsed,
      JSON.stringify({ querySuccess: true, apiResult: resultData, refunded: false }),
      // v1.13.507：skipPool = 邻近复用命中（v1.13.506）⇒ 留痕 'near'（管理端统计「复用次数」）；
      //   v1.13.524：调用方可显式传 reuseSource（命中 legacy_reports 历史库存 ⇒ 'legacy'）；
      //   真调上游/其他复用路径 ⇒ NULL
      reuseSource || (skipPool ? 'near' : null)
    )
    purchaseId = Number(ins.lastInsertRowid) || null
    // v1.13.463：**我付了钱 ⇒ 必须给我自己留一份**（user_id=我 + 本次 purchaseId）。
    //   即便数据来自别人的缓存（cacheHit=true），这次也是我掏的钱，下次我命中要免费。
    //   旧实现 `if (!cacheHit)` 只在真调上游时写 ⇒ 跨 owner 复用后我付了钱却没有自己的行，
    //   下次同一圆又要扣一次 —— 与 C 口径直接矛盾。
    saveToCache(db, lng, lat, radius, cityMonth, '1001', resultData, user?.id, purchaseId)
    db.commitTx()
    return { ok: true, remaining, purchaseId }
  } catch (txErr) {
    try { db.rollbackTx() } catch { /* 忽略 */ }
    if (txErr?.code === 'POOL_RACE') {
      console.error(`[POOL_RACE][population] 池在取数期间被用尽，本次不交付 user=${user?.id} radius=${radius}`)
      return { ok: false, status: 409, code: 'pool_race', message: txErr.message }
    }
    console.error('[fetchPointPopulation] 落库失败:', txErr.message)
    return { ok: false, message: '人口数据已取到但落库失败，请重试' }
  }
}

/**
 * 报告取人口主端点。
 * POST /api/smartsteps/population  { lng, lat, radius, cityMonth?, storeName? }
 */
/**
 * 单点人口取数 —— **唯一实现**，报告（/population）与智能选址（/api/site-select）共用。
 *
 * v1.13.369 从 /population 的 handler 里原样抽出。为什么要抽：
 *   智能选址要对 30 个候选点各取一次人口，若再写一份「缓存 → 配额 → 联通 → 落库」，
 *   必然出现「/population 会复用已购数据、选址不会」这种口径漂移 —— 用户会看到同一点位
 *   在报告里 0 消耗、在选址里扣了 1 次。项目铁律：派生取数链路单一来源。
 *
 * 取数优先级：
 *   ① purchases        —— 同账号 + 同半径 + 坐标 10m 内 + status=active + 含 1001 ⇒ **0 费用**
 *   ②a smartsteps_cache（**本人的行**，同坐标 5 位小数 + services 含 1001）⇒ **0 费用**（own-cache）
 *   ②b 跨账号邻近复用（v1.13.506，findNearbyReuse）：同月 + 同半径 + 距离 ≤ 按半径缩放容差
 *                         + 服务码含 1001 ⇒ 不打上游，**照扣 1 次并写本人的 purchases/缓存**（fetchPointPopulation 口径下仅 ① 免费）
 *                         🔴 v1.13.508：对外响应（source/message/remainingQuota/probeOnly）与 ③ 真调上游逐字段一致 —— B 完全无感；
 *                            ⛔ 不许再返 source:'cache' 或「未重复调用联通」类文案（会暴露复用）
 *   ③ 都没有 → 配额闸门 → 调联通（扣 1 次）→ 同事务写 purchases + cache
 *
 * 🔴 同账号复用（①）**不要求同月份**：已购数据就是那个月的事实，把 dataMonth 如实回传让调用方判断
 *    要不要刷新。强行要求同月等于「过期就重新收费」，那是坑用户。
 * 🔴 跨账号邻近复用（②b，v1.13.506）**必须同月**（cityMonth 与候选行一致）：不同月的数据口径不同，
 *    拿 A 在别的月份买的结果顶 B 这个月的账期属于造数。targetMonth 为空（未指定账期）⇒ 不走 ②b。
 *
 * @returns {Promise<{ok:boolean, status?:number, body:object}>} 不直接写 res，便于批量串行调用
 */
export async function fetchPointPopulation(db, user, opts = {}) {
  // 🔴 v1.13.464（A 口径）：同一账号**串行**。缓存检查（① 复用已购 / ② 缓存）与配额闸门
  //   必须在队列**内部**重读 —— 放在外面排队就白排了：先到的那个还没写缓存/扣余额，
  //   后到的照样读到旧状态，两个都调上游、都扣费（同店同半径 ⇒ 付两次只得一份数据）。
  //   校验类分支（缺坐标/半径越界）也一起排队，开销是微秒级，换来语义简单。
  return runExclusive(userQueueKey(user), () => fetchPointPopulationLocked(db, user, opts))
}

async function fetchPointPopulationLocked(db, user, opts = {}) {
  const gLng = Number(opts.lng)
  const gLat = Number(opts.lat)
  const radius = Number(opts.radius)
  const storeName = String(opts.storeName || '').slice(0, 100)
  const storeType = String(opts.storeType || '').slice(0, 40)
  const probeOnly = !!opts.probeOnly
  // v1.13.526：历史库存月（只认 legacy_reports）—— 绝不调上游、不跨月借用自己的旧购买/旧缓存
  const historyMonth = opts.historyMonth === true
  /** v1.13.529：历史库存归属判定用的调用者身份（本人 / zensho 系互认） */
  const historyViewer = { id: Number(user?.id) || 0, username: String(user?.username || '').trim() }
  if (historyMonth && !historyViewer.username && historyViewer.id) {
    try {
      historyViewer.username = String(db.prepare('SELECT username FROM users WHERE id = ?').get(historyViewer.id)?.username || '')
    } catch { /* 忽略 */ }
  }
  /** v1.13.521：probeOnly 时回传的 1km 内候补摘要（不含数据/来源；无候补则不加字段） */
  let nearReuseCandidate = null

  if (!Number.isFinite(gLng) || !Number.isFinite(gLat) || !gLng || !gLat) {
    return { ok: false, status: 400, body: { message: '缺少有效坐标' } }
  }
  if (!Number.isFinite(radius) || radius <= 0) {
    return { ok: false, status: 400, body: { message: '缺少有效半径' } }
  }
  // 联通硬约束（与 /query 同一条）：圆面积必须落在 0.3~80 km²
  const areaKm2 = Math.PI * (radius / 1000) ** 2
  if (areaKm2 < 0.3 || areaKm2 > 80) {
    return { ok: false, status: 400, body: { message: `圆形面积 ${areaKm2.toFixed(2)} km² 超出允许范围（0.3~80 km²），请调整半径` } }
  }

  initCacheTable(db)

  // ── ① 复用已购买：同账号 + 同半径 + 10m 内 + 含 1001 ──────────────────
  //    ⚠️ v1.13.526：历史月不走 ① —— ① 不要求同月（会把别的月份的数据当历史月数据交付）
  if (!historyMonth) try {
    const box = 0.0003   // ≈33m 粗筛（1e-4 度≈11m），精确判定交给 haversine
    const rows = db.prepare(`
      SELECT id, store_name, radius, city_month, result_data, created_at, center_lng, center_lat
        FROM purchases
       WHERE user_id = ? AND status = 'active' AND result_data IS NOT NULL
         AND ${excludeDistrictSql('')}
         AND center_lat BETWEEN ? AND ? AND center_lng BETWEEN ? AND ?
       ORDER BY city_month DESC, id DESC
       LIMIT 200
    `).all(user.id, gLat - box, gLat + box, gLng - box, gLng + box)

    for (const row of rows) {
      if (!radiusIncludes(row.radius, radius)) continue
      // 坐标必须再精判一次 —— SQL 只做了矩形粗筛（±0.0003°）
      const lat2 = Number(row.center_lat)
      const lng2 = Number(row.center_lng)
      if (!Number.isFinite(lat2) || !Number.isFinite(lng2)) continue
      if (distMeters(gLng, gLat, lng2, lat2) > REUSE_TOL_M) continue

      const pop = parsePopulation1001(row.result_data)
      if (!pop) continue          // 那笔购买里没有 1001（只买了 1005 之类）⇒ 不算命中
      return {
        ok: true,
        body: {
          success: true,
          source: 'purchase',
          radius,
          population: pop,
          dataMonth: row.city_month || '',
          // v1.13.400：跳「购买履历」用 —— 复用时**必须给被复用的那条**，
          //   它可能是「我的门店」买的多服务码套餐（1005/1006/1009…），
          //   而不是本次报告只买 1001 的那条。
          purchaseId: Number(row.id) || null,
          reused: {
            purchaseId: row.id,
            storeName: row.store_name || '',
            purchasedAt: row.created_at || ''
          },
          quotaUsed: 0,
          message: '已复用该位置购买过的联通人口数据，本次未消耗配额'
        }
      }
    }
  } catch (e) {
    console.error('[fetchPointPopulation] 查询已购数据失败:', e.message)
  }

  // ── ② 缓存：按归属分两种（v1.13.463）───────────────────────────────
  //    · **本人的行** ⇒ 这份数据是我自己付过钱取的 ⇒ `quotaUsed:0`（source: own-cache）
  //    · **别人的行** ⇒ 省一次上游调用，但**照样扣 1 次**，并写我自己的履历与缓存行
  //    ⚠️ v1.13.381「缓存不是免单凭据」被**收窄**为「别人的缓存不是，自己的是」
  //       （业主 12-07 拍板 C 口径）。对外 API（resale，user_id=0）仍照扣 1，不受影响。
  try {
    const precision = 100000      // 与 findCache/saveToCache 同规则
    const lngKey = Math.round(gLng * precision) / precision
    const latKey = Math.round(gLat * precision) / precision
    const me = Number(user?.id) || 0
    const baseSel = `SELECT result_data, city_month, user_id, purchase_id FROM smartsteps_cache
                      WHERE center_lng = ? AND center_lat = ? AND radius = ?
                        AND services LIKE '%1001%'`
    // v1.13.526：历史月必须精确同月（不按「最新月」借用别的月份）
    const targetMonthForCache = String(opts.cityMonth || '').trim()
    const ownRow = historyMonth
      ? db.prepare(`${baseSel} AND user_id = ? AND city_month = ? ORDER BY id DESC LIMIT 1`)
          .get(lngKey, latKey, radius, me, targetMonthForCache)
      : db.prepare(`${baseSel} AND user_id = ? ORDER BY city_month DESC LIMIT 1`)
          .get(lngKey, latKey, radius, me)
    // v1.13.506：不再按「精确同坐标」查他人缓存（anyRow），改用 nearbyReuse 统一匹配
    //   （同月 + 同半径 + 按半径缩放容差 + 含 1001；来源覆盖 cache 与 purchases）

    if (ownRow) {
      const ownPop = parsePopulation1001(ownRow.result_data)
      if (ownPop) {
        const ownMonth = ownRow.city_month || ''
        // purchase_id 必须校验存活：履历被删后前端拿它去 /purchase/:id 会 404
        let ownPid = Number(ownRow.purchase_id) || null
        if (ownPid && !db.prepare(`SELECT 1 AS x FROM purchases WHERE id = ? AND ${excludeDistrictSql('')}`).get(ownPid)) ownPid = null
        if (probeOnly) {
          return {
            ok: true,
            body: {
              success: true,
              source: 'own-cache',
              radius,
              population: null,
              dataMonth: ownMonth,
              reused: null,
              quotaUsed: 0,
              message: '这是我的历史取数结果，取用不再消耗配额'
            }
          }
        }
        return {
          ok: true,
          body: {
            success: true,
            source: 'own-cache',
            radius,
            population: ownPop,
            dataMonth: ownMonth,
            // 0 扣费的单不写新履历 ⇒ 直接指向产生这行缓存的那笔购买
            purchaseId: ownPid,
            reused: null,
            quotaUsed: 0,
            message: '这是我的历史取数结果，本次不再消耗配额'
          }
        }
      }
    }

    // ── ②b 跨账号邻近复用（v1.13.506）────────────────────────────────
    //   A 买过的位置/月份，B 在「同半径 + 同月 + 距离 ≤ 按半径缩放容差」内取数 ⇒ 不打上游；
    //   B 照扣 1 次用户配额、写自己的履历/缓存；不扣平台 admin_quota 池（池=0 也可成交）。
    //   来源同时覆盖 smartsteps_cache 与 purchases（他人 active 历史购买）。
    //   静默复用：响应不暴露 A 的账号/点位（reused 仍为 null、purchaseId 是 B 本次自己的行）。
    const targetMonth = String(opts.cityMonth || '').trim()
    // v1.13.508：产品要求 B 完全无感 ⇒ probeOnly 命中邻近复用时⛔不再回 source:'cache'
    //   （旧实现会回「该位置已有可查数据…」文案，等于告诉 B 这里有别人的数据）。
    //   条件加 !probeOnly：probeOnly 直接跳过 ②b，落到下方全局 probeOnly 分支，
    //   返回与「没命中」完全一致的 source:'none'、population:null、quotaUsed:0。
    if (targetMonth) {
      // v1.13.521：AOI/POI 锚点 + 1km 候补。probeOnly 不成交，只把候补摘要带给调用方（同 508：source 仍 none）。
      const nearInfo = await findNearbyReuseDetailed(db, {
        viewerId: me, lng: gLng, lat: gLat, radius,
        cityMonth: targetMonth, wantCodes: ['1001'],
        storeName,
        acceptConfirm: false,
        // v1.13.529：历史月三张表全开（legacy/purchases/cache），并排除已归属当前账号的库存行
        excludeViewerOwned: historyMonth,
        viewer: historyMonth ? historyViewer : undefined,
        // v1.13.533：历史月跳过 purchases 多半径行
        singleRadiusOnly: historyMonth
      })
      if (probeOnly) {
        if (nearInfo.candidate) {
          nearReuseCandidate = {
            distanceMeters: Math.round(nearInfo.candidate.distanceMeters),
            radius,
            cityMonth: targetMonth
          }
        }
      } else if (nearInfo.match) {
        const near = nearInfo.match
        const pop = parsePopulation1001(near.data)
        if (pop) {
          // 真取数：不占物理池（skipPool），只扣 B 自己的用户配额；与上游共用 chargeAndRecord 落库
          // v1.13.529：仅 admin 测试历史库存时免扣配额（quota_used=0，仍写履历与缓存）
          const adminFree = historyMonth && user?.role === 'admin'
          const gate = adminFree
            ? checkQuota(db, user?.id, 0, { role: user?.role, skipPool: true })
            : checkQuota(db, user?.id, 1, { role: user?.role, skipPool: true })
          if (!gate.ok) {
            const err = buildGateError(gate)
            return { ok: false, status: err.status, body: err.body }
          }
          const rec = chargeAndRecord(db, user, {
            gate, lng: gLng, lat: gLat, radius, cityMonth: targetMonth,
            storeName, storeType, resultData: near.data, cacheHit: false, skipPool: true,
            quotaUsed: adminFree ? 0 : 1,
            reuseSource: near.table === 'legacy' ? 'legacy' : 'near'
          })
          // 🔴 v1.13.464：把 chargeAndRecord 的 status/code 透出去（POOL_RACE ⇒ 409），
          //   否则并发把池用尽时前端只看到 500「落库失败」，会误导成重试就好。
          if (!rec.ok) return { ok: false, status: rec.status || 500, body: { message: rec.message, ...(rec.code ? { code: rec.code } : {}) } }
          console.log(`[near-reuse] #${me} 复用附近已购 table=${near.table}#${near.id} dist=${near.distanceMeters.toFixed(1)}m match=${near.matchType || 'nearby'}（报告/选址口径 1001）`)
          // v1.13.508：产品要求 B 完全无感 ⇒ source / message / remainingQuota 与 ③ 真调上游逐字段一致
          //   （⛔ 不再返 'cache'、⛔ 文案不提「未重复调用联通」；真实平台池仍不扣、留痕 reuse_source 照写）。
          return {
            ok: true,
            body: {
              success: true,
              source: 'fresh',
              radius,
              population: pop,
              dataMonth: targetMonth,
              purchaseId: rec.purchaseId || null,
              reused: null,
              quotaUsed: adminFree ? 0 : 1,
              // 展示口径同 ③（池扣后值）；真实池在 chargeAndRecord(skipPool) 未扣
              remainingQuota: adminFree
                ? Number(rec.remaining ?? 0)
                : Math.max(0, Number(rec.remaining ?? 0) - 1),
              message: adminFree
                ? '已获取该月历史库存数据（管理员测试，不消耗配额）'
                : '已从联通获取人口数据（消耗 1 次配额）'
            }
          }
        }
      }
    }
  } catch (e) {
    console.error('[fetchPointPopulation] 查询缓存失败:', e.message)
  }

  // 只探测：命中就展示，没命中让调用方自己决定要不要花钱
  if (probeOnly) {
    const probeBody = {
      success: true,
      source: 'none',
      radius,
      population: null,
      dataMonth: '',
      reused: null,
      quotaUsed: 0
    }
    // v1.13.521：附近 1km 内有同月存档时可回候选摘要（仅距离/半径/月份）；无候选时不加字段（与旧响应逐字段一致）
    if (nearReuseCandidate) probeBody.nearReuseCandidate = nearReuseCandidate
    return { ok: true, body: probeBody }
  }

  // 🔴 v1.13.526：历史月绝不调上游 —— 未命中 legacy 库存（且非 probeOnly）⇒ 0 扣费、0 写库、直接无库存
  if (historyMonth) {
    return {
      ok: false,
      status: 400,
      body: {
        success: false,
        code: 'history_no_inventory',
        message: `该位置附近没有 ${cityMonthLabel(String(opts.cityMonth || '').trim())}的历史库存，本次未消耗配额`
      }
    }
  }

  // ── ③ 都没有：配额闸门 → 调联通（扣 1 次）───────────────────────────
  const gate = checkQuota(db, user?.id, 1, { role: user?.role })
  if (!gate.ok) {
    const err = buildGateError(gate)
    return { ok: false, status: err.status, body: err.body }
  }

  const cityMonth = String(opts.cityMonth || '') || await resolveLatestCityMonth()
  let result
  try {
    const token = await getAuthorization()
    const response = await fetchWithTimeout(`${SMARTSTEPS_CONFIG.baseUrl}/server/openApi/getData`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: token },
      body: JSON.stringify({
        codes: '1001',
        cityMonth,
        radius,
        polygons: buildCircleWkt(gLng, gLat, radius)
      })
    }, SLOW_HTTP_TIMEOUT_MS)
    if (!response.ok) throw new Error(`联通 API 调用失败: ${response.status}`)
    const api = await response.json()
    if (api.code !== 200 || !api.data) throw new Error(`联通返回错误: ${api.message || api.info || api.code}`)
    result = api.data
  } catch (e) {
    console.error('[fetchPointPopulation] 联通取数失败:', e.message)
    return { ok: false, status: 502, body: { message: '人口数据服务暂不可用，请稍后重试' } }
  }

  const pop = parsePopulation1001(result)
  if (!pop) {
    // 上游成功但没数据 ⇒ **不扣费**（与 /query 的"空数据返还配额"同口径）
    return { ok: false, status: 502, body: { message: '联通未返回可用人口数据（本次未消耗配额）' } }
  }

  // 扣费 + 写 purchases + 写 cache，同一事务（与 ② 缓存命中共用 chargeAndRecord）
  const rec = chargeAndRecord(db, user, {
    gate, lng: gLng, lat: gLat, radius, cityMonth,
    storeName, storeType, resultData: result, cacheHit: false
  })
  if (!rec.ok) return { ok: false, status: rec.status || 500, body: { message: rec.message, ...(rec.code ? { code: rec.code } : {}) } }

  return {
    ok: true,
    body: {
      success: true,
      source: 'fresh',
      radius,
      population: pop,
      dataMonth: cityMonth,
      purchaseId: rec.purchaseId || null,
      reused: null,
      quotaUsed: 1,
      remainingQuota: rec.remaining,
      message: '已从联通获取人口数据（消耗 1 次配额）'
    }
  }
}

/**
 * 报告取人口主端点（薄壳，v1.13.369 起全部逻辑在 fetchPointPopulation）。
 * POST /api/smartsteps/population  { lng, lat, radius, cityMonth?, storeName?, probeOnly? }
 */
router.post('/population', authenticate, async (req, res) => {
  const body = req.body || {}
  const radius = Number(body.radius)
  if (!REPORT_RADII.includes(radius)) {
    return res.status(400).json({ message: `半径只支持 ${REPORT_RADII.map((r) => r / 1000 + 'km').join(' / ')}` })
  }
  // 🔴 v1.13.457：账期先过「联通实测月」闸（空 ⇒ 补最新；列表外 ⇒ 400）
  const monthCheck = await checkCityMonth(body.cityMonth)
  let effectiveMonth = monthCheck.month
  let historyMonth = false
  // 🔴 v1.13.533：探测失败 fail-open 时库存月也不许当实时月（同 /query 口径）
  const hmGate = historyMonthCandidate(monthCheck, body.cityMonth)
  if (hmGate.candidate) {
    const db = getDb()
    if (!isHistoryInventoryMonth(db, hmGate.wanted)) {
      if (!monthCheck.ok) {
        return res.status(400).json({ message: monthCheck.message, months: monthCheck.months })
      }
    } else {
      // 🔴 v1.13.529：三张表都算历史库存；已归属当前账号的库存行（本人 / zensho 系）不算、不放行
      if (!hasHistoryInventoryNear(db, {
        lng: body.lng, lat: body.lat, radius, cityMonth: hmGate.wanted, viewer: historyViewerOf(req)
      })) {
        return res.status(400).json({
          success: false,
          code: 'history_no_inventory',
          message: `该位置附近没有 ${cityMonthLabel(hmGate.wanted)}的历史库存，本次未消耗配额`,
          months: monthCheck.months
        })
      }
      effectiveMonth = hmGate.wanted
      historyMonth = true
    }
  }

  const r = await fetchPointPopulation(getDb(), req.user, {
    lng: body.lng,
    lat: body.lat,
    radius,
    cityMonth: effectiveMonth,
    storeName: body.storeName,
    storeType: 'report',
    probeOnly: !!body.probeOnly,
    historyMonth
  })
  return res.status(r.ok ? 200 : (r.status || 500)).json(r.body)
})

export default router
