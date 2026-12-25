/**
 * 跨账号「邻近复用」行为测试（v1.13.506 · 业主 2026-12-23 拍板）
 *
 * 业务规则：
 *   A 买过的位置/月份，B 在容差内请求时不再向联通重复请求；把 A 已购数据「重复销售」给 B：
 *     · 跨账号（A ≠ B）
 *     · 同 city_month
 *     · 同半径
 *     · 距离 ≤ 按半径缩放容差（radius≥2500 ⇒ 250m；否则 radius×10%）
 *     · 服务码覆盖：A 的数据含 B 本次请求的全部服务码（只回 B 要的字段）
 *     · 候选来源：smartsteps_cache（任意归属）+ purchases（他人 active 历史购买）
 *     · B 照扣 1 次**用户配额**（写 B 自己的履历与缓存），**不扣平台 admin_quota 池**
 *       —— 池=0 时复用单仍可成交；但 B 自己额度不足仍拒绝
 *     · 静默复用：不暴露 A 的身份/点位/原购买 id
 *
 * 测试手法：真起 express + 真发 HTTP（/api/smartsteps/query），上游用 fetch 桩拦截并计数；
 * fetchPointPopulation 走函数层（报告/选址链路）。所有断言都看**真实行为**，不 mock 被测模块。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')

const tmpDb = path.join(os.tmpdir(), `r4b-nearby-reuse-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let realFetch
let server, base, db, fetchPointPopulation, nearTol
let A, B, C, tokenA, tokenB, tokenC
let _resetQueues
let upstreamCalls = 0
let upstreamBodies = []

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }

function dataForCodes(codes) {
  const out = {}
  for (const c of codes) {
    if (c === '1001') out['1001'] = POP1001
    else if (c === '1005') out['1005'] = [{ day_type: 1, hour_period: 8, hour_all: 363312, hour_visit: 113374 }]
    else out[c] = { v: 1 }
  }
  return out
}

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
const setPool = (n) => db.prepare(`UPDATE admin_quota SET remaining_quota = ? WHERE id = 1`).run(n)
const purchasesOf = (uid) => db.prepare(
  `SELECT id, user_id, radius, city_month, quota_used, status, center_lng, center_lat, result_data
     FROM purchases WHERE user_id = ? ORDER BY id`
).all(uid)

const PT = { lng: 121.51, lat: 31.30 }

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
      let codes = []
      try {
        const body = JSON.parse(String(init?.body || '{}'))
        upstreamBodies.push(body)
        codes = String(body.codes || '').split(',').filter(Boolean)
      } catch { /* 忽略 */ }
      return { ok: true, status: 200, json: async () => ({ code: 200, data: dataForCodes(codes) }) }
    }
    return realFetch(url, init)
  })

  const jwt = (await import('jsonwebtoken')).default
  const cfg = await import('../src/config.js')
  const sign = (p) => jwt.sign(p, cfg.JWT_SECRET, { expiresIn: '1h' })

  const dbMod = await import('../src/models/database.js')
  db = dbMod.getDb()
  const qMod = await import('../src/utils/userQueue.js')
  _resetQueues = qMod._resetQueues
  const reuseKey = await import('../src/utils/reuseKey.js')
  nearTol = reuseKey.nearReuseToleranceMeters
  fetchPointPopulation = (await import('../src/routes/smartsteps.js')).fetchPointPopulation

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, ?, 'user', 10)`
  ).run(name, `${name}@test.local`, 'x').lastInsertRowid)
  A = ins('near_a'); B = ins('near_b'); C = ins('near_c')
  tokenA = sign({ id: A, username: 'near_a', role: 'user' })
  tokenB = sign({ id: B, username: 'near_b', role: 'user' })
  tokenC = sign({ id: C, username: 'near_c', role: 'user' })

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
  upstreamBodies = []
  try { db.prepare('DELETE FROM purchases').run() } catch { /* 忽略 */ }
  try { db.prepare('DELETE FROM smartsteps_cache').run() } catch { /* 忽略 */ }
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. 容差按半径缩放（业主拍板，上限 250m）', () => {
  it('小半径 10%、大半径封顶 250m；非法半径 ⇒ 0', () => {
    expect(nearTol(320)).toBeCloseTo(32, 6)
    expect(nearTol(500)).toBeCloseTo(50, 6)
    expect(nearTol(1000)).toBeCloseTo(100, 6)
    expect(nearTol(2000)).toBeCloseTo(200, 6)
    expect(nearTol(2500)).toBeCloseTo(250, 6)
    expect(nearTol(3000)).toBe(250)
    expect(nearTol(4000)).toBe(250)
    expect(nearTol(0)).toBe(0)
    expect(nearTol(-100)).toBe(0)
    expect(nearTol('abc')).toBe(0)
  })
})

describe('B. /query 跨账号邻近复用（核心链路）', () => {
  it('🔴 A 买过，B 在 200m 容差内同半径同月同服务 ⇒ 不调上游、B 扣 1 次、池不动、写 B 自己的履历', async () => {
    const a = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { storeName: 'A 的店' }), tokenA)
    expect(a.status).toBe(200)
    expect(a.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)
    const aRow = purchasesOf(A)[0]

    // B 在 A 北偏 ~167m（≤ 2000m 半径的 200m 容差），同半径/同月/同服务
    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000, { storeName: 'B 的店' }), tokenB)
    expect(b.status).toBe(200)
    expect(b.body.success).toBe(true)
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.fromCache, 'v1.13.463/506：跨账号复用照样计费，fromCache 只表示 0 扣费').toBe(false)
    // v1.13.508：产品要求 B 完全无感 ⇒ 复用响应与「真调上游」逐字段一致（cacheOwner 也是 'fresh'）
    expect(b.body.cacheOwner).toBe('fresh')
    expect(b.body.data && b.body.data['1001']).toBeTruthy()
    expect(upstreamCalls, '🔴 一次上游都不许再调').toBe(1)
    expect(poolLeft(), '🔴 复用不打上游 ⇒ 平台池不扣（保持 9）').toBe(9)
    expect(b.body.remainingQuota, '展示口径同 fresh（扣后值 8）；真实池仍是 9（不扣）').toBe(8)

    const bRows = purchasesOf(B)
    expect(bRows, 'B 必须有自己的履历（扣自己的 1 次）').toHaveLength(1)
    expect(Number(bRows[0].quota_used)).toBe(1)
    expect(bRows[0].status).toBe('active')
    expect(Number(bRows[0].center_lat)).toBeCloseTo(PT.lat + 0.0015, 6)
    expect(bRows[0].id).not.toBe(aRow.id)

    // 静默复用：B 的响应里不得出现 A 的店名 / 原购买 id
    const dump = JSON.stringify(b.body)
    expect(dump).not.toContain('A 的店')
    expect(String(b.body.purchaseId)).not.toBe(String(aRow.id))

    // B 第二次同点查询 ⇒ 命中自己的缓存，0 扣费、0 上游
    const b2 = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000, { storeName: 'B 的店' }), tokenB)
    expect(b2.status).toBe(200)
    expect(b2.body.fromCache).toBe(true)
    expect(b2.body.cacheOwner).toBe('self')
    expect(b2.body.quotaUsed).toBe(0)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)
    expect(purchasesOf(B)).toHaveLength(1)
  })

  it('距离超过按半径缩放的容差 ⇒ 不复用（调上游 + 扣池）', async () => {
    // v1.13.520：A 用独立店名 —— 同店名「测试门店」会在 500m 内触发店名锚点，
    // 本用例只验证「非同一门店 + 超几何容差 ⇒ 不复用」
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 500, { storeName: 'A 的店' }), tokenA)  // 500m ⇒ 容差 50m
    expect(upstreamCalls).toBe(1)

    // 55.6m > 50m 且非同名门店 ⇒ 超容差：必须走上游
    const far = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0005, 500), tokenB)
    expect(far.status).toBe(200)
    expect(far.body.cacheOwner).toBe('fresh')
    expect(upstreamCalls).toBe(2)
    expect(poolLeft()).toBe(8)

    // 33.4m ≤ 50m ⇒ 容差内复用（不再调上游、池不动）
    const near = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0003, 500), tokenC)
    expect(near.status).toBe(200)
    expect(near.body.quotaUsed).toBe(1)
    expect(near.body.cacheOwner).toBe('fresh') // v1.13.508：复用也返 fresh（B 无感）
    expect(upstreamCalls).toBe(2)
    expect(poolLeft()).toBe(8)
  })

  it('同半径硬约束：半径不同虽是同一坐标也不复用', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    const r = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 1000), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.cacheOwner).toBe('fresh')
    expect(upstreamCalls).toBe(2)
    expect(poolLeft()).toBe(8)
  })

  it('同月硬约束：不同数据月份不复用', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { cityMonth: '202609' }), tokenA)
    const r = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { cityMonth: '202610' }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.cacheOwner).toBe('fresh')
    expect(upstreamCalls).toBe(2)
  })

  it('🔴 服务码覆盖：A 买过 1001+1005，B 只要 1001 ⇒ 复用且只回 1001；B 要 A 没买的 1003 ⇒ 不复用', async () => {
    const a = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { services: ['1001', '1005'] }), tokenA)
    expect(a.status).toBe(200)
    const aData = JSON.parse(purchasesOf(A)[0].result_data).apiResult
    expect(Object.keys(aData).sort()).toEqual(['1001', '1005'])

    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.001, 2000, { services: ['1001'] }), tokenB)
    expect(b.status).toBe(200)
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.cacheOwner).toBe('fresh') // v1.13.508：复用也返 fresh（B 无感）
    expect(Object.keys(b.body.data)).toEqual(['1001'])
    expect(upstreamCalls).toBe(1)
    const bStored = JSON.parse(purchasesOf(B)[0].result_data).apiResult
    expect(Object.keys(bStored), 'B 的履历只存 B 买的 1001，不夹带 1005').toEqual(['1001'])

    const c = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000, { services: ['1003'] }), tokenC)
    expect(c.status).toBe(200)
    expect(c.body.cacheOwner, 'A 没买过 1003 ⇒ 不能拿 A 的数据冒充').toBe('fresh')
    expect(upstreamCalls).toBe(2)
  })

  it('候选来源含 purchases：缓存被清掉也能复用他人历史购买', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    db.prepare('DELETE FROM smartsteps_cache').run()
    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB)
    expect(b.status).toBe(200)
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.cacheOwner).toBe('fresh') // v1.13.508：复用也返 fresh（B 无感）
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)
    expect(purchasesOf(B)).toHaveLength(1)
  })

  it('同账号不在邻近复用范围（250m 内仍按原规则：自己只有精确缓存才 0 扣费）', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    const r = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenA)
    expect(r.status).toBe(200)
    expect(r.body.cacheOwner).toBe('fresh')
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(2)
    expect(poolLeft()).toBe(8)
  })
})

describe('C. 池口径（不扣池 / 池 0 也能卖 / 自己的额度仍要够）', () => {
  it('🔴 平台池=0：邻近复用仍成交、池仍为 0；非复用真实取数则被池闸拦下', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    expect(poolLeft()).toBe(9)
    setPool(0)

    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB)
    expect(b.status, '复用不打上游 ⇒ 池=0 也能卖').toBe(200)
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.remainingQuota).toBe(0)
    expect(poolLeft()).toBe(0)
    expect(upstreamCalls).toBe(1)
    expect(purchasesOf(B)).toHaveLength(1)

    const c = await post('/api/smartsteps/query', q(PT.lng + 0.1, PT.lat, 2000), tokenC)
    expect(c.status).toBe(400)
    expect(c.body.code).toBe('pool_quota_exhausted')
    expect(purchasesOf(C), '被池闸拦下不许留履历').toHaveLength(0)
    expect(upstreamCalls).toBe(1)
  })

  it('B 自己的用户额度为 0 ⇒ 即便池有余量、邻近可复用也必须拒绝（不许透支）', async () => {
    await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    db.prepare('UPDATE users SET quota = 0 WHERE id = ?').run(B)
    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB)
    expect(b.status).toBe(403)
    expect(b.body.code).toBe('own_quota_exhausted')
    expect(purchasesOf(B)).toHaveLength(0)
    expect(poolLeft(), '被拒的请求不扣池').toBe(9)
    expect(upstreamCalls).toBe(1)
  })
})

describe('D. fetchPointPopulation（报告 / 智能选址 1001 链路）', () => {
  const UP = { lng: 121.51, lat: 31.30 }
  const optA = { lng: UP.lng, lat: UP.lat, radius: 3000, cityMonth: '202609', storeName: 'A 点' }

  it('🔴 B 附近 167m（3000m 半径容差 250m）⇒ 复用、扣 1 次、池不动；再查自己 0 扣费；探针不直出数字', async () => {
    const uA = { id: A, role: 'user' }
    const uB = { id: B, role: 'user' }
    const uC = { id: C, role: 'user' }

    const a = await fetchPointPopulation(db, uA, optA)
    expect(a.ok).toBe(true)
    expect(a.body.source).toBe('fresh')
    expect(a.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)

    const b = await fetchPointPopulation(db, uB, { ...optA, lat: UP.lat + 0.0015, storeName: 'B 点' })
    expect(b.ok).toBe(true)
    // v1.13.508：B 完全无感 ⇒ source 与真调上游一样是 'fresh'（⛔ 不再返 'cache'）
    expect(b.body.source).toBe('fresh')
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.population).toBeTruthy()
    expect(b.body.dataMonth).toBe('202609')
    expect(b.body.remainingQuota, '展示口径同 fresh（扣后值 8）；真实池仍是 9（不扣）').toBe(8)
    expect(upstreamCalls, '不许再调上游').toBe(1)
    expect(poolLeft()).toBe(9)
    const bRow = purchasesOf(B)
    expect(bRow).toHaveLength(1)
    expect(Number(bRow[0].quota_used)).toBe(1)
    expect(JSON.parse(bRow[0].result_data).apiResult['1001']).toBeTruthy()
    const dump = JSON.stringify(b.body)
    expect(dump).not.toContain('A 点')
    expect(String(b.body.purchaseId)).not.toBe(String(purchasesOf(A)[0].id))

    // B 第二次同点 ⇒ 命中自己的已购（10m 内）⇒ 0 扣费、不再写履历
    const b2 = await fetchPointPopulation(db, uB, { ...optA, lat: UP.lat + 0.0015, storeName: 'B 点' })
    expect(b2.ok).toBe(true)
    expect(b2.body.source).toBe('purchase')
    expect(b2.body.quotaUsed).toBe(0)
    expect(purchasesOf(B)).toHaveLength(1)
    expect(poolLeft()).toBe(9)

    // 探针：不直出人口数字
    const probe = await fetchPointPopulation(db, uC, { ...optA, lat: UP.lat + 0.0018, probeOnly: true })
    expect(probe.ok).toBe(true)
    // v1.13.508：B 完全无感 ⇒ 探针命中邻近复用也返 source:'none'（⛔ 不告诉 B「这里有可复用数据」）
    expect(probe.body.source).toBe('none')
    expect(probe.body.population).toBeNull()
    expect(probe.body.quotaUsed).toBe(0)
    const probeDump = JSON.stringify(probe.body)
    for (const v of ['158000', '120000', '30000', '8000']) expect(probeDump).not.toContain(v)

    // 同月硬约束：换成 202610 同点 ⇒ 不复用，调上游
    const nextMonth = await fetchPointPopulation(db, uC, { ...optA, lat: UP.lat + 0.0015, cityMonth: '202610' })
    expect(nextMonth.ok).toBe(true)
    expect(nextMonth.body.source).toBe('fresh')
    expect(upstreamCalls).toBe(2)
  })
})

describe('E. 源码守卫（口径防回退）', () => {
  const SS = fs.readFileSync(path.join(REPO, 'backend/src/routes/smartsteps.js'), 'utf8')
  const GATE = fs.readFileSync(path.join(REPO, 'backend/src/utils/quotaGate.js'), 'utf8')
  const NR = fs.readFileSync(path.join(REPO, 'backend/src/utils/nearbyReuse.js'), 'utf8')

  it('两个付费取数入口都用 nearbyReuse，且命中复用不扣池（skipPool）', () => {
    // v1.13.521：两个入口改走 findNearbyReuseDetailed（同时拿 match 与 1km 候补）
    expect(SS).toContain("import { findNearbyReuseDetailed } from '../utils/nearbyReuse.js'")
    expect((SS.match(/findNearbyReuseDetailed\(/g) || []).length).toBeGreaterThanOrEqual(2)
    expect(SS).toContain('skipPool: !!nearReuse')
    expect(SS).toContain('if (!nearReuse) {')
    expect(SS).toContain('skipPool: true')
    expect(GATE).toContain('if (!skipPool && pool < need)')
  })

  it('邻近复用判据包含：同月、同半径、容差、服务码覆盖、排除本人', () => {
    expect(NR).toContain('nearReuseToleranceMeters(radius)')
    expect(NR).toContain('city_month = ?')
    expect(NR).toContain('radius = ?')
    expect(NR).toContain('radiusIncludes(row.radius, radius)')
    expect(NR).toContain('user_id != ?')
    expect(NR).toContain('want.every((c) => codes.has(c))')
  })

  it('purchases 必备跨账号地理索引 idx_purchases_geo（⛔ 退化成全表扫描 / 漏建）', () => {
    const DB = fs.readFileSync(path.join(REPO, 'backend/src/models/database.js'), 'utf8')
    expect(DB).toContain('CREATE INDEX IF NOT EXISTS idx_purchases_geo ON purchases(status, city_month, center_lat)')
  })
})

describe('F. B 完全无感（v1.13.508）：复用响应与真调上游逐字段一致', () => {
  it('🔴 /query：B（复用）与 C（真调上游）响应同构；cacheOwner 都是 fresh；无复用/他人痕迹', async () => {
    const a = await post('/api/smartsteps/query', q(PT.lng, PT.lat, 2000), tokenA)
    const b = await post('/api/smartsteps/query', q(PT.lng, PT.lat + 0.0015, 2000), tokenB) // 复用
    const c = await post('/api/smartsteps/query', q(PT.lng + 0.2, PT.lat, 2000), tokenC)    // 真调
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(c.status).toBe(200)
    expect(upstreamCalls, '只有 A、C 调了上游；B 复用').toBe(2)

    expect(Object.keys(b.body).sort(), '字段集合必须与真调一致').toEqual(Object.keys(c.body).sort())
    expect(b.body.cacheOwner).toBe('fresh')
    expect(c.body.cacheOwner).toBe('fresh')
    expect(b.body.fromCache).toBe(false)
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.refunded).toBe(false)
    // remainingQuota 都是「扣后值」展示口径：B 复用不扣池（池仍 9）但展示 8；C 真调 9−1=8
    expect(b.body.remainingQuota).toBe(8)
    expect(b.body.remainingQuota).toBe(c.body.remainingQuota)
    expect(poolLeft(), '真实池：A 10→9、B 不扣、C 9→8').toBe(8)

    // 响应不许出现任何「复用 / 他人 / 缓存」字样
    const dump = JSON.stringify(b.body)
    for (const w of ['other', 'near', 'reuse_source', '复用', '缓存', '未重复']) {
      expect(dump, `响应里露出了「${w}」`).not.toContain(w)
    }
  })

  it('🔴 /population：B（复用）与 C（真调）响应同构、source 与 message 相同；probeOnly 命中复用也返 none', async () => {
    const uA = { id: A, role: 'user' }
    const uB = { id: B, role: 'user' }
    const uC = { id: C, role: 'user' }
    const opt = { lng: 121.51, lat: 31.30, radius: 1000, cityMonth: '202609', storeName: '点' }
    const a = await fetchPointPopulation(db, uA, opt)
    const b = await fetchPointPopulation(db, uB, { ...opt, lat: 31.3008 }) // ~89m ≤ 100m ⇒ 复用
    const c = await fetchPointPopulation(db, uC, { ...opt, lng: 121.7 })    // 远处 ⇒ 真调
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    expect(c.ok).toBe(true)
    expect(upstreamCalls).toBe(2)

    expect(Object.keys(b.body).sort(), '字段集合必须与真调一致').toEqual(Object.keys(c.body).sort())
    expect(b.body.source).toBe('fresh')
    expect(c.body.source).toBe('fresh')
    expect(b.body.message).toBe(c.body.message)
    expect(b.body.message).toBe('已从联通获取人口数据（消耗 1 次配额）')
    expect(b.body.reused).toBeNull()
    expect(b.body.quotaUsed).toBe(1)
    expect(b.body.remainingQuota, '展示口径同 fresh（扣后值）').toBe(c.body.remainingQuota)
    expect(poolLeft(), '真实池：A 10→9、B 不扣、C 9→8').toBe(8)

    const dump = JSON.stringify(b.body)
    for (const w of ['未重复', '无需重复', '已有数据', '缓存', 'cache', 'reuse_source', 'other']) {
      expect(dump, `响应里露出了「${w}」`).not.toContain(w)
    }

    // 探针：命中邻近复用 与 无任何数据 响应必须完全一致（source:'none'，不暴露「这里有可复用数据」）
    const pNear = await fetchPointPopulation(db, uC, { ...opt, lat: 31.3008, probeOnly: true })
    const pNone = await fetchPointPopulation(db, uC, { ...opt, lng: 122.3, probeOnly: true })
    expect(pNear.body.source).toBe('none')
    expect(pNone.body.source).toBe('none')
    expect(Object.keys(pNear.body).sort()).toEqual(Object.keys(pNone.body).sort())
    expect(JSON.stringify(pNear.body)).not.toContain('120000')
  })

  it('源码守卫：/query 不再返 other；/population 不再返 source cache；两分支用同一句文案', () => {
    const SS = fs.readFileSync(path.join(REPO, 'backend/src/routes/smartsteps.js'), 'utf8')
    expect(SS).not.toContain("cacheOwner: nearReuse ? 'other'")
    expect(SS).not.toContain("source: 'cache'")
    expect((SS.match(/已从联通获取人口数据（消耗 1 次配额）/g) || []).length).toBeGreaterThanOrEqual(2)
  })
})
