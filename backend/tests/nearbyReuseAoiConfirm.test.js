/**
 * AOI/POI 地标锚点 + P1 探针提示确认 —— v1.13.521（业主 2026-12-25 拍板）
 *
 * 覆盖两件事：
 *   P2 AOI/POI 归一：高德逆地理（extensions=all）取落点最近 AOI/POI 的 id，
 *      双方 AOI id 或 POI id 相同 + 距离 ≤ 500m ⇒ 自动命中（matchType='aoi'|'poi'）。
 *      店名完全不同也能认；名字/地标都只是加分项，几何容差/同名锚点规则一条不放宽。
 *   P1 探针确认：四个锚点都没命中但 1km 内有同月同半径同服务覆盖存档 ⇒
 *      /query 带 allowNearReuseConfirm:true 且未确认时回 near_reuse_confirm
 *      （不调上游、不扣费、不写库）；用户确认后带 acceptNearReuse:true 成交
 *      （扣 B 1 次、不扣池、写 reuse_source='near'）；未声明 allow 的调用方行为不变。
 *
 * 测试手法：真 findNearbyReuseDetailed + 临时 SQLite；/query 走真 express + 上游 fetch 桩计数；
 * 地标查询默认走 AMAP_KEY 未配置 ⇒ null；AOI 场景通过 opts.resolveAnchor 注入确定性结果。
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

const tmpDb = path.join(os.tmpdir(), `r4b-nearby-aoi-${process.pid}-${Date.now()}.db`)
process.env.R4B_DB_PATH = tmpDb

let realFetch
let server, base, db
let A, B, tokenA, tokenB
let _resetQueues
let upstreamCalls = 0

const POP1001 = { p0_sum: '120000', p1_sum: '30000', p2_sum: '8000', pall_sum: '158000' }
const PT = { lng: 121.51, lat: 31.30 }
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

let nr, detailed, findNearbyReuse, parsePlaceAnchor, placeAnchorKey
let _resetPlaceAnchorCache, getPlaceAnchor
const ANCHOR_MSO = { aoi: { id: 'B0FFG12345', name: '吴泾宝龙广场', distance: 20 }, poi: { id: 'B0FFP111', name: '某店', distance: 5 } }

/** 向 purchases 直插一行（避开 /query 的配额/缓存干扰） */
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
    // 高德（测试环境 AMAP_KEY 未配置 ⇒ 不会走到这里；万一走到，返回失败不算命中）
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
  nr = await import('../src/utils/nearbyReuse.js')
  detailed = nr.findNearbyReuseDetailed
  findNearbyReuse = nr.findNearbyReuse
  const pa = await import('../src/utils/placeAnchor.js')
  parsePlaceAnchor = pa.parsePlaceAnchor
  placeAnchorKey = pa.placeAnchorKey
  _resetPlaceAnchorCache = pa._resetPlaceAnchorCache
  getPlaceAnchor = pa.getPlaceAnchor

  const ins = (name) => Number(db.prepare(
    `INSERT INTO users (username, email, password, role, quota) VALUES (?, ?, 'x', 'user', 10)`
  ).run(name, `${name}@test.local`).lastInsertRowid)
  A = ins('naoipoi_a')
  B = ins('naoipoi_b')
  tokenA = sign({ id: A, username: 'naoipoi_a', role: 'user' })
  tokenB = sign({ id: B, username: 'naoipoi_b', role: 'user' })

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
  db.prepare(`UPDATE admin_quota SET initial_quota = 100, remaining_quota = 10 WHERE id = 1`).run()
  db.prepare('UPDATE users SET quota = 10').run()
})

describe('A. parsePlaceAnchor（高德 regeo extensions=all 解析）', () => {
  it('取 aois[0] / pois[0]；空数组 / 缺字段 / status!=1 ⇒ null 或部分字段', () => {
    const ok = parsePlaceAnchor({
      status: '1',
      regeocode: {
        aois: [{ id: 'A1', name: '某商场', distance: '12.5' }, { id: 'A2', name: '别的', distance: '99' }],
        pois: [{ id: 'P1', name: '某店', distance: '3' }]
      }
    })
    expect(ok.aoi.id).toBe('A1')
    expect(ok.aoi.name).toBe('某商场')
    expect(ok.poi.id).toBe('P1')
    expect(ok.poi.distance).toBe(3)

    // 高德空数组返回 []：aoi 为 null，poi 仍可取
    const noAoi = parsePlaceAnchor({ status: '1', regeocode: { aois: [], pois: [{ id: 'P9', name: '店', distance: '8' }] } })
    expect(noAoi.aoi).toBeNull()
    expect(noAoi.poi.id).toBe('P9')
    // 都没有 id ⇒ null
    expect(parsePlaceAnchor({ status: '1', regeocode: { aois: [], pois: [] } })).toBeNull()
    expect(parsePlaceAnchor({ status: '0', regeocode: {} })).toBeNull()
    expect(parsePlaceAnchor(null)).toBeNull()
  })

  it('缓存 key 按 4 位小数（≈11m 网格）；无 AMAP_KEY 时 getPlaceAnchor 直接 null 不发请求', async () => {
    expect(placeAnchorKey(121.512345, 31.303456)).toBe('121.5123,31.3035')
    expect(await getPlaceAnchor(PT.lng, PT.lat)).toBeNull()
  })
})

describe('B. AOI/POI 锚点（同月同半径同服务 + ≤500m + 同地标 id ⇒ 自动命中）', () => {
  const opts = (over = {}) => ({
    viewerId: B, lng: PT.lng, lat: latAt(300), radius: 500, cityMonth: '202609',
    wantCodes: ['1001'], storeName: '完全不同的店名', ...over
  })

  it('🔴 300m（超 500 档几何容差 50m、店名也不同）+ 同 AOI id ⇒ matchType=aoi', async () => {
    const aid = insertPurchase({ userId: A, storeName: '甲品牌吴泾店' })
    const hit = await findNearbyReuse(db, opts({ resolveAnchor: async () => ANCHOR_MSO }))
    expect(hit).toBeTruthy()
    expect(hit.matchType).toBe('aoi')
    expect(hit.purchaseId).toBe(aid)
    expect(hit.distanceMeters).toBeGreaterThan(280)
    expect(hit.distanceMeters).toBeLessThan(320)
    expect(hit.data['1001']).toBeTruthy()
  })

  it('POI id 相同（AOI 不同/为空）⇒ matchType=poi', async () => {
    insertPurchase({ userId: A })
    const aof = async (_lng, lat) => {
      const isA = Math.abs(lat - PT.lat) < 1e-9
      return {
        aoi: { id: isA ? 'X1' : 'X2', name: '不同', distance: 1 },
        poi: { id: 'P-SAME', name: '店', distance: 1 }
      }
    }
    const hit = await findNearbyReuse(db, opts({ resolveAnchor: aof }))
    expect(hit).toBeTruthy()
    expect(hit.matchType).toBe('poi')
  })

  it('地标 id 全不同 ⇒ 不自动命中（返回 null），但候选摘要可用于确认', async () => {
    insertPurchase({ userId: A })
    const aof = async (_lng, lat) => {
      const isA = Math.abs(lat - PT.lat) < 1e-9
      return {
        aoi: { id: isA ? 'OTHER-A' : 'OTHER-B', name: '别处', distance: 1 },
        poi: { id: isA ? 'OTHER-PA' : 'OTHER-PB', name: '别店', distance: 1 }
      }
    }
    const hit = await findNearbyReuse(db, opts({ resolveAnchor: aof }))
    expect(hit).toBeNull()
    const info = await detailed(db, opts({ resolveAnchor: aof }))
    expect(info.match).toBeNull()
    expect(info.candidate).toBeTruthy()
    expect(Math.round(info.candidate.distanceMeters)).toBe(300)
  })

  it('AOI 相同但距离 600m（>500m）⇒ 不命中（地标只是加分，超距一票否决）', async () => {
    insertPurchase({ userId: A })
    const hit = await findNearbyReuse(db, opts({ lat: latAt(600), resolveAnchor: async () => ANCHOR_MSO }))
    expect(hit).toBeNull()
  })

  it('半径不同 / 月份不同 / 服务码不覆盖 / 本人行 ⇒ AOI 相同也不命中', async () => {
    insertPurchase({ userId: A, radius: 2000 })
    const same = async () => ANCHOR_MSO
    const base = { viewerId: B, lat: latAt(300), radius: 500, cityMonth: '202609', wantCodes: ['1001'], storeName: 'X', resolveAnchor: same }
    expect(await findNearbyReuse(db, base)).toBeNull() // 半径不同

    db.prepare('DELETE FROM purchases').run()
    insertPurchase({ userId: A, month: '202608' })
    expect(await findNearbyReuse(db, base)).toBeNull() // 月份不同

    db.prepare('DELETE FROM purchases').run()
    insertPurchase({ userId: A, codes: ['1005'] })
    expect(await findNearbyReuse(db, base)).toBeNull() // 服务码不覆盖

    db.prepare('DELETE FROM purchases').run()
    insertPurchase({ userId: A })
    expect(await findNearbyReuse(db, { ...base, viewerId: A })).toBeNull() // 本人行
  })

  it('高德异常/超时 fail-open：resolveAnchor 抛错/返回 null ⇒ 只退回候选摘要，不影响候选返回', async () => {
    insertPurchase({ userId: A })
    const thrower = async () => { throw new Error('amap down') }
    const info = await detailed(db, opts({ resolveAnchor: thrower }))
    expect(info.match).toBeNull()
    expect(info.candidate).toBeTruthy()
    const info2 = await detailed(db, opts({ resolveAnchor: async () => null }))
    expect(info2.match).toBeNull()
    expect(info2.candidate).toBeTruthy()
  })

  it('几何容差内仍优先判 nearby（不看地标）：30m 即使地标不同', async () => {
    insertPurchase({ userId: A })
    const diff = async () => ({ aoi: { id: 'Q', name: '', distance: 1 }, poi: { id: 'Q2', name: '', distance: 1 } })
    const info = await detailed(db, {
      viewerId: B, lng: PT.lng, lat: latAt(30), radius: 500, cityMonth: '202609',
      wantCodes: ['1001'], storeName: '不一样的店', resolveAnchor: diff
    })
    expect(info.match).toBeTruthy()
    expect(info.match.matchType).toBe('nearby')
  })
})

describe('C. P1 探针提示确认（1km 内候补；不静默成交；确认后按 confirm 成交）', () => {
  const opts = (over = {}) => ({
    viewerId: B, lng: PT.lng, lat: PT.lat, radius: 500, cityMonth: '202609',
    wantCodes: ['1001'], storeName: '完全不同的店名', ...over
  })

  it('800m 内有同月同半径存档 ⇒ candidate≈800（无 match）；>1000m ⇒ candidate=null；acceptConfirm ⇒ confirm', async () => {
    insertPurchase({ userId: A })
    const info = await detailed(db, opts({ lat: latAt(800) }))
    expect(info.match).toBeNull()
    expect(info.candidate).toBeTruthy()
    expect(Math.abs(info.candidate.distanceMeters - 800)).toBeLessThanOrEqual(1)
    expect(info.candidate.radius).toBe(500)
    expect(info.candidate.cityMonth).toBe('202609')

    const far = await detailed(db, opts({ lat: latAt(1200) }))
    expect(far.match).toBeNull()
    expect(far.candidate).toBeNull()

    const accepted = await detailed(db, opts({ lat: latAt(800), acceptConfirm: true }))
    expect(accepted.match).toBeTruthy()
    expect(accepted.match.matchType).toBe('confirm')
    expect(accepted.match.data['1001']).toBeTruthy()
  })

  it('同半径/同月/服务码/本人约束对候补同样生效', async () => {
    insertPurchase({ userId: A })
    expect((await detailed(db, opts({ lat: latAt(800), radius: 2000 }))).candidate).toBeNull()
    expect((await detailed(db, opts({ lat: latAt(800), cityMonth: '202610' }))).candidate).toBeNull()
    expect((await detailed(db, opts({ lat: latAt(800), wantCodes: ['1001', '1003'] }))).candidate).toBeNull()
    expect((await detailed(db, opts({ lat: latAt(800), viewerId: A }))).candidate).toBeNull()
  })

  it('🔴 /query：带 allowNearReuseConfirm 且 800m 候补 ⇒ near_reuse_confirm（不调上游、不扣费、不写库）', async () => {
    insertPurchase({ userId: A, storeName: 'A 的秘密店名' })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(800), 500, { allowNearReuseConfirm: true }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(false)
    expect(r.body.code).toBe('near_reuse_confirm')
    expect(r.body.message).toContain('附近有该月历史数据')
    expect(r.body.quotaUsed).toBe(0)
    expect(Math.abs(r.body.nearReuseCandidate.distanceMeters - 800)).toBeLessThanOrEqual(1)
    expect(r.body.nearReuseCandidate.radius).toBe(500)
    expect(r.body.nearReuseCandidate.cityMonth).toBe('202609')
    expect(upstreamCalls, '确认前不得调上游').toBe(0)
    expect(poolLeft(), '确认前不得扣池').toBe(10)
    expect(purchasesOf(B), '确认前不得写履历').toHaveLength(0)
    // 静默口径：确认信息不得含 A 店名/人口数字
    const dump = JSON.stringify(r.body)
    expect(dump).not.toContain('A 的秘密店名')
    for (const v of ['158000', '120000', '30000', '8000']) expect(dump).not.toContain(v)
  })

  it('🔴 /query：确认后带 acceptNearReuse 重发 ⇒ 按 confirm 成交（扣 B 1 次、不扣池、不调上游、reuse_source=near）', async () => {
    insertPurchase({ userId: A, storeName: 'A 的秘密店名' })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(800), 500, { acceptNearReuse: true }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(r.body.cacheOwner).toBe('fresh')
    expect(r.body.data['1001']).toBeTruthy()
    expect(r.body.purchaseId).toBeTruthy()
    expect(upstreamCalls, '确认成交不得调上游').toBe(0)
    expect(poolLeft(), '复用不扣池').toBe(10)
    const rows = purchasesOf(B)
    expect(rows).toHaveLength(1)
    expect(Number(rows[0].quota_used)).toBe(1)
    expect(rows[0].reuse_source).toBe('near')
    expect(String(rows[0].id)).not.toBe(String(purchasesOf(A)[0].id))
  })

  it('不带 allowNearReuseConfirm 的调用方（旧前端/批量）⇒ 1km 候补不触发确认，照旧走上游', async () => {
    insertPurchase({ userId: A })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(800), 500), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(1)
    expect(poolLeft()).toBe(9)
  })

  it('严格命中（同名锚点）时即使带 allowNearReuseConfirm 也直接成交、不弹确认', async () => {
    insertPurchase({ userId: A, storeName: '龙湖天街吴泾店' })
    const r = await post('/api/smartsteps/query', q(PT.lng, latAt(80), 500, {
      storeName: '吴泾龙湖天街店', allowNearReuseConfirm: true
    }), tokenB)
    expect(r.status).toBe(200)
    expect(r.body.success).toBe(true)
    expect(r.body.code).toBeUndefined()
    expect(r.body.quotaUsed).toBe(1)
    expect(upstreamCalls).toBe(0)
    expect(poolLeft()).toBe(10)
  })

  it('fetchPointPopulation probeOnly：800m 候补回 nearReuseCandidate（source 仍 none、不直出数字）；无候选不加字段', async () => {
    const { fetchPointPopulation } = await import('../src/routes/smartsteps.js')
    insertPurchase({ userId: A })
    const uB = { id: B, role: 'user' }
    const probe = await fetchPointPopulation(db, uB, {
      lng: PT.lng, lat: latAt(800), radius: 500, cityMonth: '202609', storeName: '完全不同的店', probeOnly: true
    })
    expect(probe.ok).toBe(true)
    expect(probe.body.source).toBe('none')
    expect(probe.body.population).toBeNull()
    expect(probe.body.quotaUsed).toBe(0)
    expect(Math.abs(probe.body.nearReuseCandidate.distanceMeters - 800)).toBeLessThanOrEqual(1)
    expect(JSON.stringify(probe.body)).not.toContain('158000')

    const farProbe = await fetchPointPopulation(db, uB, {
      lng: PT.lng, lat: latAt(2500), radius: 500, cityMonth: '202609', storeName: '完全不同的店', probeOnly: true
    })
    expect(farProbe.body.nearReuseCandidate).toBeUndefined()
  })
})

describe('D. 源码守卫（口径防回退）', () => {
  const SS = read('backend/src/routes/smartsteps.js')
  const NR = read('backend/src/utils/nearbyReuse.js')
  const PA = read('backend/src/utils/placeAnchor.js')

  it('/query 必须 await findNearbyReuseDetailed 并支持 allowNearReuseConfirm / acceptNearReuse', () => {
    expect(SS).toContain('await findNearbyReuseDetailed(db,')
    expect(SS).toContain("code: 'near_reuse_confirm'")
    expect(SS).toContain('acceptConfirm: acceptNearReuse === true')
    expect(SS).toContain('allowNearReuseConfirm === true')
    expect(SS).toContain('nearReuseCandidate')
  })

  it('AOI/POI 锚点：AOI_MAX 500 / 只比 top-1 id / 硬约束不放宽 / 1km 确认窗', () => {
    expect(NR).toContain('export const ANCHOR_MAX_DIST_M = 500')
    expect(NR).toContain('export const CONFIRM_SCAN_M = 1000')
    expect(NR).toContain("mt = 'aoi'")
    expect(NR).toContain("mt = 'poi'")
    expect(NR).toContain("toMatch(nearest, 'confirm')")
    expect(NR).toContain('ANCHOR_MAX_CANDIDATES')
    // 同半径 / 服务码覆盖 仍在
    expect(NR).toContain('radiusIncludes(row.radius, radius)')
    expect(NR).toContain('want.every((c) => codes.has(c))')
  })

  it('placeAnchor：extensions=all / 只取第 0 项 / 有缓存与超时 / 无 key 不发请求', () => {
    expect(PA).toContain('extensions=all')
    expect(PA).toContain("if (!AMAP_KEY) return null")
    expect(PA).toContain('ANCHOR_TIMEOUT_MS')
    expect(PA).toContain('ANCHOR_CACHE_TTL_MS')
    expect(PA).toContain('fetchWithTimeout')
  })
})
