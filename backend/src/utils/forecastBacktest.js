/**
 * 销售预测 · 投后回测纯函数（v1.13.493 / I7）
 *
 * 口径（推荐默认，见 Report4biz_投后回测I7_实现清单_20261217.md）：
 *   ① 实际营收：年度精确记录（month=0 且 sales_band 为空）优先；否则满 12 个月的
 *      月度精确合计；未满 12 个月的月度行、仅「档位估值」行不计入主指标；
 *   ② 目标店：已开业（未合并）、有坐标、有面积、有完整年度销售；按最新完整年度
 *      取 1 行进入汇总（每店 1 行，不按同店多年重复计权）；
 *   ③ 偏差率 biasPct =（预测 − 实际）÷ 实际 × 100%，正 = 高估；
 *   ④ 命中率双展示：预测参考区间命中率 + 固定 ±20% 命中率（阈值可传）。
 *
 * 本文件不碰 DB / turf，便于单测钉住口径。
 */

export const BACKTEST_HIT_THRESHOLD = 20
export const BACKTEST_LIMIT_MAX = 20

function num(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function round2(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : null
}

function isExactRow(r) {
  return (r.sales_band == null || r.sales_band === '') && num(r.sales_amount) > 0
}

/**
 * 实际年度销售额聚合（store_sales 原始行 → 每店完整年度数组，按年份倒序）
 * @param {Array<{store_id:number, year:number, month:number, sales_amount:number, store_area?:number, sales_band?:string|null}>} salesRows
 * @returns {{byStore: Map<number, Array<{year:number, amount:number, area:number|null, source:'annual'|'monthly'}>>, bandYears:number, partialYears:number}}
 */
export function aggregateActuals(salesRows) {
  const raw = new Map()
  for (const r of salesRows || []) {
    const sid = Number(r && r.store_id)
    const year = Number(r && r.year)
    if (!sid || !year) continue
    if (!raw.has(sid)) raw.set(sid, new Map())
    const byYear = raw.get(sid)
    if (!byYear.has(year)) byYear.set(year, [])
    byYear.get(year).push(r)
  }
  const byStore = new Map()
  let bandYears = 0
  let partialYears = 0
  for (const [sid, byYear] of raw) {
    const actuals = []
    for (const [year, rows] of byYear) {
      // ① 年度精确记录优先（同年即使还有月度行也只用年度行，防双计）
      const annual = rows.find((r) => num(r.month) === 0 && isExactRow(r))
      if (annual) {
        actuals.push({
          year,
          amount: num(annual.sales_amount),
          area: num(annual.store_area) > 0 ? num(annual.store_area) : null,
          source: 'annual'
        })
        continue
      }
      // ② 年度行只有档位估值 ⇒ 不计入（真实金额未知）
      if (rows.some((r) => num(r.month) === 0 && r.sales_band != null && r.sales_band !== '')) {
        bandYears++
        continue
      }
      // ③ 月度：必须 1~12 月齐全且全为精确记录
      const monthly = rows.filter((r) => num(r.month) > 0)
      if (!monthly.length) continue
      const exact = monthly.filter(isExactRow)
      const monthSet = new Set(exact.map((r) => num(r.month)).filter((m) => m >= 1 && m <= 12))
      if (monthSet.size === 12) {
        const amount = exact.reduce((s, r) => s + num(r.sales_amount, 0), 0)
        if (amount > 0) {
          const areas = exact.map((r) => num(r.store_area)).filter((a) => a > 0)
          const area = areas.length ? areas.reduce((s, a) => s + a, 0) / areas.length : null
          actuals.push({ year, amount, area: area == null ? null : round2(area), source: 'monthly' })
          continue
        }
      }
      if (monthly.some((r) => r.sales_band != null && r.sales_band !== '')) bandYears++
      else partialYears++
    }
    actuals.sort((a, b) => b.year - a.year)
    byStore.set(sid, actuals)
  }
  return { byStore, bandYears, partialYears }
}

/**
 * 选出回测目标店（每店取最新完整年度 1 行；按最新年度销售额降序，最多 limit 家）
 * @returns {{targets:Array, excluded:{noSales:number,noArea:number,noCoord:number,overLimit:number}, eligibleStores:number}}
 */
export function selectBacktestTargets(markers, byStore, { limit = BACKTEST_LIMIT_MAX } = {}) {
  const cap = Math.max(1, Math.min(num(limit, BACKTEST_LIMIT_MAX) || BACKTEST_LIMIT_MAX, BACKTEST_LIMIT_MAX))
  const excluded = { noSales: 0, noArea: 0, noCoord: 0, overLimit: 0 }
  const cands = []
  for (const m of markers || []) {
    if (!m || m.store_type !== '已开业' || m.merged_into != null) continue
    const sid = Number(m.id)
    const actuals = byStore instanceof Map ? (byStore.get(sid) || []) : []
    if (!actuals.length) { excluded.noSales++; continue }
    if (!(num(m.latitude) != null && num(m.longitude) != null)) { excluded.noCoord++; continue }
    const latest = actuals[0]
    const area = num(latest.area) || num(m.store_area) || num(m.area) || 0
    if (!(area > 0)) { excluded.noArea++; continue }
    cands.push({ store: m, actual: latest, actuals, area })
  }
  cands.sort((a, b) => b.actual.amount - a.actual.amount || Number(a.store.id) - Number(b.store.id))
  const targets = cands.slice(0, cap)
  excluded.overLimit = Math.max(cands.length - targets.length, 0)
  return { targets, excluded, eligibleStores: cands.length }
}

/**
 * 单店回测行（预测 vs 实际）
 * @param {{store:object, actual:{year:number, amount:number, source:string}, area:number}} target
 * @param {object} pred predictCore 的返回值（status==='ok'）
 */
export function buildBacktestItem(target, pred, { threshold = BACKTEST_HIT_THRESHOLD } = {}) {
  const actual = num(target?.actual?.amount)
  const predicted = num(pred && pred.predictComp)
  if (!(actual > 0) || !(predicted > 0)) return null
  const biasPct = round2(((predicted - actual) / actual) * 100)
  const conf = Math.max(0, num(pred.conf, 0))
  const intervalHit = actual >= predicted * (1 - conf / 100) && actual <= predicted * (1 + conf / 100)
  return {
    storeId: Number(target.store.id),
    name: target.store.name || '',
    brand: target.store.brand || '',
    city: target.store.city || '',
    storeCategory: target.store.store_category || '',
    area: round2(target.area),
    year: target.actual.year,
    actualSource: target.actual.source,
    actual,
    predicted,
    actualWan: round2(actual / 10000),
    predictedWan: round2(predicted / 10000),
    biasPct,
    absBiasPct: round2(Math.abs(biasPct)),
    direction: biasPct > 0 ? 'over' : biasPct < 0 ? 'under' : 'exact',
    hit: Math.abs(biasPct) <= threshold,
    intervalHit,
    engine: pred.engine || 'L1',
    level: pred.level ?? null,
    levelName: pred.levelName || '',
    conf,
    modelMape: num(pred.modelMape),
    refCount: num(pred.refCount, 0)
  }
}

/** 汇总指标；n=0 全部指标为 null（⛔ 不返回 0 冒充「零误差」） */
export function computeMetrics(items, { threshold = BACKTEST_HIT_THRESHOLD } = {}) {
  const list = (items || []).filter(Boolean)
  const n = list.length
  if (!n) {
    return {
      n: 0, meanBiasPct: null, mapePct: null, medApePct: null, stdBiasPct: null,
      intervalHitPct: null, hitPct: null, overCount: 0, underCount: 0, exactCount: 0,
      meanDirection: null, intervalHits: 0, thresholdHits: 0
    }
  }
  const biases = list.map((i) => num(i.biasPct, 0))
  const abs = biases.map(Math.abs)
  const mean = biases.reduce((s, v) => s + v, 0) / n
  const meanAbs = abs.reduce((s, v) => s + v, 0) / n
  const sortedAbs = [...abs].sort((a, b) => a - b)
  const mid = Math.floor(n / 2)
  const medAbs = n % 2 ? sortedAbs[mid] : (sortedAbs[mid - 1] + sortedAbs[mid]) / 2
  const std = n >= 2 ? Math.sqrt(biases.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : null
  const intervalHits = list.filter((i) => i.intervalHit).length
  const thresholdHits = list.filter((i) => Math.abs(num(i.biasPct, 0)) <= threshold).length
  const overCount = list.filter((i) => num(i.biasPct, 0) > 0).length
  const underCount = list.filter((i) => num(i.biasPct, 0) < 0).length
  return {
    n,
    meanBiasPct: round2(mean),
    mapePct: round2(meanAbs),
    medApePct: round2(medAbs),
    stdBiasPct: round2(std),
    intervalHitPct: round2((intervalHits / n) * 100),
    hitPct: round2((thresholdHits / n) * 100),
    overCount,
    underCount,
    exactCount: n - overCount - underCount,
    meanDirection: mean > 0.0001 ? 'over' : mean < -0.0001 ? 'under' : 'balanced',
    intervalHits,
    thresholdHits
  }
}

function areaBandOf(area) {
  if (!(num(area) > 0)) return '未知面积'
  if (num(area) < 100) return '<100㎡'
  if (num(area) <= 300) return '100–300㎡'
  return '>300㎡'
}

/** 偏差归因：按城市/品牌/类型/面积档/引擎/年度分组；n<2 标 sampleEnough=false（只列不下结论） */
export function groupDeviations(items) {
  const dims = {
    city: (i) => i.city || '未填城市',
    brand: (i) => i.brand || '未填品牌',
    storeCategory: (i) => i.storeCategory || '未分类',
    areaBand: (i) => areaBandOf(i.area),
    engine: (i) => i.engine || '—',
    year: (i) => String(i.year || '—')
  }
  const out = {}
  for (const [dim, fn] of Object.entries(dims)) {
    const map = new Map()
    for (const it of items || []) {
      const key = fn(it)
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(it)
    }
    out[dim] = [...map.entries()].map(([label, list]) => {
      const m = computeMetrics(list)
      return {
        label,
        n: list.length,
        meanBiasPct: m.meanBiasPct,
        mapePct: m.mapePct,
        hitPct: m.hitPct,
        intervalHitPct: m.intervalHitPct,
        sampleEnough: list.length >= 2
      }
    }).sort((a, b) => b.n - a.n || Math.abs(b.meanBiasPct || 0) - Math.abs(a.meanBiasPct || 0))
  }
  return out
}

/** 最偏 Top：高估 Top（偏差率降序）与低估 Top（偏差率升序） */
export function topDeviations(items, n = 3) {
  const over = [...(items || [])].filter((i) => num(i.biasPct, 0) > 0)
    .sort((a, b) => b.biasPct - a.biasPct).slice(0, n)
  const under = [...(items || [])].filter((i) => num(i.biasPct, 0) < 0)
    .sort((a, b) => a.biasPct - b.biasPct).slice(0, n)
  return { over, under }
}

/**
 * admin 视角收窄（沿用 v1.13.186 隐私口径）：
 * 只保留聚合计数 / 指标 / 提示，⛔ 不出任何门店金额、门店名、明细与分组（分组 n=1 会反推单店）。
 */
export function toAdminBacktest(result) {
  const { skipped = [], ...exCounts } = (result && result.excluded) || {}
  return {
    success: true,
    adminLimited: true,
    status: result ? result.status : 'insufficient',
    reason: result ? (result.reason || null) : null,
    message: result ? (result.message || '') : '',
    threshold: result ? result.threshold : BACKTEST_HIT_THRESHOLD,
    eligibleStores: result ? result.eligibleStores : 0,
    summary: result ? (result.summary || null) : null,
    engines: result ? (result.engines || null) : null,
    excluded: { ...exCounts, skippedCount: skipped.length },
    popReplay: result ? (result.popReplay || null) : null,
    notes: (result && result.notes) || [],
    generatedAt: result && result.generatedAt,
    items: [],
    groups: null,
    topOver: [],
    topUnder: []
  }
}
