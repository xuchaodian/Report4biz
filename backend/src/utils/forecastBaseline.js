/**
 * 销售预测 · 朴素基线对照（v1.13.491）
 *
 * 目的：给「预测精度」一个参照系 —— 连最笨的办法都能做到多少误差。
 *   ① 同店基线：同一门店今年营收直接抄它「上一可得年份」的实收（去年值）；
 *   ② 新店基线：同城 + 同门店区分（store_category，缺则退化为同城）参照店的
 *      坪效中位数 × 本店面积（留一：排除本店自身，避免抄自己）；
 *   ③ 候选店基线：候选点位用同城（优先同类型）参照店坪效中位数 × 候选店面积。
 *
 * 为什么必须做（2026-10-28 样本诊断）：
 *   同一门店各年特征几乎相同（只有 yearCode 变），「去年值」基线 MAPE 可低至
 *   3.4%；任何低于同店基线的模型 MAPE 都应视为可疑（多半是抄到了同店孪生样本）。
 *   ⛔ 本文件是纯函数（不碰 DB / turf），便于单测钉住口径。
 */

function median(arr) {
  if (!arr || !arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null
}

const cityOf = (r) => String((r && (r.city || (r.store && r.store.city))) || '').trim()
const catOf = (r) => String((r && (r.storeCategory || r.store_category || (r.store && (r.store.storeCategory || r.store.store_category)))) || '').trim()
const pxOf = (r) => (r && r.area > 0 && r.salesAmount > 0 ? r.salesAmount / r.area : null)

/**
 * 同店基线 MAPE：「今年 = 去年实收」。
 * @param {Array<{store:{id:number|string}, year:number, salesAmount:number}>} rows
 * @returns {{mape:number, n:number, stores:number}|null}
 */
export function sameStoreBaseline(rows) {
  const seen = new Set()
  const byStore = new Map()
  for (const r of rows || []) {
    const sid = r && r.store ? r.store.id : null
    if (sid == null || r.year == null || !(r.salesAmount > 0)) continue
    const key = `${sid}|${r.year}`
    // 同店同年可能同时有年汇总行与月明细聚合行 ⇒ 只取一条，避免重复计入
    if (seen.has(key)) continue
    seen.add(key)
    if (!byStore.has(sid)) byStore.set(sid, [])
    byStore.get(sid).push(r)
  }
  const errs = []
  const stores = new Set()
  for (const [sid, list] of byStore) {
    list.sort((a, b) => a.year - b.year)
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]
      const cur = list[i]
      if (!(prev.salesAmount > 0)) continue
      errs.push(Math.abs(prev.salesAmount - cur.salesAmount) / cur.salesAmount)
      stores.add(sid)
    }
  }
  const mape = mean(errs)
  return mape == null ? null : { mape, n: errs.length, stores: stores.size }
}

/** 每家店只保留最新年份一行作为「参照店池」，避免同店多年重复加权 */
function latestByStore(rows) {
  const map = new Map()
  for (const r of rows || []) {
    const sid = r && r.store ? r.store.id : null
    if (sid == null || !cityOf(r) || pxOf(r) == null) continue
    const prev = map.get(sid)
    if (!prev || r.year > prev.year) map.set(sid, r)
  }
  return [...map.values()]
}

/**
 * 新店基线 MAPE：「同城 + 同类型参照店坪效中位数 × 本店面积」。
 * 每家门店只取**最新年份**一行参与（既有店作为参照池，也作为被预测目标），
 * 对目标店按 store.id 留一（排除本店自身）；同类型样本为 0 家时退回同城。
 * ⚠️ 不拿旧年份行当目标：否则用「别的店最新年」去预测「自己旧年」会产生时间错配误差。
 * @returns {{mape:number, n:number, cityTypeRows:number}|null}
 */
export function cityTypeBaseline(rows) {
  const valid = (rows || []).filter(r => r && r.store && cityOf(r) && pxOf(r) != null)
  if (!valid.length) return null
  const pool = latestByStore(valid)
  const errs = []
  let cityTypeRows = 0
  for (const r of pool) {
    const city = cityOf(r)
    const cat = catOf(r)
    const sameCity = pool.filter(p => p.store.id !== r.store.id && cityOf(p) === city)
    if (!sameCity.length) continue
    const sameType = cat ? sameCity.filter(p => catOf(p) === cat) : []
    const peers = sameType.length ? sameType : sameCity
    const px = median(peers.map(pxOf).filter(v => v != null))
    if (!(px > 0)) continue
    const pred = px * r.area
    errs.push(Math.abs(pred - r.salesAmount) / r.salesAmount)
    if (sameType.length) cityTypeRows++
  }
  const mape = mean(errs)
  return mape == null ? null : { mape, n: errs.length, cityTypeRows }
}

/**
 * 候选店的朴素基线预测：同城同类型参照店坪效中位数 × 候选店面积。
 * 同类型参照店为 0 家时退回「同城全部参照店」，并如实标 scope。
 * @param {Array<{city:string, storeCategory?:string, area:number, salesAmount:number}>} refs
 * @param {{city:string, storeCategory?:string, area:number}} cand
 * @returns {{amount:number, amountWan:string, n:number, scope:'city_type'|'city', scopeLabel:string}|null}
 */
export function candidateBaseline(refs, cand) {
  if (!cand || !(cand.area > 0)) return null
  const city = cityOf(cand)
  if (!city) return null
  const cat = catOf(cand)
  const valid = (refs || []).filter(r => r && cityOf(r) === city && pxOf(r) != null)
  if (!valid.length) return null
  const sameType = cat ? valid.filter(r => catOf(r) === cat) : []
  const pool = sameType.length ? sameType : valid
  const px = median(pool.map(pxOf).filter(v => v != null))
  if (!(px > 0)) return null
  const amount = Math.round(px * cand.area)
  return {
    amount,
    amountWan: (amount / 10000).toFixed(1),
    n: pool.length,
    scope: sameType.length ? 'city_type' : 'city',
    scopeLabel: sameType.length ? '同城同类型参照店' : '同城参照店（该类型样本不足）'
  }
}

/**
 * 一次预测 = 三种基线汇总
 * @param {Array} rows buildTrainingSet 产物
 * @param {Array} refs 有效参照店池（getReferenceStores 产物，可为用户圈定后的子集）
 * @param {{city:string, storeCategory?:string, area:number}|null} cand
 */
export function summarizeBaseline(rows, refs, cand) {
  return {
    sameStore: sameStoreBaseline(rows),
    newStore: cityTypeBaseline(rows),
    candidate: cand ? candidateBaseline(refs, cand) : null
  }
}

/**
 * 模型验证 MAPE 是否优于新店基线。
 * ⚠️ 基线缺失或模型 MAPE 非有限值 ⇒ null（「无法判断」，⛔ 不冒充优于）。
 */
export function beatsBaseline(modelMape, baseline) {
  if (!baseline || !baseline.newStore || !Number.isFinite(modelMape)) return null
  return modelMape < baseline.newStore.mape
}
