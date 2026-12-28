/**
 * v1.13.533 历史库存保守口径收紧：
 *   A. legacy 空 source_user 对 zensho 账号隐藏（其他账号照常可售）
 *   B. 有效数据判定：无有效服务码/错误/空结果的存档行不算库存（不显示、不放行）
 *   C. 单半径：purchases 多半径行不算库存、也不得被历史月复用命中
 *   D. 探测失败 fail-open：配置了联通 Key 时，库存月仍强制走历史月（不调上游、不按实时月复用）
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

const tmpDb = path.join(os.tmpdir(), `r4b-history-safety533-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb
// 必须配 Key：否则 checkCityMonth 走「未配 Key」fail-open（本地/单测路径），探测失败闸门不生效
process.env.SMARTSTEPS_API_KEY = 'test-key-' + 's'.repeat(58)

let realFetch
let server, base, db, stepsMod, hi, nr, um
let U1, U2, Z1, tokenU1, tokenZ1
let _resetQueues
let upstreamCalls = 0
let monthFail = false

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.42, lat: 31.22 }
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

const q = (over = {}) => ({
  centerLng: PT.lng, centerLat: PT.lat, radius: 500,
  services: ['1001'], cityMonth: '202606', storeName: '测试门店',
  ...over
})

function insertLegacy({
  lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  sourceUser = '', data = { '1001': POP1001 }
} = {}) {
  const cid = `S-${month}-${radius}-${Math.random().toString(36).slice(2, 9)}`
  return Number(db.prepare(`
    INSERT INTO legacy_reports (circle_id, city_month, radius, store_name, city, center_lng, center_lat,
                                p0_sum, copies, coord_source, source_file, source_user, data)
    VALUES (?, ?, ?, '历史商场', '上海市', ?, ?, 120000, 1, 'index', ?, ?, ?)
  `).run(cid, month, radius, lng, lat, `${cid}.xlsx`, sourceUser, JSON.stringify(data)).lastInsertRowid)
}

function insertPurchase({
  userId = U1, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  radiusRaw = null, data = { querySuccess: true, apiResult: { '1001': POP1001 }, refunded: false }
} = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, status, result_data)
    VALUES (?, '测试店', '已开业', ?, ?, ?, ?, 1, 'active', ?)
  `).run(userId, lng, lat, radiusRaw ?? JSON.stringify([radius]), month, JSON.stringify(data)).lastInsertRowid)
}

function insertCache({ userId = U1, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606', data = { '1001': POP1001 } } = {}) {
  return Number(db.prepare(`
    INSERT INTO smartsteps_cache (user_id, center_lng, center_lat, radius, city_month, services, result_data)
    VALUES (?, ?, ?, ?, ?, '1001', ?)
  `).run(userId, lng, lat, radius, month, typeof data === 'string' ? data : JSON.stringify(data)).lastInsertRowid)
}

beforeAll(async () => {
  realFetch = globalThis.fetch.bind(globalThis)

  vi.stubGlobal('fetch', async (url, init) => {
    const u = String(url)
    if (u.includes('getAuthorization')) {
      return { ok: true, status: 200, json: async () => ({ code: 200, data: 'fake-token' }) }
    }
    if (u.includes('getCityMonth')) {
      if (monthFail) {
        return { ok: false, status: 503, text: async () => 'month probe down', json: async () => ({}) }
      }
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
    return realFetch(url, init)
  })

  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const sign = (p) => jwt.sign(p, cfg.JWT_SECRET, { expiresIn: '1h' })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  _resetQueues = (await import('../src/utils/userQueue.js'))._resetQueues
  hi = await import('../src/utils/historyInventory.js')
  nr = await import('../src/utils/nearbyReuse.js')
  um = await import('../src/utils/unicomMonth.js')
  const pa = await import('../src/utils/placeAnchor.js')
  pa._resetPlaceAnchorCache?.()

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'user', 10)`
  ).run(name, `${name}@test.local`).lastInsertRowid)
  U1 = ins('s533_u1')
  U2 = ins('s533_u2')
  Z1 = ins('zensho_s533_01')
  tokenU1 = sign({ id: U1, username: 's533_u1', role: 'user' })
  tokenZ1 = sign({ id: Z1, username: 'zensho_s533_01', role: 'user' })

  const express = (await import('express')).default
  stepsMod = await import('../src/routes/smartsteps.js')
  stepsMod.initCacheTable(db)
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/smartsteps', stepsMod.default)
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
  monthFail = false
  um.__resetUnicomMonthCache()
  try { db.prepare('DELETE FROM purchases').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM legacy_reports').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. legacy 空 source_user 因账号而异（v1.13.533）', () => {
  it('viewerOwnsHistoryRow：空 source_user 对 zensho 账号视为已购，对普通账号不算', () => {
    const z = { id: Z1, username: 'zensho_s533_01' }
    const u = { id: U1, username: 's533_u1' }
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: '' }, z)).toBe(true)
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: null }, z)).toBe(true)
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: '  ' }, z)).toBe(true)
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: '' }, u)).toBe(false)
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: 'zensho_other' }, z)).toBe(true)
    expect(nr.viewerOwnsHistoryRow({ table: 'legacy', source_user: 'zensho_other' }, u)).toBe(false)
  })

  it('/months?withOffers=1：空 source_user 的 legacy 对 zensho 不显示，对普通账号照常显示', async () => {
    insertLegacy({ month: '202606', radius: 4000, sourceUser: '' })
    const rz = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=4000&withOffers=1`, tokenZ1)
    expect(rz.status).toBe(200)
    expect(rz.body.historyMonths).toEqual([])
    expect(rz.body.historyOffers).toEqual([])
    const ru = await get(`/api/smartsteps/months?lng=${PT.lng}&lat=${PT.lat}&radii=4000&withOffers=1`, tokenU1)
    expect(ru.body.historyMonths.map((m) => m.value)).toEqual(['202606'])
    expect(ru.body.historyOffers).toEqual([{ value: '202606', label: '2026年6月', radii: [4000] }])
  })
})

describe('B. 有效数据判定（无有效服务码/错误/空结果不算库存）', () => {
  it('legacy / purchases / cache 的坏数据行都不计入库存；有有效行才计入', () => {
    // legacy：对象里没有 10xx 服务码
    insertLegacy({ month: '202606', radius: 500, data: { foo: 1 } })
    // legacy：带 error 字段
    insertLegacy({ month: '202606', radius: 500, data: { error: 'upstream failed' } })
    // purchases：apiResult 为空对象
    insertPurchase({ month: '202606', radius: 500, data: { querySuccess: true, apiResult: {}, refunded: true } })
    // purchases：result_data 是 error
    insertPurchase({ month: '202606', radius: 500, data: { querySuccess: true, apiResult: { error: 'bad' }, refunded: false } })
    // cache：非法 JSON
    insertCache({ month: '202606', radius: 500, data: 'not-json' })
    // cache：空对象（换归属避免唯一键冲突）
    insertCache({ userId: U2, month: '202606', radius: 500, data: {} })

    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] })).toEqual([])
    expect(hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })).toEqual([])
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606' })).toBe(false)

    // 加入一条有效 legacy 行 ⇒ 只有它生效
    insertLegacy({ month: '202607', radius: 500, data: { '1001': POP1001 } })
    const list = hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] })
    expect(list.map((m) => m.value)).toEqual(['202607'])
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606' })).toBe(false)
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202607' })).toBe(true)
  })

  it('/query 历史月：附近只有坏数据行 ⇒ 400 history_no_inventory、0 上游、0 扣费', async () => {
    insertPurchase({ month: '202606', radius: 500, data: { querySuccess: true, apiResult: {}, refunded: true } })
    const r = await post('/api/smartsteps/query', q(), tokenU1)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(Number(db.prepare('SELECT COUNT(*) c FROM purchases WHERE user_id = ? AND city_month = ?').get(U1, '202606')?.c || 0)).toBe(1) // 只有夹具这一行
  })
})

describe('C. 单半径：多半径 purchases 行不算历史库存、也不得被历史月复用命中', () => {
  it('多半径行不计入 months/offers/有货判定；单半径行照常', () => {
    insertPurchase({ userId: U2, month: '202606', radiusRaw: '[500,1000]' })
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500, 1000] })).toEqual([])
    expect(hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })).toEqual([])
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606' })).toBe(false)

    insertPurchase({ userId: U2, month: '202607', radiusRaw: '[500]' })
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] }).map((m) => m.value)).toEqual(['202607'])
  })

  it('/query 历史月：附近只有多半径行 ⇒ 400 history_no_inventory（不按猜测的半径成交）', async () => {
    insertPurchase({ userId: U2, month: '202606', radiusRaw: '[500,1000]' })
    const r = await post('/api/smartsteps/query', q({ radius: 500 }), tokenU1)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
  })

  it('findNearbyReuseDetailed：singleRadiusOnly=true 跳过多半径行；不带该选项维持原行为', async () => {
    insertPurchase({ userId: U2, month: '202606', radiusRaw: '[500,1000]' })
    const baseOpts = {
      viewerId: U1, lng: PT.lng, lat: PT.lat, radius: 500,
      cityMonth: '202606', wantCodes: ['1001']
    }
    const withFlag = await nr.findNearbyReuseDetailed(db, { ...baseOpts, singleRadiusOnly: true })
    expect(withFlag.match).toBe(null)
    const withoutFlag = await nr.findNearbyReuseDetailed(db, baseOpts)
    expect(withoutFlag.match).not.toBe(null)
    expect(withoutFlag.match.table).toBe('purchases')
  })
})

describe('D. 探测失败 fail-open：库存月仍强制走历史月（配了 Key 的环境）', () => {
  it('/query：探测失败 + 202606 有有效 legacy ⇒ 200 走历史库存、0 上游、扣 1 次', async () => {
    insertLegacy({ month: '202606', radius: 500, sourceUser: 'other_user' })
    monthFail = true
    um.__resetUnicomMonthCache()
    const r = await post('/api/smartsteps/query', q(), tokenU1)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls, '探测失败也不得把历史月当实时月去调上游').toBe(0)
    const rows = db.prepare(`SELECT city_month, quota_used, reuse_source, status FROM purchases WHERE user_id = ? ORDER BY id`).all(U1)
    expect(rows).toHaveLength(1)
    expect(rows[0].city_month).toBe('202606')
    expect(rows[0].reuse_source).toBe('legacy')
    expect(Number(rows[0].quota_used)).toBe(1)
    expect(rows[0].status).toBe('active')
  })

  it('/query：探测失败 + 202606 只有空 source_user 的 legacy ⇒ zensho 账号 400 history_no_inventory，0 上游', async () => {
    insertLegacy({ month: '202606', radius: 500, sourceUser: '' })
    monthFail = true
    um.__resetUnicomMonthCache()
    const r = await post('/api/smartsteps/query', q(), tokenZ1)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
  })

  it('/query：探测失败但请求的不是库存月（202612）⇒ 仍按原 fail-open 走实时月（可调上游）', async () => {
    monthFail = true
    um.__resetUnicomMonthCache()
    const r = await post('/api/smartsteps/query', q({ cityMonth: '202612' }), tokenU1)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(upstreamCalls).toBe(1)
  })

  it('/population：探测失败 + 202606 有有效 legacy（1km 档）⇒ 200 历史库存、0 上游', async () => {
    insertLegacy({ month: '202606', radius: 1000, sourceUser: 'other_user' })
    monthFail = true
    um.__resetUnicomMonthCache()
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: PT.lat, radius: 1000, cityMonth: '202606', storeName: '测试门店'
    }, tokenU1)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.dataMonth).toBe('202606')
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
  })
})

describe('E. 源码守卫（v1.13.533 口径不回退）', () => {
  const route = readFile('backend/src/routes/smartsteps.js')
  const inv = readFile('backend/src/utils/historyInventory.js')
  const reuse = readFile('backend/src/utils/nearbyReuse.js')

  it('探测失败闸门：/query 与 /population 共用 historyMonthCandidate 且配置 Key 才强制历史月', () => {
    // v1.13.534：函数移到 unicomMonth.js（供 site-select 共用；防 smartsteps 被整模块 mock 时静默失效）
    const umSrc = readFile('backend/src/utils/unicomMonth.js')
    expect(umSrc).toContain('export function historyMonthCandidate(monthCheck, rawMonth)')
    expect(umSrc).toContain('return { wanted, candidate: !!SMARTSTEPS_API_KEY }')
    expect(route).toContain('const hmGate = historyMonthCandidate(monthCheck, cityMonth)')
    expect(route).toContain('const hmGate = historyMonthCandidate(monthCheck, body.cityMonth)')
  })

  it('库存行有效数据 + 单半径：collectHistoryRows 过滤坏行与多半径行，历史月复用传 singleRadiusOnly', () => {
    expect(inv).toContain('function validServiceCodes(resultData)')
    expect(inv).toContain('if (rowRadii.length !== 1) continue')
    expect((inv.match(/validServiceCodes\(row\.(data|result_data)\)/g) || []).length).toBe(3)
    expect(reuse).toContain("if (!su) return viewerZensho")
    expect(reuse).toContain('if (singleRadiusOnly && parseRadii(row.radius).length !== 1) continue')
    expect((route.match(/singleRadiusOnly: historyMonth/g) || []).length).toBe(2)
  })
})
