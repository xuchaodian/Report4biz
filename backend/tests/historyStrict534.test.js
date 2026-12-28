/**
 * v1.13.534 历史月命中条件收紧（业主 2026-12-28「选 A，一起修」；宁愿不复用也不要错误复用）
 *
 *   A. 历史月只认几何容差：nearbyReuse `strictToleranceOnly`
 *      —— 去掉 500m 店名锚点 / 500m AOI·POI 锚点 / 1km 候补确认；实时月不传该选项、行为不变
 *   B. 历史库存工具（historyInventory）展示/有货/交付码范围同步收缩到几何容差
 *      —— 每行按自身半径容差 nearReuseToleranceMeters（500m→50m、1km→100m、4km→250m）
 *   C. /query、/population 历史月：超容差 ⇒ 400 history_no_inventory（不再确认/成交）
 *   D. 实时月的 legacy/purchases 归属行同样不得被邻近复用命中（excludeViewerOwned 恒 true）
 *   E. 智能选址 /rank 补上历史月闸门（与 /query 同源 historyMonthCandidate）；历史库存月直接拒绝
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

const tmpDb = path.join(os.tmpdir(), `r4b-history-strict534-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb
process.env.SMARTSTEPS_API_KEY = 'test-key-' + 't'.repeat(58)

let realFetch
let server, base, db, hi, nr, um
let U1, U2, Z1, Z2, ADMIN
let tokenU1, tokenZ2, tokenAdmin
let _resetQueues
let upstreamCalls = 0
let monthFail = false

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.43, lat: 31.23 }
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

const q = (over = {}) => ({
  centerLng: PT.lng, centerLat: PT.lat, radius: 500,
  services: ['1001'], cityMonth: '202606', storeName: '测试门店',
  ...over
})

function insertLegacy({
  lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  storeName = '历史商场', sourceUser = 'other_user'
} = {}) {
  const cid = `T-${month}-${radius}-${Math.random().toString(36).slice(2, 9)}`
  return Number(db.prepare(`
    INSERT INTO legacy_reports (circle_id, city_month, radius, store_name, city, center_lng, center_lat,
                                p0_sum, copies, coord_source, source_file, source_user, data)
    VALUES (?, ?, ?, ?, '上海市', ?, ?, 120000, 1, 'index', ?, ?, ?)
  `).run(cid, month, radius, storeName, lng, lat, `${cid}.xlsx`, sourceUser, JSON.stringify({ '1001': POP1001 })).lastInsertRowid)
}

function insertPurchase({
  userId = U1, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606',
  storeName = '测试门店'
} = {}) {
  return Number(db.prepare(`
    INSERT INTO purchases (user_id, store_name, store_type, center_lng, center_lat, radius, city_month, quota_used, status, result_data)
    VALUES (?, ?, '已开业', ?, ?, ?, ?, 1, 'active', ?)
  `).run(
    userId, storeName, lng, lat, JSON.stringify([radius]), month,
    JSON.stringify({ querySuccess: true, apiResult: { '1001': POP1001 }, refunded: false })
  ).lastInsertRowid)
}

function insertCache({ userId = U1, lng = PT.lng, lat = PT.lat, radius = 500, month = '202606' } = {}) {
  return Number(db.prepare(`
    INSERT INTO smartsteps_cache (user_id, center_lng, center_lat, radius, city_month, services, result_data)
    VALUES (?, ?, ?, ?, ?, '1001', ?)
  `).run(userId, lng, lat, radius, month, JSON.stringify({ '1001': POP1001 })).lastInsertRowid)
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
      return { ok: true, status: 200, json: async () => ({ code: 200, data: { '1001': POP1001 } }) }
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

  const ins = (name, role = 'user') => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', ?, 10)`
  ).run(name, `${name}@test.local`, role).lastInsertRowid)
  U1 = ins('s534_u1')
  U2 = ins('s534_u2')
  Z1 = ins('zensho_s534_01')
  Z2 = ins('zensho_s534_02')
  ADMIN = ins('s534_admin', 'admin')
  const mk = (u, name, role = 'user') => sign({ id: u, username: name, role })
  tokenU1 = mk(U1, 's534_u1')
  tokenZ2 = mk(Z2, 'zensho_s534_02')
  tokenAdmin = mk(ADMIN, 's534_admin', 'admin')

  const express = (await import('express')).default
  const stepsMod = await import('../src/routes/smartsteps.js')
  stepsMod.initCacheTable(db)
  const siteSelectRouter = (await import('../src/routes/site-select.js')).default
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/smartsteps', stepsMod.default)
  app.use('/api/site-select', siteSelectRouter)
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

describe('A. strictToleranceOnly：历史月只认几何容差（去店名/AOI-POI/1km 确认）', () => {
  it('半径 500m 容差 50m：80m 同名行 —— 实时月走店名锚点命中，历史月（strict）不命中', async () => {
    insertPurchase({ userId: U1, month: '202606', radius: 500, storeName: '龙湖天街吴泾店' })
    const baseOpts = {
      viewerId: U2, lng: PT.lng, lat: latAt(80), radius: 500,
      cityMonth: '202606', wantCodes: ['1001'], storeName: '吴泾 龙湖天街店'
    }
    const normal = await nr.findNearbyReuseDetailed(db, baseOpts)
    expect(normal.match).not.toBeNull()
    expect(normal.match.matchType).toBe('storeName')

    const strict = await nr.findNearbyReuseDetailed(db, { ...baseOpts, strictToleranceOnly: true })
    expect(strict.match).toBeNull()
    expect(strict.candidate).toBeNull()
  })

  it('strict 下不触发 AOI/POI 锚点：80m 不同名 —— 实时月会查高德，历史月一次都不查', async () => {
    insertPurchase({ userId: U1, month: '202606', radius: 500, storeName: '毫不相干的名字' })
    let anchorCalls = 0
    const resolveAnchor = async () => { anchorCalls++; return { aoi: { id: 'A1' }, poi: { id: 'P1' } } }
    const baseOpts = {
      viewerId: U2, lng: PT.lng, lat: latAt(80), radius: 500,
      cityMonth: '202606', wantCodes: ['1001'], storeName: '测试门店'
    }
    await nr.findNearbyReuseDetailed(db, { ...baseOpts, resolveAnchor })
    expect(anchorCalls).toBeGreaterThan(0)

    anchorCalls = 0
    const strict = await nr.findNearbyReuseDetailed(db, {
      ...baseOpts, strictToleranceOnly: true, resolveAnchor
    })
    expect(strict.match).toBeNull()
    expect(strict.candidate).toBeNull()
    expect(anchorCalls, '历史月不得发高德地标查询').toBe(0)
  })

  it('strict 下 acceptConfirm 也无效（不再 1km 候补成交）；容差内照常 nearby 命中', async () => {
    insertPurchase({ userId: U1, month: '202606', radius: 500, storeName: '不相关店名' })
    const far = {
      viewerId: U2, lng: PT.lng, lat: latAt(300), radius: 500,
      cityMonth: '202606', wantCodes: ['1001'], storeName: '测试门店'
    }
    const normal = await nr.findNearbyReuseDetailed(db, { ...far, acceptConfirm: true })
    expect(normal.match).not.toBeNull()
    expect(normal.match.matchType).toBe('confirm')

    const strict = await nr.findNearbyReuseDetailed(db, { ...far, acceptConfirm: true, strictToleranceOnly: true })
    expect(strict.match).toBeNull()
    expect(strict.candidate).toBeNull()

    const near = await nr.findNearbyReuseDetailed(db, {
      ...far, lat: latAt(30), strictToleranceOnly: true
    })
    expect(near.match).not.toBeNull()
    expect(near.match.matchType).toBe('nearby')
  })
})

describe('B. historyInventory：展示/有货/交付码范围 = 每行半径容差', () => {
  it('半径 500m（容差 50m）：80m 外不算库存；30m 内算', () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(80) })
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606' })).toBe(false)
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] })).toEqual([])
    expect(hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })).toEqual([])
    expect(hi.historyServicePlanNear(db, {
      lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202606', wantCodes: ['1001']
    })).toEqual({ codes: [], totalRows: 0, table: null })

    insertLegacy({ month: '202607', radius: 500, lat: latAt(30) })
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202607' })).toBe(true)
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] }).map((m) => m.value)).toEqual(['202607'])
    expect(hi.historyServicePlanNear(db, {
      lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202607', wantCodes: ['1001']
    }).codes).toEqual(['1001'])
  })

  it('半径 4000m（容差 250m）：240m 算、300m 不算；offers 按各档各自容差聚合', () => {
    insertLegacy({ month: '202605', radius: 4000, lat: latAt(240) })
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 4000, cityMonth: '202605' })).toBe(true)

    insertLegacy({ month: '202606', radius: 4000, lat: latAt(300) })
    expect(hi.hasHistoryInventoryNear(db, { lng: PT.lng, lat: PT.lat, radius: 4000, cityMonth: '202606' })).toBe(false)

    // offers（anyRadius）：500m 档 80m 超容差（50m）不计；4000m 档 240m 计
    insertLegacy({ month: '202601', radius: 500, lat: latAt(80) })
    const offers = hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })
    expect(offers.map((o) => o.value)).toEqual(['202605'])
    expect(offers[0].radii).toEqual([4000])
  })

  it('purchases 与 cache 同样按容差（500m 档 80m 外不计）', () => {
    insertPurchase({ userId: U1, month: '202606', radius: 500, lat: latAt(80) })
    insertCache({ userId: U1, month: '202607', radius: 500, lat: latAt(80) })
    expect(hi.historyMonthsNear(db, { lng: PT.lng, lat: PT.lat, radii: [500] })).toEqual([])
    expect(hi.historyOffersNear(db, { lng: PT.lng, lat: PT.lat })).toEqual([])
  })
})

describe('C. /query 历史月：超容差直接 400，无确认框、不成交', () => {
  it('80m 同名 legacy（半径 500）：带 allowNearReuseConfirm / acceptNearReuse 都回 400 history_no_inventory', async () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(80), storeName: '测试门店' })
    for (const extra of [{ allowNearReuseConfirm: true }, { acceptNearReuse: true }]) {
      const r = await post('/api/smartsteps/query', q({ storeName: '测试门店', ...extra }), tokenU1)
      expect(r.status).toBe(400)
      expect(r.body.code).toBe('history_no_inventory')
      expect(r.body.code).not.toBe('near_reuse_confirm')
    }
    expect(upstreamCalls).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM purchases').get().c).toBe(0)
    expect(db.prepare('SELECT remaining_quota r FROM admin_quota WHERE id = 1').get().r).toBe(10)
  })

  it('容差内（40m ≤ 50m）⇒ 200，扣 1 次、0 上游、reuse_source=legacy', async () => {
    insertLegacy({ month: '202606', radius: 500, lat: latAt(40) })
    const r = await post('/api/smartsteps/query', q({ lat: latAt(0) }), tokenU1)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    const row = db.prepare('SELECT reuse_source FROM purchases WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(U1)
    expect(row.reuse_source).toBe('legacy')
  })
})

describe('D. /population 历史月：超容差 400，容差内 200', () => {
  it('半径 1000m（容差 100m）：150m 同名也 400 history_no_inventory；90m ⇒ 200', async () => {
    insertLegacy({ month: '202606', radius: 1000, lat: latAt(150), storeName: '报告店' })
    const r1 = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: PT.lat, radius: 1000, cityMonth: '202606', storeName: '报告店'
    }, tokenU1)
    expect(r1.status).toBe(400)
    expect(r1.body.code).toBe('history_no_inventory')
    expect(upstreamCalls).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM purchases').get().c).toBe(0)

    insertLegacy({ month: '202607', radius: 1000, lat: latAt(90) })
    const r2 = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: PT.lat, radius: 1000, cityMonth: '202607', storeName: '报告店'
    }, tokenU1)
    expect(r2.status).toBe(200)
    expect(r2.body.success).toBe(true)
    expect(r2.body.dataMonth).toBe('202607')
    expect(upstreamCalls).toBe(0)
  })
})

describe('E. 实时月也排除已购归属行（excludeViewerOwned 恒 true）', () => {
  it('202609（实时月）：zensho_01 的 legacy 对 zensho_02 不再复用（落回上游）；对其他账号照常复用', async () => {
    insertLegacy({ month: '202609', radius: 500, sourceUser: 'zensho_s534_01' })
    const rz = await post('/api/smartsteps/query', q({ cityMonth: '202609' }), tokenZ2)
    expect(rz.status).toBe(200)
    expect(rz.body.success).toBe(true)
    expect(upstreamCalls, '归属行被排除 ⇒ 实时月应走上游取数').toBe(1)

    upstreamCalls = 0
    const ru = await post('/api/smartsteps/query', q({ cityMonth: '202609' }), tokenU1)
    expect(ru.status).toBe(200)
    expect(upstreamCalls).toBe(0)
    // 上一轮 zensho_02 已落库一条 purchases ⇒ U1 命中的是最近的 purchases（reuse_source=near）
    const row = db.prepare('SELECT reuse_source, quota_used FROM purchases WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(U1)
    expect(['near', 'legacy']).toContain(row.reuse_source)
    expect(Number(row.quota_used)).toBe(1)
  })

  it('202609 实时月：zensho_01 的 purchases 对 zensho_02 不复用；普通账号可跨账号复用', async () => {
    insertPurchase({ userId: Z1, month: '202609', radius: 500 })
    const rz = await post('/api/smartsteps/query', q({ cityMonth: '202609' }), tokenZ2)
    expect(rz.status).toBe(200)
    expect(upstreamCalls).toBe(1)

    upstreamCalls = 0
    const ru = await post('/api/smartsteps/query', q({ cityMonth: '202609' }), tokenU1)
    expect(ru.status).toBe(200)
    expect(upstreamCalls).toBe(0)
    const row = db.prepare('SELECT reuse_source FROM purchases WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(U1)
    expect(row.reuse_source).toBe('near')
  })
})

describe('F. 智能选址 /rank 的历史月闸门', () => {
  const body = (over = {}) => ({
    bbox: [121.40, 31.17, 121.44, 31.21],
    stepM: 1000,
    radius: 1000,
    city: '上海',
    cityMonth: '202606',
    topN: 20,
    preciseTopK: 10,
    minGapM: 800,
    saturation: { enabled: false, radiusM: 2000, maxOwn: 2 },
    ...over
  })

  it('探测失败 fail-open + 库存月（202606）⇒ 400 bad_params「不支持历史库存月」、0 上游、0 写库', async () => {
    insertLegacy({ month: '202606', radius: 1000 })
    monthFail = true
    um.__resetUnicomMonthCache()
    const r = await post('/api/site-select/rank', body(), tokenAdmin)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('bad_params')
    expect(r.body.errors?.[0]?.field).toBe('cityMonth')
    expect(r.body.errors?.[0]?.message).toContain('不支持历史库存月')
    expect(upstreamCalls).toBe(0)
    expect(db.prepare('SELECT COUNT(*) c FROM purchases').get().c).toBe(0)
  })

  it('探测成功但月份不在实测月列表（202607）⇒ 原 400 文案（联通暂无…）', async () => {
    const r = await post('/api/site-select/rank', body({ cityMonth: '202607' }), tokenAdmin)
    expect(r.status).toBe(400)
    expect(r.body.code).toBe('bad_params')
    expect(r.body.errors?.[0]?.message).toContain('联通暂无')
    expect(upstreamCalls).toBe(0)
  })

  it('fail-open 且非库存月不误伤（闸门放行条件只看库存月）', () => {
    expect(hi.isHistoryInventoryMonth(db, '202612')).toBe(false)
    const gate = um.historyMonthCandidate({ ok: true, months: [] }, '202612')
    expect(gate.candidate).toBe(true)
    expect(gate.wanted).toBe('202612')
  })
})

describe('G. 源码守卫（v1.13.534 口径不回退）', () => {
  const reuse = readFile('backend/src/utils/nearbyReuse.js')
  const inv = readFile('backend/src/utils/historyInventory.js')
  const route = readFile('backend/src/routes/smartsteps.js')
  const siteSelect = readFile('backend/src/routes/site-select.js')
  const umSrc = readFile('backend/src/utils/unicomMonth.js')

  it('nearbyReuse：strictToleranceOnly 收缩扫描窗并跳过店名锚点/loose·候补', () => {
    expect(reuse).toContain('const strictTolOnly = opts.strictToleranceOnly === true')
    expect(reuse).toContain('const scanDist = strictTolOnly ? tol : Math.max(CONFIRM_SCAN_M, tol)')
    expect(reuse).toContain('const acceptConfirm = !strictTolOnly && opts.acceptConfirm === true')
    expect((reuse.match(/!strictTolOnly && hasName/g) || []).length).toBe(2)
    expect((reuse.match(/else if \(!strictTolOnly\) \{/g) || []).length).toBe(2)
  })

  it('historyInventory：不用 1km 扫描窗，每行按 nearReuseToleranceMeters 判定', () => {
    expect(inv).toContain("import { parseRadii, nearReuseToleranceMeters, NEAR_REUSE_MAX_TOL_M } from './reuseKey.js'")
    expect(inv).not.toContain('CONFIRM_SCAN_M')
    expect((inv.match(/nearReuseToleranceMeters\(rowRadius\)/g) || []).length).toBe(2)
    expect((inv.match(/nearReuseToleranceMeters\(rowRadii\[0\]\)/g) || []).length).toBe(1)
    expect(inv).toContain('const fixedTol = anyRadius ? NEAR_REUSE_MAX_TOL_M : nearReuseToleranceMeters(r)')
  })

  it('smartsteps：两处复用都传 excludeViewerOwned:true + strictToleranceOnly:historyMonth；历史月不走确认框', () => {
    expect((route.match(/excludeViewerOwned:\s*true/g) || []).length).toBe(2)
    expect((route.match(/strictToleranceOnly:\s*historyMonth/g) || []).length).toBe(2)
    expect(route).toContain('if (!historyMonth && !nearReuse && !acceptNearReuse && allowNearReuseConfirm === true && nearReuseInfo.candidate)')
  })

  it('site-select：/rank 在 runCoarse 之前用 historyMonthCandidate + isHistoryInventoryMonth 拒绝历史库存月', () => {
    expect(siteSelect).toContain("import { checkCityMonth, historyMonthCandidate, cityMonthLabel } from '../utils/unicomMonth.js'")
    expect(siteSelect).toContain("import { isHistoryInventoryMonth } from '../utils/historyInventory.js'")
    expect(siteSelect).toContain('const hmGate = historyMonthCandidate(monthCheck, p.cityMonth)')
    expect(siteSelect).toContain("if (hmGate.candidate && hmGate.wanted && isHistoryInventoryMonth(getDb(), hmGate.wanted))")
    expect(siteSelect).toContain('智能选址不支持历史库存月')
    const iCheck = siteSelect.indexOf('const monthCheck = await checkCityMonth(p.cityMonth)')
    const iGate = siteSelect.indexOf('historyMonthCandidate(monthCheck, p.cityMonth)')
    const iCoarse = siteSelect.indexOf('const coarse = runCoarse(db, user, p)', iGate)
    expect(iCheck).toBeGreaterThan(-1)
    expect(iGate).toBeGreaterThan(iCheck)
    expect(iCoarse).toBeGreaterThan(iGate)
    expect(umSrc).toContain('export function historyMonthCandidate(monthCheck, rawMonth)')
  })
})
