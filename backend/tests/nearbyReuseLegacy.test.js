/**
 * legacy_reports 历史库存接入邻近复用 —— v1.13.524（业主 2026-12-25 授权）
 *
 * 规则：`nearbyReuse.findNearbyReuseDetailed` 增加第 4 候选来源 `legacy_reports`：
 *   · 只含 1001 ⇒ 请求服务码全为 1001 才命中（整套报告 14 码自然不命中）
 *   · 无 user_id（恒跨账号，ownerId=0、purchaseId=null）；无坐标行（center_lng/lat IS NULL）跳过
 *   · 同 city_month、同 radius 硬约束；走同一套锚点（几何容差 / 店名 / AOI-POI / 1km 候补确认）
 *   · 成交后照扣 B 1 次用户配额、不扣平台 admin_quota 池、静默（响应与 fresh 同构）；写 reuse_source='legacy'
 *   · /api/users 的 reuseCount / reuseTotal 认 reuse_source IN ('near','legacy')
 *
 * 测试手法：真 findNearbyReuseDetailed + 临时 SQLite；/query、/population 走真 express + 上游 fetch 桩计数。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8')

const tmpDb = path.join(os.tmpdir(), `r4b-nearby-legacy-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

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

const q = (lng, lat, radius, over = {}) => ({
  centerLng: lng, centerLat: lat, radius,
  services: ['1001'], cityMonth: '202609', storeName: '测试门店',
  ...over
})

const poolLeft = () => db.prepare(`SELECT remaining_quota r FROM admin_quota WHERE id = 1`).get().r
const purchasesOf = (uid) => db.prepare(
  `SELECT id, user_id, store_name, radius, city_month, quota_used, status, center_lng, center_lat, reuse_source
     FROM purchases WHERE user_id = ? ORDER BY id`
).all(uid)

let detailed, _resetPlaceAnchorCache

/** 向 legacy_reports 直插一行（避开导入脚本） */
function insertLegacy({
  lng = PT.lng, lat = PT.lat, radius = 500, month = '202609',
  storeName = '历史商场', coord = true, data = null
} = {}) {
  const cid = `T-${month}-${radius}-${Math.random().toString(36).slice(2, 9)}`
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

/** 向 purchases 直插一行（对照用） */
function insertPurchase({
  userId = A, lng = PT.lng, lat = PT.lat, radius = 500, month = '202609',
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

const opts = (over = {}) => ({
  viewerId: B, lng: PT.lng, lat: latAt(30), radius: 500, cityMonth: '202609',
  wantCodes: ['1001'], storeName: '完全不同的店名', ...over
})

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
  const nr = await import('../src/utils/nearbyReuse.js')
  detailed = nr.findNearbyReuseDetailed
  const pa = await import('../src/utils/placeAnchor.js')
  _resetPlaceAnchorCache = pa._resetPlaceAnchorCache

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'user', 10)`
  ).run(name, `${name}@test.local`).lastInsertRowid)
  A = ins('nleg_a')
  B = ins('nleg_b')
  tokenA = sign({ id: A, username: 'nleg_a', role: 'user' })
  tokenB = sign({ id: B, username: 'nleg_b', role: 'user' })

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
  _resetPlaceAnchorCache?.()
  upstreamCalls = 0
  try { db.prepare('DELETE FROM purchases').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM legacy_reports').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. 匹配：legacy_reports 候选（几何容差 / 店名 / AOI / 1km 候补）', () => {
  it('几何容差内（30m ≤ 500 档容差 50m）⇒ table=legacy、matchType=nearby、ownerId=0、不透出坐标', async () => {
    const lid = insertLegacy({ storeName: '历史商场' })
    const { match, candidate } = await detailed(db, opts())
    expect(candidate).toBeNull()
    expect(match).toBeTruthy()
    expect(match.table).toBe('legacy')
    expect(match.id).toBe(lid)
    expect(match.matchType).toBe('nearby')
    expect(match.ownerId).toBe(0)
    expect(match.purchaseId).toBeNull()
    expect(Math.abs(match.distanceMeters - 30)).toBeLessThanOrEqual(1)
    expect(match.dataMonth).toBe('202609')
    expect(match.data['1001'].p0_sum).toBe('120000')
    expect(match.lng).toBeUndefined()
    expect(match.lat).toBeUndefined()
  })

  it('超容差 ≤500m 且店名相似（龙湖天街吴泾店 vs 吴泾龙湖天街店）⇒ matchType=storeName', async () => {
    insertLegacy({ lat: latAt(300), storeName: '龙湖天街吴泾店' })
    const { match } = await detailed(db, opts({ lat: latAt(0), storeName: '吴泾龙湖天街店' }))
    expect(match).toBeTruthy()
    expect(match.table).toBe('legacy')
    expect(match.matchType).toBe('storeName')
  })

  it('300m 不同名 ⇒ 不自动命中，给 1km 候补；acceptConfirm ⇒ matchType=confirm 成交', async () => {
    insertLegacy({ lat: latAt(300), storeName: '历史商场' })
    const r1 = await detailed(db, opts({ lat: latAt(0) }))
    expect(r1.match).toBeNull()
    expect(r1.candidate).toBeTruthy()
    expect(Math.abs(r1.candidate.distanceMeters - 300)).toBeLessThanOrEqual(2)
    expect(r1.candidate.radius).toBe(500)
    expect(r1.candidate.cityMonth).toBe('202609')
    // 候补摘要不得含数据/来源
    expect(JSON.stringify(r1.candidate)).not.toContain('120000')

    const r2 = await detailed(db, opts({ lat: latAt(0), acceptConfirm: true }))
    expect(r2.match).toBeTruthy()
    expect(r2.match.table).toBe('legacy')
    expect(r2.match.matchType).toBe('confirm')
  })

  it('AOI 锚点：300m 不同名但同 AOI id ⇒ matchType=aoi（resolveAnchor 注入）', async () => {
    insertLegacy({ lat: latAt(300), storeName: '历史商场' })
    const resolveAnchor = async () => ({ aoi: { id: 'B0AOI-1', name: '同一商场' }, poi: { id: 'P-X', name: 'x' } })
    const { match } = await detailed(db, opts({ resolveAnchor }))
    expect(match).toBeTruthy()
    expect(match.table).toBe('legacy')
    expect(match.matchType).toBe('aoi')
  })

  it('超过 1km（1200m）⇒ 不命中也无候补', async () => {
    insertLegacy({ lat: latAt(1200) })
    const r = await detailed(db, opts({ lat: latAt(0) }))
    expect(r.match).toBeNull()
    expect(r.candidate).toBeNull()
  })

  it('服务码：legacy 只有 1001 ⇒ want 含其它码（整套报告）不命中；want=[1001] 命中', async () => {
    insertLegacy({})
    const multi = await detailed(db, opts({ wantCodes: ['1001', '1002'] }))
    expect(multi.match).toBeNull()
    expect(multi.candidate).toBeNull()
    const single = await detailed(db, opts({ wantCodes: ['1001'] }))
    expect(single.match?.table).toBe('legacy')
    // 返回数据只含请求的码
    expect(Object.keys(single.match.data)).toEqual(['1001'])
  })

  it('硬约束：同半径、同月份；无坐标行跳过且不抛错', async () => {
    insertLegacy({ radius: 1000 })
    expect((await detailed(db, opts({ radius: 500 }))).match).toBeNull()

    db.prepare('DELETE FROM legacy_reports').run()
    insertLegacy({ month: '202608' })
    expect((await detailed(db, opts({ cityMonth: '202609' }))).match).toBeNull()

    db.prepare('DELETE FROM legacy_reports').run()
    insertLegacy({ coord: false })
    const r = await detailed(db, opts())
    expect(r.match).toBeNull()
    expect(r.candidate).toBeNull()
  })

  it('同距离并列时 purchases 优先于 legacy', async () => {
    insertLegacy({ storeName: '历史商场' })
    insertPurchase({ userId: A, storeName: 'A 的店' })
    const { match } = await detailed(db, opts())
    expect(match.table).toBe('purchases')
  })
})

describe('B. /query 成交：扣 B 1 次、不扣池、不调上游、reuse_source=legacy、静默', () => {
  it('命中 legacy（30m）⇒ 200 success，pool 不变，B 新履历 reuse_source=legacy，响应无 legacy 字样', async () => {
    const lid = insertLegacy({ storeName: '历史神秘商场' })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.cacheOwner).toBe('fresh')
    expect(r.body.data['1001'].p0_sum).toBe('120000')
    expect(upstreamCalls, '命中 legacy 不得调上游').toBe(0)
    expect(poolLeft(), 'legacy 复用不扣平台池').toBe(10)
    const rows = purchasesOf(B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('legacy')
    expect(Number(rows[0].quota_used)).toBe(1)
    expect(rows[0].city_month).toBe('202609')
    expect(JSON.parse(rows[0].radius)).toEqual([500])
    expect(String(rows[0].id)).not.toBe(String(lid))

    // 静默：响应不含来源表名/来源标识
    const dump = JSON.stringify(r.body)
    expect(dump).not.toContain('legacy')
    expect(dump).not.toContain('历史神秘商场')
  })

  it('1km 候补确认（300m 不同名）：allow ⇒ near_reuse_confirm 不扣费；accept ⇒ 成交 reuse_source=legacy', async () => {
    insertLegacy({ lat: latAt(300), storeName: '历史商场' })
    const r1 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { allowNearReuseConfirm: true }), tokenB)
    expect(r1.status).toBe(200)
    expect(r1.body.success).toBe(false)
    expect(r1.body.code).toBe('near_reuse_confirm')
    expect(r1.body.message).toContain('附近有该月历史数据')
    expect(r1.body.message).toContain('2026年9月')
    expect(r1.body.quotaUsed).toBe(0)
    expect(Math.abs(r1.body.nearReuseCandidate.distanceMeters - 300)).toBeLessThanOrEqual(2)
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
    expect(purchasesOf(B)).toHaveLength(0)

    const r2 = await post('/api/smartsteps/query', q(PT.lng, latAt(0), 500, { acceptNearReuse: true }), tokenB)
    expect(r2.status).toBe(200)
    expect(r2.body.success).toBe(true)
    expect(r2.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
    const rows = purchasesOf(B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('legacy')
  })

  it('请求多个服务码（整套报告）⇒ legacy 不命中，走上游，reuse_source=NULL', async () => {
    insertLegacy({})
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(30), 500, { services: ['1001', '1002'] }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft(), '真调上游扣池 1').toBe(9)
    const rows = purchasesOf(B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBeNull()
  })
})

describe('C. /population：命中 legacy 成交走 chargeAndRecord（reuse_source=legacy）；probeOnly 候补可见', () => {
  it('30m 命中 legacy（1000 档，容差 100m）⇒ 扣 1 次用户配额、不扣池、reuse_source=legacy', async () => {
    insertLegacy({ radius: 1000 })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(30), radius: 1000, cityMonth: '202609', storeName: '测试门店'
    }, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.source).toBe('fresh')
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.population).toBeTruthy()
    expect(upstreamCalls, '命中 legacy 不得调上游').toBe(0)
    expect(poolLeft(), 'legacy 复用不扣平台池').toBe(10)
    const rows = purchasesOf(B)
    expect(rows).toHaveLength(1)
    expect(rows[0].reuse_source).toBe('legacy')
    expect(rows[0].city_month).toBe('202609')
    expect(JSON.parse(rows[0].radius)).toEqual([1000])
  })

  it('probeOnly：800m 处 legacy 给出 nearReuseCandidate（source 仍 none、population null、无扣费）', async () => {
    insertLegacy({ radius: 1000, lat: latAt(800) })
    const r = await post('/api/smartsteps/population', {
      lng: PT.lng, lat: latAt(0), radius: 1000, cityMonth: '202609', probeOnly: true
    }, tokenB)
    expect(r.status).toBe(200)
    expect(r.body.source).toBe('none')
    expect(r.body.population).toBeNull()
    expect(r.body.quotaUsed).toBe(0)
    expect(r.body.nearReuseCandidate).toBeTruthy()
    expect(Math.abs(r.body.nearReuseCandidate.distanceMeters - 800)).toBeLessThanOrEqual(2)
    expect(r.body.nearReuseCandidate.radius).toBe(1000)
    expect(r.body.nearReuseCandidate.cityMonth).toBe('202609')
    expect(upstreamCalls).toBe(0)
    expect(purchaseCount(B)).toBe(0)
    expect(poolLeft()).toBe(10)
  })
})

function purchaseCount(uid) {
  return db.prepare(`SELECT COUNT(*) c FROM purchases WHERE user_id = ?`).get(uid).c
}

describe('D. 源码守卫（口径防回退）', () => {
  const NR = read('backend/src/utils/nearbyReuse.js')
  const SS = read('backend/src/routes/smartsteps.js')
  const USERS = read('backend/src/routes/users.js')

  it('nearbyReuse.js：第 4 来源 legacy_reports，无坐标行过滤、table=legacy、aoiQueue 纳入', () => {
    expect(NR).toContain('FROM legacy_reports')
    expect(NR).toContain('AND center_lng IS NOT NULL AND center_lat IS NOT NULL')
    expect(NR).toContain("table: 'legacy'")
    expect(NR).toContain('ownerId: 0')
    expect(NR).toContain("const tableOrder = (t) => (t === 'purchases' ? 0 : t === 'legacy' ? 1 : 2)")
  })

  it('smartsteps.js：命中 legacy 写 reuse_source=legacy（/query 两处 + chargeAndRecord 传 reuseSource）', () => {
    expect(SS).toContain("nearReuse.table === 'legacy' ? 'legacy' : 'near'")
    expect(SS).toContain('reuseSource || (skipPool ? \'near\' : null)')
    expect(SS).toContain("reuseSource: near.table === 'legacy' ? 'legacy' : 'near'")
    const hits1 = SS.split("nearReuse.table === 'legacy' ? 'legacy' : 'near'").length - 1
    const hits2 = SS.split("near.table === 'legacy' ? 'legacy' : 'near'").length - 1
    expect(hits1).toBe(1)
    expect(hits2).toBe(1)
  })

  it("users.js：reuseCount / reuseTotal 认 IN ('near','legacy')", () => {
    const hits = USERS.split("reuse_source IN ('near', 'legacy')").length - 1
    expect(hits).toBe(2)
    expect(USERS).not.toContain("reuse_source = 'near'")
  })
})
