/**
 * 跨月卖历史库存（只认 legacy_reports）—— v1.13.526（业主 2026-12-25 16:05 拍板）
 *
 * 口径：
 *   · 联通实测月（最近 2 月）仍是主列表；历史月只作为「该点该半径 1km 内确有货」时的附加选项
 *   · 来源只认 legacy_reports（sources:['legacy']），purchases / smartsteps_cache 不参与跨月售卖
 *   · 历史月仅允许 1001；命中照扣 1 次用户配额、不扣平台池（skipPool）、不调上游
 *   · 兜底：非库存月 → 原 400；库存月但该点无货 → 400 history_no_inventory（0 扣费、0 写库、0 上游）
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const readFile = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const tmpDb = path.join(os.tmpdir(), `r4b-history-inv-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb
// 需要真实探测月（getCityMonth 桩）⇒ 必须配 Key（否则 checkCityMonth fail-open、/months 500）
process.env.SMARTSTEPS_API_KEY = 'test-key-' + 'k'.repeat(58)

let realFetch
let server, base, db
let A, B, tokenA, tokenB
let _resetQueues
let upstreamCalls = 0

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.40, lat: 31.20 }
const M_PER_LAT = 111320
const latAt = (m) => PT.lat + m / M_PER_LAT

const post = async (p, body, token) => {
  const res = await realFetch(`${base}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  })
  let json = null
  try { json = await res.json() } catch { /* 忽略 */ }
  return { status: res.status, body: json }
}
const get = async (p, token) => {
  const res = await realFetch(`${base}${p}`, { headers: { Authorization: `Bearer ${token}` } })
  let json = null
  try { json = await res.json() } catch { /* 忽略 */ }
  return { status: res.status, body: json }
}

const q = (lng, lat, radius, over = {}) => ({
  centerLng: lng, centerLat: lat, radius,
  services: ['1001'], cityMonth: '202606', storeName: '测试门店',
  ...over
})

const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r
const allPurchases = () => db.prepare(
  `SELECT id, user_id, store_name, radius, city_month, quota_used, status, reuse_source FROM purchases ORDER BY id`
).all()

function insertLegacy({
  lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  storeName = '历史商场', coord = true, data = null
} = {}) {
  const cid = `H-${month}-${radius}-${Math.random().toString(36).slice(2, 9)}`
  const payload = data || { '1001': POP1001 }
  const id = db.prepare(`
    INSERT INTO legacy_reports (circle_id, city_month, radius, store_name, city, center_lng, center_lat,
                                p0_sum, copies, coord_source, source_file, data)
    VALUES (?, ?, ?, ?, '上海市', ?, ?, 120000, 1, ?, ?, ?)
  `).run(
    cid, month, radius, storeName,
    coord ? lng : null, coord ? lat : null,
    coord ? 'index' : null, `${cid}.xlsx`, JSON.stringify(payload)
  ).lastInsertRowid
  return Number(id)
}

function insertPurchase({
  userId = A, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  storeName = 'A 的店', codes = ['1001'], status = 'active'
} = {}) {
  const api = {}
  for (const c of codes) api[c] = c === '1001' ? POP1001 : { v: 1 }
  const id = db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, status, result_data)
    VALUES (?, ?, '测试', ?, ?, ?, ?, 1, ?, ?)
  `).run(
    userId, storeName, lng, lat, JSON.stringify([radius]), month, status,
    JSON.stringify({ querySuccess: true, apiResult: api, refunded: false })
  ).lastInsertRowid
  return Number(id)
}

let hi

beforeAll(async () => {
  realFetch = globalThis.fetch.bind(globalThis)

  vi.stubGlobal('fetch', async (url, init) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    if (u.includes('getCityMonth')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: ['2026-09', '2026-10'] }) }
    }
    if (u.includes('smartsteps.com')) {
      upstreamCalls++
      let codes = ['1001']
      try {
        const body = JSON.parse(String(init?.body || '{}'))
        codes = String(body.codes || '').split(',').filter(Boolean)
      } catch { /* 忽略 */ }
      const data = {}
      for (const c of codes) data[c] = c === '1001' ? POP1001 : { v: 1 }
      return { ok: true, status: 200, json: async () => ({ code: 200, data }) }
    }
    if (u.includes('restapi.amap.com')) {
      return { ok: true, status: 200, json: async () => ({ status: '0', info: 'INVALID_USER_KEY' }) }
    }
    return undefined
  })

  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const sign = (p) => jwt.sign(p, cfg.JWT_SECRET, { expiresIn: '1h' })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  _resetQueues = (await import('../src/utils/userQueue.js'))._resetQueues
  hi = await import('../src/utils/historyInventory.js')
  const pa = await import('../src/utils/placeAnchor.js')
  pa._resetPlaceAnchorCache?.()

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'user', 10)`
  ).run(name, `${name}@test.local`).lastInsertRowid)
  A = ins('hinv_a')
  B = ins('hinv_b')
  tokenA = sign({ id: A, username: 'hinv_a', role: 'user' })
  tokenB = sign({ id: B, username: 'hinv_b', role: 'user' })

  const express = (await import('express')).default
  const router = (await import('../src/routes/smartsteps.js')).default
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/smartsteps', router)
  server = http.createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r))
  vi.unstubAllGlobals()
  try { fs.rmSync(tmpDb, { force: true }) } catch { /* 忽略 */ }
})

beforeEach(() => {
  _resetQueues?.()
  upstreamCalls = 0
  try { db.prepare('DELETE FROM purchases').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM legacy_reports').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. historyInventory 工具：有货判定', () => {
  it('historyMonthsNear：只返回 1km 内同半径有货的月，附该月有货半径，按月倒序', () => {
    insertLegacy({ month: '202606', radius: 1000 })
    insertLegacy({ month: '202608', radius: 2000, lat: latAt(0) })
    insertLegacy({ month: '202512', radius: 1000, lat: latAt(3000) }) // 3km 外无货
    const list = hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [1000, 2000] })
    expect(list.map((x) => x.value)).toEqual(['202608', '202606'])
    expect(list[0].radii).toEqual([2000])
    expect(list[1].radii).toEqual([1000])
    expect(list[1].label).toBe('2026年6月')
  })

  it('historyMonthsNear：无坐标/无半径返回空数组', () => {
    insertLegacy({ month: '202606', radius: 1000 })
    expect(hi.historyMonthsNear(db, { lng: 0, lat: 0, radii: [1000] })).toEqual([])
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [] })).toEqual([])
  })

  it('isLegacyInventoryMonth / hasHistoryInventoryNear：库存月 与 该点有货 是两个问题', () => {
    insertLegacy({ month: '202606', radius: 1000, lat: latAt(2500) })
    expect(hi.isLegacyInventoryMonth(db, '202606')).toBe(true)
    expect(hi.isLegacyInventoryMonth(db, '202512')).toBe(false)
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 1000, cityMonth: '202606' })).toBe(false)
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606' })).toBe(false)
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: latAt(2500), radius: 1000, cityMonth: '202606' })).toBe(true)
  })

  it('normalizeRadii：支持数组/逗号串，去重去非法', () => {
    expect(hi.normalizeRadii('1000, 2000,1000,abc,0,-5')).toEqual([1000, 2000])
    expect(hi.normalizeRadii([500, 500])).toEqual([500])
  })
})

describe('B. /months：历史库存月只列有货月，且不混入上游可选月', () => {
  it('传点位+半径 ⇒ 只返回 1km 内有货且非上游月的月份；上游月照旧在主列表', async () => {
    insertLegacy({ month: '202606', radius: 1000 })
    insertLegacy({ month: '202610', radius: 1000, month2: 1 }) // 上游可选月 → 不重复列
    insertLegacy({ month: '202512', radius: 1000, lat: latAt(4000) })
    const r = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=1000`, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.months.map((m) => m.value)).toEqual(['202610', '202609'])
    expect(r.body.historyMonths.map((m) => m.value)).toEqual(['202606'])
    expect(r.body.historyMonths[0]).toMatchObject({ label: '2026年6月', radii: [1000] })
  })

  it('不传点位（如选址精算）⇒ historyMonths 恒为 []，现有调用不受影响', async () => {
    insertLegacy({ month: '202606', radius: 1000 })
    const r = await get('/api/smartsteps/months', tokenB)
    expect(r.status).toBe(200)
    expect(r.body.historyMonths).toEqual([])
    expect(r.body.months.map((m) => m.value)).toEqual(['202610', '202609'])
  })

  it('该点该半径无货 ⇒ historyMonths 为空（前端不显示任何历史月选项）', async () => {
    insertLegacy({ month: '202606', radius: 1000, lat: latAt(3000) })
    const r = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=500`, tokenB)
    expect(r.body.historyMonths).toEqual([])
  })
})

describe('C. /query 历史月：命中扣 1 次、不扣池、不调上游、reuse_source=legacy', () => {
  it('严格命中（30m）⇒ 200，quotaUsed=1，pool 不变，B 新履历 city_month=202606 / reuse_source=legacy，0 上游', async () => {
    insertLegacy({ month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.data['1001'].p0_sum).toBe('120000')
    expect(upstreamCalls, '历史月绝不得调上游').toBe(0)
    expect(poolLeft(), '历史月复用不扣平台池').toBe(10)
    const rows = allPurchases()
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id).toBe(B)
    expect(rows[0].city_month).toBe('202606')
    expect(rows[0].reuse_source).toBe('legacy')
    expect(Number(rows[0].quota_used)).toBe(1)
  })

  it('1km 候补确认（300m 不同名）：allow ⇒ near_reuse_confirm 0 扣费；accept ⇒ 成交', async () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(300) })
    const r1 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { allowNearReuseConfirm: true }), tokenB)
    expect(r1.status).toBe(200)
    expect(r1.body.code).toBe('near_reuse_confirm')
    expect(r1.body.message).toContain('2026年6月')
    expect(r1.body.quotaUsed).toBe(0)
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()).toHaveLength(0)

    const r2 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { acceptNearReuse: true }), tokenB)
    expect(r2.status).toBe(200)
    expect(r2.body.success).toBe(true)
    expect(r2.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()[0].reuse_source).toBe('legacy')
  })
})

describe('D. /query 历史月：兜底与硬约束（0 扣费、0 写库、0 上游）', () => {
  it('多码请求 ⇒ 400 history_only_1001（不扣费、不调上游）', async () => {
    insertLegacy({ month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500, { services: ['1001', '1002'] }), tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_only_1001')
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
    expect(allPurchases()).toHaveLength(0)
  })

  it('库存月但该点无货 ⇒ 400 history_no_inventory（0 扣费、0 写库、0 上游）', async () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(3000) })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500), tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(r.body.message).toContain('2026年6月')
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
    expect(allPurchases()).toHaveLength(0)
  })

  it('同月同点有 A 的 purchases 但无 legacy ⇒ 历史月不卖 purchases（400 history_no_inventory）', async () => {
    // 该月确实是库存月（库里别处有 legacy），但本点只有 A 的 purchases ⇒ 只认 legacy ⇒ 无货
    insertLegacy({ month: '202606', radius: 500, lat: latAt(5000) })
    insertPurchase({ userId: A, month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(allPurchases().filter((x) => x.user_id === B)).toHaveLength(0)
  })

  it('非库存月且非上游月 ⇒ 原 400 文案（不出现 history_no_inventory）', async () => {
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { cityMonth: '202511' }), tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBeUndefined()
    expect(r.body.message).toContain('联通暂无')
    expect(upstreamCalls).toBe(0)
  })
})

describe('E. /population 历史月（报告端点，天然 1001）', () => {
  it('命中 legacy ⇒ 200 source=fresh、dataMonth=202606、quotaUsed=1、0 上游、reuse_source=legacy', async () => {
    insertLegacy({ month: '202606', radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(30), radius: 1000, cityMonth: '202606', storeName: '报告店'
    }, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.source).toBe('fresh')
    expect(r.body.dataMonth).toBe('202606')
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
    const rows = allPurchases()
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('legacy')
    expect(rows[0].city_month).toBe('202606')
  })

  it('库存月但该点无货 ⇒ 400 history_no_inventory（0 扣费、0 上游）', async () => {
    insertLegacy({ month: '202606', radius: 1000, lat: latAt(4000) })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: PT.lat, radius: 1000, cityMonth: '202606'
    }, tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()).toHaveLength(0)
  })

  it('历史月不从 A 的 purchases 借数据（该月是库存月但本点无 legacy ⇒ history_no_inventory）', async () => {
    insertLegacy({ month: '202606', radius: 1000, lat: latAt(5000) })
    insertPurchase({ userId: A, month: '202606', radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(5), radius: 1000, cityMonth: '202606'
    }, tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
  })
})

describe('F. 源码守卫：实时月路径不变 + 历史月 sources 仅 legacy', () => {
  const src = readFile('backend/src/routes/smartsteps.js')
  const reuseSrc = readFile('backend/src/utils/nearbyReuse.js')

  it('nearbyReuse 支持 sources 过滤（cache/purchases/legacy 三处都受控）', () => {
    expect(reuseSrc).toContain("sourcesOpt.includes('cache')")
    expect(reuseSrc).toContain("sourcesOpt.includes('purchases')")
    expect(reuseSrc).toContain("sourcesOpt.includes('legacy')")
  })

  it('/query 与 /population 历史月均传 sources:[legacy]', () => {
    const m = src.match(/sources:\s*historyMonth\s*\?\s*\['legacy'\]\s*:\s*undefined/g) || []
    expect(m.length).toBe(2)
  })

  it('checkCityMonth 闸门仍保留给实时月（不被历史逻辑替换）', () => {
    expect(src.match(/await checkCityMonth\(/g)?.length).toBeGreaterThanOrEqual(2)
  })
})

describe('G. 前端守卫：历史月只在有货时出现、选历史月收窄 1001、批量入口不动', () => {
  const panel = readFile('frontend/src/components/SmartstepsPanel.vue')
  const store = readFile('frontend/src/components/StoreSmartstepsDialog.vue')
  const monthsUtil = readFile('frontend/src/utils/smartstepsMonths.js')
  const batch = readFile('frontend/src/components/BatchSmartstepsDialog.vue')

  it('fetchHistoryMonths：带 lng/lat/radii 请求 /smartsteps/months，失败降级 []', () => {
    expect(monthsUtil).toContain('export async function fetchHistoryMonths')
    expect(monthsUtil).toContain("api.get('/smartsteps/months', { params: { lng: x, lat: y, radii: list.join(',') } })")
    expect(monthsUtil).toContain('return []')
  })

  it('自由圈选 & 门店弹窗：历史分组由 historyMonths.length 控制（无货不显示）', () => {
    expect(panel).toContain('<el-option-group v-if="historyMonths.length"')
    expect(store).toContain('<el-option-group v-if="historyMonths.length"')
  })

  it('选历史月自动收窄为 1001，并有明确告知文案', () => {
    expect(panel).toContain("isHistoryMonth.value ? ['1001'] : ALL_SERVICES")
    expect(store).toContain("? ['1001']")
    expect(panel).toContain('历史存档人口数据（与现行人口数据同口径），仍按 1 次配额/圆计费')
    expect(store).toContain('历史存档人口数据（与现行人口数据同口径），仍按 1 次配额/圆计费')
  })

  it('批量入口一期不显示历史月（无单一圆心，保持原样）', () => {
    expect(batch).not.toContain('historyMonths')
    expect(batch).not.toContain('fetchHistoryMonths')
  })
})
