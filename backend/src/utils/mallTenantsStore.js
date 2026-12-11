/**
 * mallTenantsStore.js — 商场餐饮商户数据（mall_tenants.json）的唯一读取入口
 *
 * 背景（v1.13.483）：
 *   ① 文件 24.8MB / 32,617 行 / 526 家商场，旧实现是 `TTL 30s + 每次过期全量 JSON.parse`。
 *      24.8MB parse 实测 ~0.65s，而商户列表是「翻页/改筛选」高频操作 ⇒ 每 30s 就有一次
 *      0.65s 的同步阻塞钉在事件循环上（与 12-11 的 node-cache clone 事故同类）。
 *      改为 **mtime + size 变化才重解析**：文件不变时每次请求只多一次 `fs.statSync`（微秒级）。
 *   ② AI 的 query_mall_tenants / compare_mall_tenants 原来是 `fetch('https://mka-online.cn/api/mall-tenants…')`
 *      自调公网接口且**不带 Authorization** ⇒ authenticate 恒 401 ⇒ AI 里这两个功能一直是坏的。
 *      改为进程内直接调用本模块：省一次 HTTP 往返，也不会再各留一份缓存。
 *   ③ 关联键从「商场名称」换成「商场ID = 购物中心 store_code」：
 *      202612 期替换后名称有变、ID 不变（核对结果：名称严格相等 92.0%、包含 96.2%、ID 99.8%）。
 *      ⛔ 不要再用名称当主键 —— 同名跨城（如「宝龙广场」）会被合并成一家。
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_DATA_PATH = path.join(__dirname, '../data/mall_tenants.json')

let dataPath = DEFAULT_DATA_PATH
/** @type {Array<object>|null} */
let cachedRows = null
/** `${mtimeMs}:${size}` —— 文件指纹，变了才重解析 */
let cachedStamp = ''
let parseCount = 0
let lastParseMs = 0

/** 测试专用：换数据文件路径（同时清缓存） */
export function configureDataPath(p) {
  dataPath = p || DEFAULT_DATA_PATH
  invalidate()
}

export function getDataPath() {
  return dataPath
}

export function invalidate() {
  cachedRows = null
  cachedStamp = ''
}

function stampOf(stat) {
  return `${stat.mtimeMs}:${stat.size}`
}

/**
 * 取全部商户行（带 mtime 缓存）。
 * 🔴 文件缺失时**直接抛 ENOENT**，⛔ 不要吞成空数组 —— 2026-12-11 的事故就是
 *   `src/` 整目录替换把未入 git 的 data/ 带走，若静默返回 []，商户模块会「看起来正常但全空」。
 */
export function getAll() {
  const stat = fs.statSync(dataPath)
  const stamp = stampOf(stat)
  if (cachedRows && stamp === cachedStamp) return cachedRows

  const t0 = Date.now()
  const raw = fs.readFileSync(dataPath, 'utf-8')
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('mall_tenants.json 顶层不是数组')
  cachedRows = parsed
  cachedStamp = stamp
  parseCount += 1
  lastParseMs = Date.now() - t0
  return cachedRows
}

export function getMeta() {
  let stat = null
  try {
    stat = fs.statSync(dataPath)
  } catch { /* 缺失时由调用方决定怎么报 */ }
  return {
    dataPath,
    exists: !!stat,
    size: stat ? stat.size : 0,
    mtimeMs: stat ? stat.mtimeMs : 0,
    count: cachedRows ? cachedRows.length : 0,
    cacheStamp: cachedStamp,
    parseCount,
    lastParseMs,
  }
}

// ---------------------------------------------------------------------------
// 归一
// ---------------------------------------------------------------------------
const CITY_SUFFIXES = ['市', '地区', '盟', '自治州', '州', '县', '林区']

/** 城市归一：去「市/州/地区…」后缀，便于「上海」↔「上海市」互认 */
export function normCity(v) {
  let c = String(v ?? '').trim()
  for (const s of CITY_SUFFIXES) {
    if (c.length > 2 && c.endsWith(s)) { c = c.slice(0, -s.length); break }
  }
  return c
}

/**
 * 名称归一：全角括号→半角、去空白、小写。
 * ⛔ 不做「去掉城市前缀」这种激进归一 —— 「上海环球港」和「环球港」在库里可能是两家，
 *   激进归一会在 resolve 阶段把两家合并成一家，比漏查更糟。层级交给 contains 兜。
 */
export function normName(v) {
  return String(v ?? '')
    .trim()
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\s+/g, '')
    .toLowerCase()
}

const str = (v) => String(v ?? '').trim()

// ---------------------------------------------------------------------------
// 商场维度聚合（按 mallId，⛔ 不按名称）
// ---------------------------------------------------------------------------
let mallIndexCache = null
let mallIndexStamp = ''

/**
 * @returns {Array<{mallId:string, name:string, city:string, district:string, count:number, label:string}>}
 */
export function listMalls() {
  const rows = getAll() // 先取数据：cachedStamp 是它内部刷新的
  const stamp = cachedStamp
  if (mallIndexCache && mallIndexStamp === stamp) return mallIndexCache

  const map = new Map()
  for (const r of rows) {
    const mallId = str(r['商场ID'])
    const name = str(r['商场名称'])
    const key = mallId || `__name__:${name}`
    let it = map.get(key)
    if (!it) {
      it = { mallId, name, city: str(r['城市']), district: str(r['区县']), count: 0 }
      map.set(key, it)
    }
    it.count += 1
  }
  const list = [...map.values()]
  // 同名跨城 ⇒ label 补城市消歧（前端选择器/对比表头都靠 label 区分）
  const nameCount = new Map()
  for (const m of list) nameCount.set(m.name, (nameCount.get(m.name) || 0) + 1)
  for (const m of list) {
    m.label = (nameCount.get(m.name) || 0) > 1 && m.city ? `${m.name}（${normCity(m.city)}）` : m.name
  }
  list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
  mallIndexCache = list
  mallIndexStamp = stamp
  return list
}

/**
 * 名称 → 商场 ID 解析（AI 与前端共用）
 *
 * 层级：id（纯数字且命中商场ID）> exact（名完全相等）> normalized（括号/空白/大小写归一）
 *       > contains（双向包含，给「环球港」→「上海环球港」这类用）。
 * 🔴 多候选**不猜**：不同 mallId ≥2 时 level 保持命中的层级、matches 全给出，
 *    由调用方（AI 提示用户补城市 / 前端让用户选）决定。
 *
 * @param {string} query
 * @param {{city?: string, limit?: number}} [opts]
 * @returns {{level:'id'|'exact'|'normalized'|'contains'|'none', query:string, city:string, matches:Array<object>, truncated:boolean}}
 */
export function resolveMall(query, opts = {}) {
  const q = str(query)
  const cityFilter = normCity(opts.city)
  const limit = Math.max(1, Math.min(50, opts.limit || 20))
  const all = listMalls()

  if (!q) return { level: 'none', query: q, city: cityFilter, matches: [], truncated: false }

  const inCity = (m) => !cityFilter || normCity(m.city) === cityFilter

  // ① 纯数字 ⇒ 直接按商场ID（大众点评 18 位 ID）
  if (/^\d{6,}$/.test(q)) {
    const hit = all.find(m => m.mallId === q)
    if (hit && inCity(hit)) return { level: 'id', query: q, city: cityFilter, matches: [hit], truncated: false }
  }

  // ② 名完全相等
  const exact = all.filter(m => m.name === q && inCity(m))
  if (exact.length) return { level: 'exact', query: q, city: cityFilter, matches: exact.slice(0, limit), truncated: exact.length > limit }

  // ③ 归一后相等
  const nq = normName(q)
  const normalized = all.filter(m => normName(m.name) === nq && inCity(m))
  if (normalized.length) return { level: 'normalized', query: q, city: cityFilter, matches: normalized.slice(0, limit), truncated: normalized.length > limit }

  // ④ 双向包含（取「比例最近」优先：名称越短越贴近，避免「宝龙」一次吐几十家时把
  //    真正想要的排到后面）。同长度按商户数降序。
  const contains = all.filter(m => {
    if (!inCity(m)) return false
    const nm = normName(m.name)
    return nm.includes(nq) || nq.includes(nm)
  })
  contains.sort((a, b) => {
    const la = Math.abs(normName(a.name).length - nq.length)
    const lb = Math.abs(normName(b.name).length - nq.length)
    return la - lb || b.count - a.count
  })
  if (contains.length) {
    return { level: 'contains', query: q, city: cityFilter, matches: contains.slice(0, limit), truncated: contains.length > limit }
  }

  return { level: 'none', query: q, city: cityFilter, matches: [], truncated: false }
}

export function findMallById(mallId) {
  const id = str(mallId)
  if (!id) return null
  return listMalls().find(m => m.mallId === id) || null
}

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------
/**
 * 商户明细筛选。mallId 精确优先（关联键），其次 keyword 走商场名称包含（保留旧行为）。
 * @param {{mallId?:string, keyword?:string, city?:string, district?:string, bizCircle?:string, type?:string, classification?:string, sortBy?:string, sortOrder?:string, page?:number, pageSize?:number}} q
 */
export function queryTenants(q = {}) {
  const all = getAll()
  const mallId = str(q.mallId)
  const keyword = str(q.keyword).toLowerCase()
  const city = str(q.city)
  const district = str(q.district)
  const bizCircle = str(q.bizCircle)
  const type = str(q.type)
  const classification = str(q.classification)

  let filtered = all
  if (mallId) filtered = filtered.filter(d => str(d['商场ID']) === mallId)
  if (keyword) {
    // 🔴 有 mallId 时 keyword 只在该商场内部再过一遍（商户名/商场名都行），
    //    否则 keyword 会跨商场把所有同名商场一起吐出来。
    filtered = filtered.filter(d =>
      str(d['商场名称']).toLowerCase().includes(keyword) ||
      str(d['商户名称']).toLowerCase().includes(keyword))
  }
  if (city) filtered = filtered.filter(d => str(d['城市']) === city)
  if (district) filtered = filtered.filter(d => str(d['区县']) === district)
  if (bizCircle) filtered = filtered.filter(d => str(d['商圈']) === bizCircle)
  if (type) filtered = filtered.filter(d => str(d['商户类型']) === type)
  if (classification) filtered = filtered.filter(d => str(d['归类']) === classification)

  const sortBy = str(q.sortBy)
  const sortOrder = q.sortOrder === 'desc' ? 'desc' : (q.sortOrder === 'asc' ? 'asc' : '')
  if (sortBy && ['商场名称', '商场ID', '城市', '商户名称', '商户类型', '归类', '所在楼层'].includes(sortBy)) {
    filtered = [...filtered].sort((a, b) => {
      const va = str(a[sortBy]), vb = str(b[sortBy])
      const r = va.localeCompare(vb, 'zh-CN')
      return sortOrder === 'desc' ? -r : r
    })
  }

  const total = filtered.length
  const mallCount = new Set(filtered.map(d => str(d['商场ID']) || `__name__:${str(d['商场名称'])}`)).size
  const page = Math.max(1, parseInt(q.page) || 1)
  const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize) || 20))
  const start = (page - 1) * pageSize
  const data = filtered.slice(start, start + pageSize)

  return { data, total, mallCount, page, pageSize, filterOptions: buildFilterOptions(city, district) }
}

function buildFilterOptions(city, district) {
  const all = getAll()
  const cityOptions = [...new Set(all.map(d => str(d['城市'])).filter(Boolean))]
  const byCity = city ? all.filter(d => str(d['城市']) === city) : all
  const districtOptions = [...new Set(byCity.map(d => str(d['区县'])).filter(Boolean))]
  const byDistrict = district ? byCity.filter(d => str(d['区县']) === district) : byCity
  const bizCircleOptions = [...new Set(byDistrict.map(d => str(d['商圈'])).filter(Boolean))]
  const typeOptions = [...new Set(all.map(d => str(d['商户类型'])).filter(Boolean))]
  const classificationOptions = [...new Set(all.map(d => str(d['归类'])).filter(Boolean))]
  return { city: cityOptions, district: districtOptions, bizCircle: bizCircleOptions, type: typeOptions, classification: classificationOptions }
}

/** 单商场的分类统计 */
export function statsByMallId(mallId, { classification = '' } = {}) {
  const id = str(mallId)
  const rows = getAll().filter(d => str(d['商场ID']) === id && (!classification || str(d['归类']) === classification))
  const byType = {}
  const byClass = {}
  for (const t of rows) {
    const ty = str(t['商户类型']) || '未知'
    const cl = str(t['归类']) || '未知'
    byType[ty] = (byType[ty] || 0) + 1
    byClass[cl] = (byClass[cl] || 0) + 1
  }
  return { total: rows.length, byType, byClassification: byClass, rows }
}

/**
 * 多商场对比。ids 优先（mallId），names 兜底（兼容旧调用）。
 * @returns {Array<{mallId:string, label:string, 商场名称:string, 城市:string, 商户总数:number, 分类型:object}>}
 */
export function compareMalls({ mallIds = [], malls = [], types = [], byClassification = true } = {}) {
  const all = getAll()
  const targets = []

  for (const raw of mallIds) {
    const id = str(raw)
    if (!id) continue
    const meta = findMallById(id)
    // 找不到也保留一行（resolved=false）：⛔ 静默丢行会让用户以为「只对比了 2 家」
    targets.push({ mallId: id, exists: !!meta, label: meta ? meta.label : id, name: meta ? meta.name : id, city: meta ? meta.city : '' })
  }
  for (const raw of malls) {
    const q = str(raw)
    if (!q) continue
    const r = resolveMall(q)
    const hit = r.matches[0]
    if (hit) targets.push({ mallId: hit.mallId, exists: true, label: hit.label, name: hit.name, city: hit.city })
    else targets.push({ mallId: '', exists: false, label: q, name: q, city: '' })
  }

  return targets.map(t => {
    const rows = t.mallId
      ? all.filter(d => str(d['商场ID']) === t.mallId)
      : all.filter(d => str(d['商场名称']) === t.name)
    const counts = {}
    for (const d of rows) {
      const k = byClassification ? (str(d['归类']) || '未知') : (str(d['商户类型']) || '未知')
      counts[k] = (counts[k] || 0) + 1
    }
    const out = {}
    if (types.length) for (const k of types) out[k] = counts[k] || 0
    return {
      mallId: t.mallId,
      label: t.label,
      '商场名称': t.name,
      '城市': t.city,
      '商户总数': rows.length,
      '分类型': types.length ? out : counts,
      resolved: t.exists,
    }
  })
}

/** 前端选项：商场列表（带 id / 商户数）+ 类型 / 归类 */
export function options() {
  const malls = listMalls().map(m => ({ id: m.mallId, name: m.name, city: m.city, label: m.label, count: m.count }))
  const all = getAll()
  const types = [...new Set(all.map(d => str(d['商户类型'])).filter(Boolean))].sort()
  const classifications = [...new Set(all.map(d => str(d['归类'])).filter(Boolean))].sort()
  return {
    malls,
    mallNames: [...new Set(malls.map(m => m.name))].sort(), // 兼容旧前端
    types,
    classifications,
  }
}

export default {
  getAll, getMeta, listMalls, resolveMall, findMallById,
  queryTenants, statsByMallId, compareMalls, options,
  configureDataPath, getDataPath, invalidate, normCity, normName,
}
