/**
 * 跨月卖历史库存 —— v1.13.526 初版；v1.13.529 按业主 2026-12-26 10:16 拍板扩展：
 *
 * 口径（v1.13.529）：
 *   · 联通实测月（最近 2 月）仍是主列表；历史月只作为「该点该半径 1km 内确有货」时的附加选项
 *   · 来源三张表全开：legacy_reports / purchases(active) / smartsteps_cache（B+C）
 *   · 历史月**放开多码**：按该点该月附近最合适存档裁剪交付码（legacy → 1001，购买档案 → 14/22 码）
 *   · 已购买过的库存不再对本人显示：本人 / zensho 系账号（用户名 zensho*）互认，不计入可售库存
 *   · 仅 admin 账号测试历史库存时免扣配额（quotaUsed=0、quota_used=0）；其他账号照扣 1 次、不扣平台池
 *   · 兜底：非库存月 → 原 400；无可用库存 → history_no_inventory；存档不含所选服务 → history_no_service
 *     （均 0 扣费、0 写库、0 上游）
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
let ADMIN, tokenAdmin, ZEN1, ZEN2, tokenZen1, tokenZen2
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
  storeName = '历史商场', coord = true, data = null, sourceUser = ''
} = {}) {
  const cid = `H-${month}-${radius}-${Math.random().toString(36).slice(2, 9)}`
  const payload = data || { '1001': POP1001 }
  const id = db.prepare(`
    INSERT INTO legacy_reports (circle_id, city_month, radius, store_name, city, center_lng, center_lat,
                                p0_sum, copies, coord_source, source_file, source_user, data)
    VALUES (?, ?, ?, ?, '上海市', ?, ?, 120000, 1, ?, ?, ?, ?)
  `).run(
    cid, month, radius, storeName,
    coord ? lng : null, coord ? lat : null,
    coord ? 'index' : null, `${cid}.xlsx`, sourceUser, JSON.stringify(payload)
  ).lastInsertRowid
  return Number(id)
}

function insertCache({ userId = A, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606', codes = ['1001'] } = {}) {
  const api = {}
  for (const c of codes) api[c] = c === '1001' ? POP1001 : { v: 1 }
  const id = db.prepare(`
    INSERT INTO smartsteps_cache (user_id, center_lng, center_lat, radius, city_month, services, result_data)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(userId, lng, lat, radius, month, codes.join(','), JSON.stringify(api)).lastInsertRowid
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
  // v1.13.529：admin（免配额测试；quota 0 也不该被闸门拦）+ zensho 系账号（互认已购）
  ADMIN = Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES ('hinv_admin', 'hinv_admin@test.local', 'x', 'admin', 0)`
  ).run().lastInsertRowid)
  tokenAdmin = sign({ id: ADMIN, username: 'hinv_admin', role: 'admin' })
  ZEN1 = ins('zensho_hinv_01')
  ZEN2 = ins('zensho_hinv_02')
  tokenZen1 = sign({ id: ZEN1, username: 'zensho_hinv_01', role: 'user' })
  tokenZen2 = sign({ id: ZEN2, username: 'zensho_hinv_02', role: 'user' })

  const express = (await import('express')).default
  const stepsMod = await import('../src/routes/smartsteps.js')
  const router = stepsMod.default
  stepsMod.initCacheTable(db)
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
  // admin 测试账号默认 0 额度：历史库存免配额必须连「额度 0」也能成交
  db.prepare('UPDATE users SET quota = 0 WHERE id = ?').run(ADMIN)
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
  it('purchases / smartsteps_cache 的窗口外库存同样进入历史月选项（三张表全开）', async () => {
    insertPurchase({ userId: A, month: '202604', radius: 1000, codes: ['1001', '1002'] })
    insertCache({ userId: A, month: '202603', radius: 1000 })
    const r = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=1000`, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.historyMonths.map((m) => m.value)).toEqual(['202604', '202603'])
  })

  it('已购买过的库存不显示：本人已买 / zensho 系互认，别人照常可见', async () => {
    insertLegacy({ month: '202602', radius: 1000, sourceUser: 'zensho_hinv_01' })
    insertPurchase({ userId: A, month: '202604', radius: 1000 })
    // zensho 系账号（zensho_hinv_02）看不到 zensho 来源的 202602，只看到 A 的 purchases（非 zensho 系）
    const rz = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=1000`, tokenZen2)
    expect(rz.body.historyMonths.map((m) => m.value)).toEqual(['202604'])
    // 本人 A 看不到自己的 202604 购买，但能看到非本人的 202602 legacy
    const ra = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=1000`, tokenA)
    expect(ra.body.historyMonths.map((m) => m.value)).toEqual(['202602'])
    // 无关的 B 两张都看得到
    const rb = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=1000`, tokenB)
    expect(rb.body.historyMonths.map((m) => m.value)).toEqual(['202604', '202602'])
  })
})

describe('C. /query 历史月：命中扣 1 次、不扣池、不调上游；多码按存档裁剪', () => {
  it('严格命中 legacy（30m）⇒ 200，quotaUsed=1，pool 不变，B 新履历 city_month=202606 / reuse_source=legacy，0 上游', async () => {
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

  it('v1.13.534：超几何容差（半径 500m 容差 50m，300m 外）⇒ 历史月不再走 1km 候补确认，直接 400 history_no_inventory、0 扣费、0 上游', async () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(300) })
    const r1 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { allowNearReuseConfirm: true }), tokenB)
    expect(r1.status).toBe(400)
    expect(r1.body.code).toBe('history_no_inventory')
    expect(r1.body.quotaUsed === 0 || r1.body.quotaUsed === undefined).toBe(true)
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()).toHaveLength(0)

    // 带 acceptNearReuse 也不得成交（strictToleranceOnly 下 acceptConfirm 无效）
    const r2 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { acceptNearReuse: true }), tokenB)
    expect(r2.status).toBe(400)
    expect(r2.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()).toHaveLength(0)
    expect(poolLeft()).toBe(10)
  })

  it('多码存档：A 的 purchases 含 1001+1002，B 历史月请求 1001+1002 ⇒ 200 两个码都交付、reuse_source=near', async () => {
    insertPurchase({ userId: A, month: '202606', radius: 500, codes: ['1001', '1002'] })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500, { services: ['1001', '1002'] }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(Object.keys(r.body.data).sort()).toEqual(['1001', '1002'])
    expect(r.body.data['1002']).toEqual({ v: 1 })
    expect(upstreamCalls).toBe(0)
    const rows = allPurchases().filter((x) => x.user_id === B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('near')
    expect(Number(rows[0].quota_used)).toBe(1)
    expect(poolLeft()).toBe(10)
  })

  it('多码请求但附近只有 legacy（仅 1001）⇒ 按存档裁剪，仅交付 1001（仍扣 1 次、0 上游、reuse_source=legacy）', async () => {
    insertLegacy({ month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500, { services: ['1001', '1002'] }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(Object.keys(r.body.data)).toEqual(['1001'])
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()[0].reuse_source).toBe('legacy')
  })

  it('smartsteps_cache 也是历史库存来源（B 买 A 的缓存行 ⇒ 200，reuse_source=near）', async () => {
    insertCache({ userId: A, month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(allPurchases()[0].reuse_source).toBe('near')
    expect(upstreamCalls).toBe(0)
  })

  it('admin 买历史库存免扣配额（quota=0 也能成交；quotaUsed=0、quota_used=0、池不变）', async () => {
    insertLegacy({ month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenAdmin)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(0)
    const rows = allPurchases()
    expect(rows).toHaveLength(1)
    expect(rows[0].user_id).toBe(ADMIN)
    expect(Number(rows[0].quota_used)).toBe(0)
    expect(poolLeft()).toBe(10)
    expect(upstreamCalls).toBe(0)
    expect(Number(db.prepare(`SELECT quota FROM users WHERE id = ?`).get(ADMIN).quota)).toBe(0)
  })
})

describe('D. /query 历史月：兜底、硬约束与已购库存排除（0 扣费、0 写库、0 上游）', () => {
  it('请求的服务码附近存档一个都没有 ⇒ 400 history_no_service（0 调费、0 上游）', async () => {
    insertLegacy({ month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500, { services: ['1002'] }), tokenB)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_service')
    expect(r.body.message).toContain('2026年6月')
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

  it('本人已购买过的库存不卖给自己（A 请求自己 202606 的 purchases ⇒ 400 history_no_inventory）', async () => {
    insertPurchase({ userId: A, month: '202606', radius: 500 })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenA)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(allPurchases()).toHaveLength(1)
  })

  it('zensho 系账号互认已购：source_user=zensho_* 的 legacy 对 zensho 账号不可售，对其他账号照常可卖', async () => {
    insertLegacy({ month: '202606', radius: 500, sourceUser: 'zensho_hinv_01' })
    const rz = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenZen1)
    expect(rz.status).toBe(400)
    expect(rz.body.code).toBe('history_no_inventory')
    const rz2 = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenZen2)
    expect(rz2.status).toBe(400)
    expect(rz2.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    // 非 zensho 账号 B 正常可买
    const rb = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenB)
    expect(rb.status).toBe(200)
    expect(rb.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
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

  it('命中 A 的 purchases（三张表全开）⇒ 200 quotaUsed=1、reuse_source=near、0 上游', async () => {
    insertPurchase({ userId: A, month: '202606', radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(30), radius: 1000, cityMonth: '202606', storeName: '报告店'
    }, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    const rows = allPurchases().filter((x) => x.user_id === B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('near')
  })

  it('admin 买历史库存免配额（quotaUsed=0、quota_used=0、池不变）', async () => {
    insertLegacy({ month: '202606', radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(30), radius: 1000, cityMonth: '202606'
    }, tokenAdmin)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(0)
    expect(r.body.message).toContain('管理员测试')
    const rows = allPurchases()
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].quota_used)).toBe(0)
    expect(poolLeft()).toBe(10)
    expect(upstreamCalls).toBe(0)
  })

  it('本人已购买过的不卖给自己（A 请求 /population 自己 202606 的 purchases ⇒ 400 history_no_inventory）', async () => {
    insertPurchase({ userId: A, month: '202606', radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(30), radius: 1000, cityMonth: '202606'
    }, tokenA)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
  })
})

describe('F. 源码守卫：实时月路径不变 + 历史月全来源/排除已购/admin 免配额', () => {
  const src = readFile('backend/src/routes/smartsteps.js')
  const reuseSrc = readFile('backend/src/utils/nearbyReuse.js')
  const invSrc = readFile('backend/src/utils/historyInventory.js')

  it('nearbyReuse 支持 sources 过滤与历史月归属排除', () => {
    expect(reuseSrc).toContain("sourcesOpt.includes('cache')")
    expect(reuseSrc).toContain("sourcesOpt.includes('purchases')")
    expect(reuseSrc).toContain("sourcesOpt.includes('legacy')")
    expect(reuseSrc).toContain('export function viewerOwnsHistoryRow')
    expect(reuseSrc).toContain('excludeOwned && viewer && viewerOwnsHistoryRow')
  })

  it('历史月不再限定只认 legacy、不再有 history_only_1001 拦截', () => {
    expect(src).not.toContain('history_only_1001')
    expect(src).not.toContain("sources: historyMonth ? ['legacy'] : undefined")
    expect(src).not.toContain('HISTORY_ONLY_CODES')
  })

  it('排除已购库存行对实时月也生效（v1.13.534 两处 excludeViewerOwned: true）；历史月传 strictToleranceOnly', () => {
    expect((src.match(/excludeViewerOwned:\s*true/g) || []).length).toBe(2)
    expect((src.match(/strictToleranceOnly:\s*historyMonth/g) || []).length).toBe(2)
    expect((src.match(/viewer:\s*historyViewer/g) || []).length).toBeGreaterThanOrEqual(2)
  })

  it('历史月按存档裁剪交付服务码（historyServicePlanNear）+ admin 免配额分支', () => {
    expect(invSrc).toContain('export function historyServicePlanNear')
    expect(src).toContain("code: 'history_no_service'")
    expect(src).toContain("historyMonth && req.user?.role === 'admin'")
    expect(src).toContain("const adminFree = historyMonth && user?.role === 'admin'")
  })

  it('三张表都参与库存判定（historyInventory 查询 legacy / purchases / smartsteps_cache）', () => {
    expect(invSrc).toContain('FROM legacy_reports')
    expect(invSrc).toContain('FROM purchases p LEFT JOIN users u')
    expect(invSrc).toContain('FROM smartsteps_cache c LEFT JOIN users u')
  })

  it('checkCityMonth 闸门仍保留给实时月（不被历史逻辑替换）', () => {
    expect(src.match(/await checkCityMonth\(/g)?.length).toBeGreaterThanOrEqual(2)
  })
})

describe('G. 前端守卫：历史月只在有货时出现、放开多码、admin 免配额提示、批量入口不动', () => {
  const panel = readFile('frontend/src/components/SmartstepsPanel.vue')
  const store = readFile('frontend/src/components/StoreSmartstepsDialog.vue')
  const monthsUtil = readFile('frontend/src/utils/smartstepsMonths.js')
  const batch = readFile('frontend/src/components/BatchSmartstepsDialog.vue')

  it('fetchHistoryMonths：带 lng/lat/radii 请求 /smartsteps/months，失败降级 []', () => {
    expect(monthsUtil).toContain('export async function fetchHistoryMonths')
    expect(monthsUtil).toContain("api.get('/smartsteps/months', { params: { lng: x, lat: y, radii: list.join(',') } })")
    expect(monthsUtil).toContain('return []')
  })

  it('自由圈选 & 门店弹窗：过往年月独立下拉由库存记录控制（无货不显示）；数据年月不再混入历史月', () => {
    // v1.13.531：历史月从「数据年月」下拉的 option-group 移到独立的「过往年月」下拉
    // v1.13.532：过往年月直接列「年月+半径」库存记录
    for (const src of [panel, store]) {
      expect(src).toContain('v-if="historyRecords.length" label="过往年月"')
      expect(src).toContain('v-model="queryForm.pastRecord"')
      expect(src).not.toContain('<el-option-group')
    }
  })

  it('历史月放开多码：不再前端收窄为 1001，仍请求全部服务码；并有告知文案', () => {
    expect(panel).toContain('services: ALL_SERVICES,')
    expect(panel).not.toContain("isHistoryMonth.value ? ['1001']")
    expect(store).toContain('services: STORE_SERVICE_CODES,')
    expect(store).not.toContain("? ['1001']")
    expect(panel).toContain('历史存档数据（内容与可提供项目以该月存档为准），仍按 1 次配额/圆计费')
    expect(store).toContain('历史存档数据（内容与可提供项目以该月存档为准），仍按 1 次配额/圆计费')
  })

  it('admin 测试历史库存免配额：两处均按 isHistoryAdminFree 计算扣 0 次并提示', () => {
    expect(panel).toContain('const isHistoryAdminFree = computed(() => isHistoryMonth.value && !!userStore.isAdmin)')
    expect(store).toContain('const isHistoryAdminFree = computed(() => isHistoryMonth.value && !!userStore.isAdmin)')
    expect(panel).toContain('历史库存本次不扣除配额')
    expect(store).toContain('历史库存本次不扣除配额')
  })

  it('批量入口一期不显示历史月（无单一圆心，保持原样）', () => {
    expect(batch).not.toContain('historyMonths')
    expect(batch).not.toContain('fetchHistoryMonths')
  })
})

describe('H. v1.13.530：任意半径档历史库存提示（historyOffers / withOffers）', () => {
  it('historyOffersNear：不看当前半径，聚合该点 1km 内各月可用半径；>1km 不算', () => {
    insertLegacy({ month: '202606', radius: 4000 })
    insertPurchase({ userId: A, month: '202607', radius: 1000, codes: ['1001'] })
    // 同一月的其它半径行也计入（legacy 1000）
    insertLegacy({ month: '202606', radius: 1000 })
    insertCache({ userId: A, month: '202608', radius: 500 })
    insertLegacy({ month: '202512', radius: 2000, lat: latAt(1500) }) // 1.5km 外
    const offers = hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })
    expect(offers.map((o) => o.value)).toEqual(['202608', '202607', '202606'])
    expect(offers.find((o) => o.value === '202606').radii).toEqual([1000, 4000])
    expect(offers.find((o) => o.value === '202607').radii).toEqual([1000])
    expect(offers.find((o) => o.value === '202608').radii).toEqual([500])
    expect(offers.find((o) => o.value === '202606').label).toBe('2026年6月')
    expect(offers.find((o) => o.value === '202512')).toBeUndefined()
  })

  it('/months?withOffers=1：当前半径选不到 4 公里档 202606 时，historyOffers 返回可提示档位；不带参数不回该字段', async () => {
    insertLegacy({ month: '202606', radius: 4000 })
    const r = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=500,1000,1500,2000&withOffers=1`, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.historyMonths).toEqual([])
    expect(r.body.historyOffers).toEqual([{ value: '202606', label: '2026年6月', radii: [4000] }])
    // 当前半径命中时 historyMonths 照旧出现，offers 也照旧返回（前端自己按可选集合去重）
    const r2 = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=4000&withOffers=1`, tokenB)
    expect(r2.body.historyMonths.map((m) => m.value)).toEqual(['202606'])
    expect(r2.body.historyMonths[0].radii).toEqual([4000])
    // 不带 withOffers ⇒ 响应不出现 historyOffers（老调用方无感）
    const r3 = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=500`, tokenB)
    expect('historyOffers' in r3.body).toBe(false)
  })

  it('/months?withOffers=1：已归属当前账号的库存不提示（本人 / zensho 互认），别人仍可见', async () => {
    insertLegacy({ month: '202606', radius: 4000, sourceUser: 'zensho_hinv_01' })
    const rz = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&withOffers=1`, tokenZen1)
    expect(rz.body.historyOffers).toEqual([])
    const rb = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&withOffers=1`, tokenB)
    expect(rb.body.historyOffers).toEqual([{ value: '202606', label: '2026年6月', radii: [4000] }])
  })

  it('源码守卫：historyOffersNear 已导出、路由 withOffers 透传、前端用 offers 摊平「年月+半径」选项', () => {
    const inv = readFile('backend/src/utils/historyInventory.js')
    const route = readFile('backend/src/routes/smartsteps.js')
    const util = readFile('frontend/src/utils/smartstepsMonths.js')
    const panel = readFile('frontend/src/components/SmartstepsPanel.vue')
    const store = readFile('frontend/src/components/StoreSmartstepsDialog.vue')
    expect(inv).toContain('export function historyOffersNear')
    expect(inv).toContain('anyRadius: true')
    expect(route).toContain("const withOffers = String(req.query.withOffers ?? '') === '1'")
    expect(route).toContain('historyOffers = historyOffersNear(getDb()')
    expect(route).toContain("...(withOffers ? { historyOffers } : {})")
    expect(util).toContain('export async function fetchHistoryOffers')
    expect(util).toContain('params: { lng: x, lat: y, withOffers: 1 }')
    // v1.13.532：不再展示「其它半径档」提示，改为在「过往年月」下拉直接列库存记录
    for (const src of [panel, store]) {
      expect(src).toContain("import { fetchAvailableMonths, fetchHistoryMonths, fetchHistoryOffers, buildHistoryRecords } from '@/utils/smartstepsMonths'")
      expect(src).toContain('const historyRecords = computed')
      expect(src).toContain('buildHistoryRecords(historyOffers.value)')
      expect(src).toContain('historyOffers.value = offers')
      expect(src).not.toContain('const otherRadiusOffers = computed')
      expect(src).not.toContain('const formatOfferRadii = (radii)')
      expect(src).not.toContain('附近其它半径档另有历史库存')
      expect(src).not.toContain('将对应半径框填为该数值即可选择购买')
    }
  })
})
